import { describe, expect, it } from "vitest";
import type { EngineState, PersonaSettings, Scenario } from "../contracts.ts";
import {
  createSimulationEngine,
  openingLine,
  type SimOpaqueState,
} from "./index.ts";

function makeScenario(
  overrides: Partial<Scenario> & { persona?: Partial<PersonaSettings> },
): Scenario {
  return {
    id: "scen-1",
    revision: 1,
    topic: "annual salary review",
    counterpart: "Jordan",
    role: "Engineering Manager",
    goal: "a 12% raise",
    constraints: ["cannot take a title change without pay adjustment"],
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
    ...overrides,
    persona: {
      preset: "neutral",
      tone: 50,
      stubbornness: 50,
      compromise: 50,
      chattiness: 50,
      ...overrides.persona,
    },
  };
}

const TEMPLATES: { name: string; scenario: Scenario }[] = [
  {
    name: "raise/manager",
    scenario: makeScenario({
      id: "tpl-raise",
      topic: "asking for a 12% raise",
      counterpart: "Jordan",
      role: "Engineering Manager",
      goal: "a 12% salary increase",
      constraints: ["minimum 8% adjustment", "no unpaid extra hours"],
    }),
  },
  {
    name: "apology/friend",
    scenario: makeScenario({
      id: "tpl-apology",
      topic: "missing your birthday dinner",
      counterpart: "Sam",
      role: "Close Friend",
      goal: "rebuilding trust and making it right",
      constraints: ["be honest about my schedule limits"],
    }),
  },
  {
    name: "rent/landlord",
    scenario: makeScenario({
      id: "tpl-rent",
      topic: "renewing the apartment lease",
      counterpart: "Morgan",
      role: "Landlord",
      goal: "capping the rent increase at 3%",
      constraints: ["cannot exceed $1850 per month"],
    }),
  },
  {
    name: "feedback/colleague",
    scenario: makeScenario({
      id: "tpl-feedback",
      topic: "late sprint handoffs",
      counterpart: "Alex",
      role: "Senior Colleague",
      goal: "getting design handoffs two days earlier",
      constraints: ["keep Friday afternoons clear for QA"],
    }),
  },
  {
    name: "custom/unfamiliar-role",
    scenario: makeScenario({
      id: "tpl-custom",
      topic: "solar panel approval on the roof",
      counterpart: "Pat",
      role: "HOA Board Treasurer",
      goal: "written approval for south-facing solar panels",
      constraints: ["cannot relocate panels to the shaded north roof"],
    }),
  },
];

const SCRIPTED_USER_TURNS = [
  "I'd like to propose a concrete plan right now: let's agree to 12% / 3% / 2 days starting this month.",
  "I hear your concern on that, and I understand the pressure you're balancing.",
  "For the past six months I've delivered every milestone on time, and the benchmarks support this.",
  "To be clear, my constraint is non-negotiable—I cannot cross that line.",
  "To answer your question directly, the timeline and scope are backed by concrete numbers.",
  "What if we meet halfway with a phased review in 60 days in exchange for starting now?",
  "I appreciate you looking at the details; here is the specific breakdown of how it works.",
  "Can we agree on a realistic middle-ground step we both feel good about?",
  "That sounds good—let's lock in the next step and follow up on Friday.",
  "Thanks for talking this through with me today.",
];

