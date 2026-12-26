import type {
  EngineState,
  Scenario,
  SimulationEngine,
} from "../contracts.ts";
import { analyzeUserTurn } from "./intent.ts";
import { clamp, hashString, pickDeterministic } from "./rng.ts";
import {
  classifyRole,
  getRoleBank,
  interpolateLine,
  type InterpolationSlots,
} from "./roles.ts";
import { resolveEffectivePersona, styleResponse } from "./style.ts";
import type {
  ConversationPhase,
  EffectivePersona,
  MoveType,
  ObjectionRecord,
  ParsedUserTurn,
  RoleKind,
  SimOpaqueState,
} from "./types.ts";

export const ENGINE_VERSION = "1.0.0";

function cloneScenario(scenario: Readonly<Scenario>): Scenario {
  return {
    ...scenario,
    constraints: [...scenario.constraints],
    persona: { ...scenario.persona },
  };
}

function initialTrust(persona: EffectivePersona): number {
  switch (persona.preset) {
    case "friendly":
      return clamp(58 + Math.round((persona.tone - 50) * 0.2), 35, 80);
    case "neutral":
      return clamp(48 + Math.round((persona.tone - 50) * 0.15), 30, 70);
    case "skeptical":
      return clamp(36 + Math.round((persona.tone - 50) * 0.1), 20, 55);
    case "stubborn":
      return clamp(32 + Math.round((persona.tone - 50) * 0.1), 18, 50);
    case "aggressive":
      return clamp(24 + Math.round((persona.tone - 50) * 0.1), 12, 45);
  }
}

function initialPressure(persona: EffectivePersona): number {
  switch (persona.preset) {
    case "friendly":
      return clamp(22 + Math.round(persona.stubbornness * 0.1), 10, 45);
    case "neutral":
      return clamp(32 + Math.round(persona.stubbornness * 0.15), 15, 55);
    case "skeptical":
      return clamp(42 + Math.round(persona.stubbornness * 0.15), 25, 68);
    case "stubborn":
      return clamp(48 + Math.round(persona.stubbornness * 0.18), 30, 75);
    case "aggressive":
      return clamp(58 + Math.round(persona.stubbornness * 0.2), 40, 82);
  }
}

function buildInitialObjections(
  roleKind: RoleKind,
): ObjectionRecord[] {
  const bank = getRoleBank(roleKind);
  return bank.objections.map((obj) => ({
    id: obj.id,
    topic: obj.topic,
    prompt: obj.prompt,
    addressed: false,
    raisedOnTurn: 0,
  }));
}

function readOpaque(state: EngineState): SimOpaqueState {
  return state.opaque as unknown as SimOpaqueState;
}

function buildSlots(
  scenario: Readonly<Scenario>,
  opaque: SimOpaqueState,
  state: EngineState,
  parsed: ParsedUserTurn | null,
  turn: number,
): InterpolationSlots {
  const constraint =
    scenario.constraints.length > 0
      ? (scenario.constraints[turn % scenario.constraints.length] ??
        scenario.constraints[0] ??
        "your stated boundary")
      : "your stated boundary";
  const ask =
    parsed?.concreteAsk ??
    opaque.lastConcreteAsk ??
    scenario.goal;
  const offered =
    state.offeredTerms[state.offeredTerms.length - 1] ??
    `a phased step toward ${scenario.goal}`;

  return {
    counterpart: scenario.counterpart || "the other person",
    role: scenario.role || "counterpart",
    topic: scenario.topic || "this issue",
    goal: scenario.goal || "a fair outcome",
    constraint,
    ask,
    offered,
  };
}

export function openingLine(
  scenario: Readonly<Scenario>,
  seed: number,
): string {
  const roleKind = classifyRole(scenario);
  const bank = getRoleBank(roleKind);
  const persona = resolveEffectivePersona(scenario.persona);
  const slots: InterpolationSlots = {
    counterpart: scenario.counterpart || "the other person",
    role: scenario.role || "counterpart",
    topic: scenario.topic || "this issue",
    goal: scenario.goal || "a fair outcome",
    constraint: scenario.constraints[0] ?? "your stated boundary",
    ask: scenario.goal || "what you're asking for",
    offered: "a workable next step",
  };
  const raw = pickDeterministic(bank.openingLines, seed, 3);
  const interpolated = interpolateLine(raw, slots);
  return styleResponse(interpolated, "acknowledgement", persona, seed, 0, []);
}