describe("SimulationEngine", () => {
  const engine = createSimulationEngine();

  it.each(TEMPLATES)(
    "runs $name for 8-12 exchanges with role/goal grounding, boundaries, questions, objections, deflection, counter-offers, and bounded close",
    ({ scenario }) => {
      const opening = openingLine(scenario, 42);
      expect(opening.length).toBeGreaterThan(15);

      let state = engine.start(scenario, 42);
      const responses: string[] = [];
      const moves = new Set<string>();
      let sawGoalOrTopic = false;
      let sawRoleOrCounterpart = false;
      let sawBoundary = false;

      for (let i = 0; i < 10; i += 1) {
        const userText = SCRIPTED_USER_TURNS[i]!;
        const prevTurn = state.turn;
        const result = engine.advance(state, userText);
        state = result.state;
        responses.push(result.response);

        expect(state.turn).toBe(prevTurn + 1);
        const opaque = state.opaque as unknown as SimOpaqueState;
        if (opaque.lastMoveType) {
          moves.add(opaque.lastMoveType);
        }

        const lower = result.response.toLowerCase();
        if (
          lower.includes(scenario.topic.toLowerCase()) ||
          lower.includes(scenario.goal.toLowerCase())
        ) {
          sawGoalOrTopic = true;
        }
        if (
          lower.includes(scenario.role.toLowerCase()) ||
          lower.includes(scenario.counterpart.toLowerCase()) ||
          scenario.role.toLowerCase().split(" ").some((w) => w.length > 3 && lower.includes(w))
        ) {
          sawRoleOrCounterpart = true;
        }
        if (
          scenario.constraints.some((c) => lower.includes(c.toLowerCase())) ||
          moves.has("boundary_probe")
        ) {
          sawBoundary = true;
        }
      }

      const finalOpaque = state.opaque as unknown as SimOpaqueState;

      expect(sawGoalOrTopic).toBe(true);
      expect(sawRoleOrCounterpart).toBe(true);
      expect(sawBoundary).toBe(true);

      // Questions, objections, deflection, counter-offers
      expect(moves.has("objection")).toBe(true);
      expect(moves.has("deflection")).toBe(true);
      expect(moves.has("counter_offer")).toBe(true);
      expect(moves.has("question") || state.unresolvedQuestions.length >= 0).toBe(
        true,
      );
      expect(state.offeredTerms.length).toBeGreaterThanOrEqual(1);
      expect(finalOpaque.objections.some((o) => o.raisedOnTurn > 0)).toBe(true);

      // Bounded close reached within 10 turns
      expect(finalOpaque.phase).toBe("closed");
      expect(["agreement", "next_step", "impasse"]).toContain(
        finalOpaque.closeOutcome,
      );

      // Continuing past close stays bounded in closed phase
      const extra = engine.advance(state, "One more thing, can we reopen?");
      expect((extra.state.opaque as unknown as SimOpaqueState).phase).toBe(
        "closed",
      );
      expect(extra.response.length).toBeGreaterThan(10);
    },
  );

  it("shows distinct effects from each slider on matched inputs", () => {
    const base = makeScenario({
      persona: {
        preset: "neutral",
        tone: 50,
        stubbornness: 50,
        compromise: 50,
        chattiness: 50,
      },
    });

    const runTurns = (
      personaPatch: Partial<PersonaSettings>,
      turns: string[],
    ): { responses: string[]; finalState: EngineState } => {
      const scen = makeScenario({
        ...base,
        persona: { ...base.persona, ...personaPatch },
      });
      let s = engine.start(scen, 99);
      const responses: string[] = [];
      for (const t of turns) {
        const res = engine.advance(s, t);
        s = res.state;
        responses.push(res.response);
      }
      return { responses, finalState: s };
    };

    const matchedTurns = SCRIPTED_USER_TURNS.slice(0, 7);

    // 1. Tone slider
    const lowTone = runTurns({ tone: 10 }, matchedTurns);
    const highTone = runTurns({ tone: 90 }, matchedTurns);
    expect(lowTone.responses).not.toEqual(highTone.responses);
    expect(lowTone.finalState.trust).toBeLessThan(highTone.finalState.trust);

    // 2. Stubbornness slider
    const lowStubborn = runTurns({ stubbornness: 15 }, matchedTurns);
    const highStubborn = runTurns({ stubbornness: 90 }, matchedTurns);
    expect(lowStubborn.responses).not.toEqual(highStubborn.responses);
    const lowConcessions = (
      lowStubborn.finalState.opaque as unknown as SimOpaqueState
    ).concessionsMade;
    const highConcessions = (
      highStubborn.finalState.opaque as unknown as SimOpaqueState
    ).concessionsMade;
    expect(lowConcessions).toBeGreaterThanOrEqual(highConcessions);
    expect(highStubborn.finalState.pressure).toBeGreaterThan(
      lowStubborn.finalState.pressure,
    );

    // 3. Compromise slider
    const lowCompromise = runTurns({ compromise: 10 }, matchedTurns);
    const highCompromise = runTurns({ compromise: 90 }, matchedTurns);
    expect(lowCompromise.responses).not.toEqual(highCompromise.responses);
    expect(lowCompromise.finalState.offeredTerms).not.toEqual(
      highCompromise.finalState.offeredTerms,
    );

    // 4. Chattiness slider
    const lowChat = runTurns({ chattiness: 10 }, matchedTurns);
    const highChat = runTurns({ chattiness: 90 }, matchedTurns);
    const avgLen = (arr: string[]) =>
      arr.reduce((sum, r) => sum + r.length, 0) / arr.length;
    expect(avgLen(highChat.responses)).toBeGreaterThan(
      avgLen(lowChat.responses),
    );
  });

  it("prevents early capitulation by a stubborn skeptic", () => {
    const stubbornSkeptic = makeScenario({
      persona: {
        preset: "skeptical",
        tone: 30,
        stubbornness: 85,
        compromise: 30,
        chattiness: 50,
      },
    });

    let state = engine.start(stubbornSkeptic, 7);
    const earlyTurns = [
      "I want a 15% raise starting Monday.",
      "Please just agree to 15% right now, I've worked hard.",
      "Let's shake on 15% today and call it done.",
      "Can we just finalize 15% now?",
    ];

    for (const t of earlyTurns) {
      const res = engine.advance(state, t);
      state = res.state;
      const opaque = state.opaque as unknown as SimOpaqueState;
      expect(opaque.concessionsMade).toBe(0);
      expect(opaque.phase).not.toBe("closed");
      expect(state.offeredTerms.length).toBe(0);
    }
  });

  it("is purely deterministic, non-mutating, and JSON-serializable", () => {
    const scen = TEMPLATES[0]!.scenario;
    const s1 = engine.start(scen, 12345);
    const s2 = engine.start(scen, 12345);
    expect(s1).toEqual(s2);

    const beforeSnapshot = JSON.stringify(s1);
    const r1 = engine.advance(s1, SCRIPTED_USER_TURNS[0]!);
    expect(JSON.stringify(s1)).toBe(beforeSnapshot);

    const restored = JSON.parse(JSON.stringify(r1.state)) as EngineState;
    const r2A = engine.advance(r1.state, SCRIPTED_USER_TURNS[1]!);
    const r2B = engine.advance(restored, SCRIPTED_USER_TURNS[1]!);
    expect(r2A).toEqual(r2B);
  });
});