function chooseMove(
  turn: number,
  trust: number,
  pressure: number,
  unresolvedQuestions: readonly string[],
  objections: readonly ObjectionRecord[],
  opaque: SimOpaqueState,
  persona: EffectivePersona,
  parsed: ParsedUserTurn,
): { move: MoveType; nextPhase: ConversationPhase } {
  if (opaque.phase === "closed") {
    const closeMove: MoveType =
      opaque.closeOutcome === "agreement"
        ? "close_agreement"
        : opaque.closeOutcome === "impasse"
          ? "close_impasse"
          : "close_next_step";
    return { move: closeMove, nextPhase: "closed" };
  }

  const stubbornGateTurn =
    persona.stubbornness >= 70 ||
    persona.preset === "stubborn" ||
    persona.preset === "skeptical"
      ? 5
      : persona.stubbornness >= 35
        ? 4
        : 3;

  const maxObjectionsToTest =
    persona.stubbornness >= 65 ? 3 : persona.stubbornness >= 35 ? 2 : 1;
  const requiredAddressedObjections = persona.stubbornness >= 65 ? 2 : 1;

  const addressedObjections = objections.filter((o) => o.addressed).length;
  const raisedObjections = objections.filter((o) => o.raisedOnTurn > 0).length;
  const unraisedObjection = objections.find((o) => o.raisedOnTurn === 0);
  const hasConstraints = opaque.scenario.constraints.length > 0;

  // Bounded close evaluation from turn 8+ (or turn 7 if explicit wrap-up with high trust)
  const canCloseEarly =
    turn >= 7 &&
    parsed.primaryIntent === "wrap_up" &&
    opaque.concessionsMade >= 1 &&
    trust >= 62;

  if (turn >= 8 || canCloseEarly) {
    const canAgree =
      trust >= 60 + Math.round(persona.stubbornness * 0.12) &&
      opaque.concessionsMade >= 1 &&
      pressure < 58 &&
      !(persona.stubbornness >= 85 && persona.compromise < 25);

    if (canAgree) {
      return { move: "close_agreement", nextPhase: "closed" };
    }
    if (pressure >= 74 || (turn >= 9 && trust < 34)) {
      return { move: "close_impasse", nextPhase: "closed" };
    }
    if (
      turn >= 10 ||
      (turn >= 8 &&
        (parsed.primaryIntent === "wrap_up" ||
          opaque.concessionsMade >= 1 ||
          addressedObjections >= 2))
    ) {
      return { move: "close_next_step", nextPhase: "closed" };
    }
  }

  // Boundary probe when user asserts a boundary or constraints exist and haven't been probed yet
  if (
    hasConstraints &&
    (parsed.assertedBoundary ||
      (turn >= 3 && opaque.lastMoveType !== "boundary_probe" && turn % 4 === 0))
  ) {
    return {
      move: "boundary_probe",
      nextPhase:
        turn >= stubbornGateTurn ? "negotiating" : "testing_objections",
    };
  }

  // Deflection when pressure is high, user is combative, or stubborn skeptic is pushed early
  const earlyPush =
    turn < stubbornGateTurn &&
    persona.stubbornness >= 35 &&
    (parsed.primaryIntent === "concrete_ask" ||
      parsed.primaryIntent === "concession_offer") &&
    trust < 55;
  if (
    (parsed.combative || pressure >= 62 || earlyPush) &&
    opaque.lastMoveType !== "deflection" &&
    opaque.deflectionsUsed < 3
  ) {
    return {
      move: "deflection",
      nextPhase:
        turn >= stubbornGateTurn ? "negotiating" : "testing_objections",
    };
  }

  // Raise unraised role-specific objections before negotiating concessions
  if (
    unraisedObjection &&
    raisedObjections < maxObjectionsToTest &&
    (turn <= stubbornGateTurn ||
      (opaque.lastMoveType !== "objection" &&
        addressedObjections < requiredAddressedObjections))
  ) {
    return {
      move: "objection",
      nextPhase: "testing_objections",
    };
  }

  // Ask clarifying questions if user is vague or we have few open questions
  if (
    (parsed.vague || unresolvedQuestions.length === 0) &&
    opaque.lastMoveType !== "question" &&
    turn <= 7
  ) {
    return {
      move: "question",
      nextPhase:
        turn >= stubbornGateTurn ? "negotiating" : opaque.phase,
    };
  }

  // Counter-offer once past the stubbornness gate and required objections are addressed (or turn >= 6)
  if (
    turn >= stubbornGateTurn &&
    (addressedObjections >= requiredAddressedObjections || turn >= 6) &&
    (opaque.lastMoveType !== "counter_offer" ||
      parsed.offeredConcession ||
      parsed.concreteAsk !== null)
  ) {
    return { move: "counter_offer", nextPhase: "negotiating" };
  }

  // Otherwise alternate between questioning and raising/testing objections
  if (opaque.lastMoveType !== "question") {
    return { move: "question", nextPhase: "testing_objections" };
  }
  return { move: "acknowledgement", nextPhase: "negotiating" };
}

export function createSimulationEngine(): SimulationEngine {
  return {
    start(scenario: Readonly<Scenario>, seed: number): EngineState {
      const snapshot = cloneScenario(scenario);
      const roleKind = classifyRole(snapshot);
      const persona = resolveEffectivePersona(snapshot.persona);
      const trust = initialTrust(persona);
      const pressure = initialPressure(persona);

      const opaque: SimOpaqueState = {
        scenario: snapshot,
        seed,
        roleKind,
        phase: "exploring",
        objections: buildInitialObjections(roleKind),
        concessionsMade: 0,
        deflectionsUsed: 0,
        lastConcreteAsk: null,
        lastMoveType: null,
        lastQuestionAsked: null,
        closeOutcome: null,
        turnsInClose: 0,
      };

      return {
        version: ENGINE_VERSION,
        turn: 0,
        trust,
        pressure,
        unresolvedQuestions: [],
        offeredTerms: [],
        repeatedMoves: [],
        priorLines: [],
        opaque: opaque as unknown as Readonly<Record<string, unknown>>,
      };
    },

    advance(state: EngineState, text: string): {
      response: string;
      state: EngineState;
    } {
      const prevOpaque = readOpaque(state);
      const scenario = prevOpaque.scenario;
      const persona = resolveEffectivePersona(scenario.persona);
      const bank = getRoleBank(prevOpaque.roleKind);
      const nextTurn = state.turn + 1;

      const parsed = analyzeUserTurn(
        text,
        state.unresolvedQuestions,
        scenario.constraints,
      );

      // Track repeated moves
      const isRepeatedMove = state.repeatedMoves.includes(parsed.moveSignature);
      const nextRepeatedMoves = isRepeatedMove
        ? [...state.repeatedMoves]
        : [...state.repeatedMoves, parsed.moveSignature];

      // Update trust & pressure deterministically
      let trustDelta = 0;
      let pressureDelta = 0;

      if (parsed.acknowledgedOther) {
        trustDelta += 8;
        pressureDelta -= 6;
      }
      if (parsed.addressedQuestion) {
        trustDelta += 6;
        pressureDelta -= 4;
      }
      if (parsed.intents.includes("justification")) {
        trustDelta += 6;
      }
      if (parsed.offeredConcession) {
        trustDelta += 9;
        pressureDelta -= 7;
      }
      if (parsed.assertedBoundary) {
        trustDelta += 2;
        if (persona.stubbornness >= 65) {
          pressureDelta += 4;
        }
      }
      if (parsed.combative) {
        trustDelta -= 12;
        pressureDelta += 14;
      }
      if (parsed.vague) {
        trustDelta -= 5;
        pressureDelta += 6;
      }
      if (isRepeatedMove) {
        trustDelta -= 3;
        pressureDelta += 5;
      }

      // Stubbornness dampens trust gains slightly
      if (trustDelta > 0 && persona.stubbornness >= 70) {
        trustDelta = Math.max(1, Math.round(trustDelta * 0.75));
      }

      const nextTrust = clamp(state.trust + trustDelta, 0, 100);
      const nextPressure = clamp(state.pressure + pressureDelta, 0, 100);

      // Resolve oldest unresolved question if user answered it
      const nextUnresolved = parsed.addressedQuestion
        ? state.unresolvedQuestions.slice(1)
        : [...state.unresolvedQuestions];

      // Update objection tracking: mark earliest raised & unaddressed objection as addressed
      // when user provides justification, acknowledgement, concession, or answers a question.
      let markedAddressed = false;
      const canAddressObjection =
        parsed.acknowledgedOther ||
        parsed.offeredConcession ||
        parsed.addressedQuestion ||
        parsed.intents.includes("justification");

      const nextObjections = prevOpaque.objections.map((obj) => {
        if (
          !markedAddressed &&
          canAddressObjection &&
          obj.raisedOnTurn > 0 &&
          !obj.addressed
        ) {
          markedAddressed = true;
          return { ...obj, addressed: true };
        }
        return { ...obj };
      });

      const { move, nextPhase } = chooseMove(
        nextTurn,
        nextTrust,
        nextPressure,
        nextUnresolved,
        nextObjections,
        prevOpaque,
        persona,
        parsed,
      );

      const slots = buildSlots(scenario, prevOpaque, state, parsed, nextTurn);
      const avoid = new Set(state.priorLines);
      const turnSeed =
        prevOpaque.seed ^ hashString(`${nextTurn}:${parsed.normalized}`);

      let coreLine = "";
      let nextConcessions = prevOpaque.concessionsMade;
      let nextDeflections = prevOpaque.deflectionsUsed;
      let nextOfferedTerms = [...state.offeredTerms];
      let nextLastQuestion = prevOpaque.lastQuestionAsked;
      let nextCloseOutcome = prevOpaque.closeOutcome;

      switch (move) {
        case "question": {
          const rawQ = pickDeterministic(bank.questions, turnSeed, 11, avoid);
          coreLine = interpolateLine(rawQ, slots);
          nextUnresolved.push(coreLine);
          nextLastQuestion = coreLine;
          break;
        }
        case "objection": {
          const targetIdx = nextObjections.findIndex(
            (o) => o.raisedOnTurn === 0,
          );
          const obj =
            targetIdx >= 0
              ? nextObjections[targetIdx]
              : nextObjections[nextTurn % nextObjections.length];
          if (targetIdx >= 0 && obj) {
            nextObjections[targetIdx] = { ...obj, raisedOnTurn: nextTurn };
          }
          coreLine = interpolateLine(
            obj?.prompt ?? bank.objections[0]!.prompt,
            slots,
          );
          break;
        }
        case "deflection": {
          const rawD = pickDeterministic(
            bank.deflections,
            turnSeed,
            23,
            avoid,
          );
          coreLine = interpolateLine(rawD, slots);
          nextDeflections += 1;
          break;
        }
        case "boundary_probe": {
          const rawB = pickDeterministic(
            bank.boundaryProbes,
            turnSeed,
            37,
            avoid,
          );
          coreLine = interpolateLine(rawB, slots);
          break;
        }
        case "counter_offer": {
          const tier =
            persona.compromise >= 65
              ? bank.counterOffers.highCompromise
              : persona.compromise >= 35
                ? bank.counterOffers.midCompromise
                : bank.counterOffers.lowCompromise;
          const rawC = pickDeterministic(tier, turnSeed, 43, avoid);
          coreLine = interpolateLine(rawC, slots);
          nextConcessions += 1;
          const termSummary =
            persona.compromise >= 65
              ? `near-full move on ${slots.ask}`
              : persona.compromise >= 35
                ? `phased compromise on ${slots.topic}`
                : `limited step on ${slots.topic}`;
          if (!nextOfferedTerms.includes(termSummary)) {
            nextOfferedTerms.push(termSummary);
          }
          break;
        }
        case "acknowledgement": {
          const rawA = pickDeterministic(
            bank.acknowledgements,
            turnSeed,
            53,
            avoid,
          );
          coreLine = interpolateLine(rawA, slots);
          break;
        }
        case "close_agreement": {
          nextCloseOutcome = "agreement";
          const rawClose = pickDeterministic(
            bank.closings.agreement,
            turnSeed,
            61,
            avoid,
          );
          coreLine = interpolateLine(rawClose, slots);
          break;
        }
        case "close_next_step": {
          nextCloseOutcome = "next_step";
          const rawClose = pickDeterministic(
            bank.closings.nextStep,
            turnSeed,
            67,
            avoid,
          );
          coreLine = interpolateLine(rawClose, slots);
          break;
        }
        case "close_impasse": {
          nextCloseOutcome = "impasse";
          const rawClose = pickDeterministic(
            bank.closings.impasse,
            turnSeed,
            71,
            avoid,
          );
          coreLine = interpolateLine(rawClose, slots);
          break;
        }
      }

      const response = styleResponse(
        coreLine,
        move,
        persona,
        prevOpaque.seed,
        nextTurn,
        state.priorLines,
      );

      const nextOpaque: SimOpaqueState = {
        scenario,
        seed: prevOpaque.seed,
        roleKind: prevOpaque.roleKind,
        phase: nextPhase,
        objections: nextObjections,
        concessionsMade: nextConcessions,
        deflectionsUsed: nextDeflections,
        lastConcreteAsk: parsed.concreteAsk ?? prevOpaque.lastConcreteAsk,
        lastMoveType: move,
        lastQuestionAsked: nextLastQuestion,
        closeOutcome: nextCloseOutcome,
        turnsInClose:
          nextPhase === "closed" ? prevOpaque.turnsInClose + 1 : 0,
      };

      const nextState: EngineState = {
        version: ENGINE_VERSION,
        turn: nextTurn,
        trust: nextTrust,
        pressure: nextPressure,
        unresolvedQuestions: nextUnresolved,
        offeredTerms: nextOfferedTerms,
        repeatedMoves: nextRepeatedMoves,
        priorLines: [...state.priorLines, response],
        opaque: nextOpaque as unknown as Readonly<Record<string, unknown>>,
      };

      return { response, state: nextState };
    },
  };
}

export const simulationEngine: SimulationEngine = createSimulationEngine();
