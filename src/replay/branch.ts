import type {
  CoachingService,
  EngineState,
  Exchange,
  Run,
  Scenario,
  SimulationEngine,
  TurnTip,
} from "../contracts.ts";
import { ENGINE_VERSION, normalizeText, openingLine, simulationEngine } from "../simulation/index.ts";

export interface ReplayDependencies {
  simulation?: SimulationEngine;
  coaching?: CoachingService;
  now?: () => string;
  createId?: (prefix: string) => string;
}

export interface ForkOptions extends ReplayDependencies {
  forkIndex: number;
  revisedUserMessage: string;
}

export interface ContinueOptions extends ReplayDependencies {
  userMessage: string;
}

function defaultNow(): string {
  return new Date().toISOString();
}

function defaultId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function cloneScenario(scenario: Readonly<Scenario>): Scenario {
  return {
    ...scenario,
    constraints: [...scenario.constraints],
    persona: { ...scenario.persona },
  };
}

export function cloneExchange(exchange: Readonly<Exchange>): Exchange {
  return cloneValue(exchange);
}

export function cloneRun(run: Readonly<Run>): Run {
  return cloneValue(run);
}

function safeAssess(
  coaching: CoachingService | undefined,
  previousPrompt: string,
  userMessage: string,
): TurnTip | undefined {
  if (!coaching) return undefined;
  try {
    const tip = coaching.assess(previousPrompt, userMessage);
    return tip ? cloneValue(tip) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Forks an existing run at `forkIndex` with revised user wording.
 * Copies exchanges strictly before `forkIndex`, restores the engine state
 * from the preceding exchange (or `start(scenario, seed)` when `forkIndex === 0`),
 * advances the simulation with the revised wording, and drops the stale suffix.
 * Never mutates `parentRun`.
 */
export function forkRunAtTurn(
  parentRun: Readonly<Run>,
  options: ForkOptions,
): Run {
  const { forkIndex, revisedUserMessage } = options;
  if (!Number.isInteger(forkIndex) || forkIndex < 0 || forkIndex >= parentRun.exchanges.length) {
    throw new RangeError(
      `forkIndex ${forkIndex} is out of bounds for run ${parentRun.id} with ${parentRun.exchanges.length} exchanges`,
    );
  }

  const trimmed = revisedUserMessage.trim();
  if (!trimmed) {
    throw new Error("Revised user message cannot be empty");
  }

  const simulation = options.simulation ?? simulationEngine;
  const now = (options.now ?? defaultNow)();
  const createId = options.createId ?? defaultId;
  const scenario = cloneScenario(parentRun.scenario);

  const prefix = parentRun.exchanges.slice(0, forkIndex).map(cloneExchange);
  const previousExchange = forkIndex > 0 ? prefix[forkIndex - 1] : undefined;
  const restoredState: EngineState = previousExchange
    ? cloneValue(previousExchange.engineState)
    : simulation.start(scenario, parentRun.seed);

  const previousPrompt = previousExchange
    ? previousExchange.response
    : openingLine(scenario, parentRun.seed);

  const { response, state } = simulation.advance(restoredState, revisedUserMessage);
  const tip = safeAssess(options.coaching, previousPrompt, revisedUserMessage);

  const forkedExchange: Exchange = {
    id: createId("ex"),
    index: forkIndex,
    userMessage: revisedUserMessage,
    normalizedUserMessage: normalizeText(revisedUserMessage),
    response,
    engineState: cloneValue(state),
    ...(tip ? { tip } : {}),
    createdAt: now,
  };

  return {
    id: createId("run"),
    scenario,
    seed: parentRun.seed,
    engineVersion: parentRun.engineVersion || ENGINE_VERSION,
    status: "active",
    createdAt: now,
    updatedAt: now,
    exchanges: [...prefix, forkedExchange],
    parentRunId: parentRun.id,
    forkIndex,
  };
}

/**
 * Appends a new interactive user turn to an active or forked run without mutating the input run.
 */
export function continueRunTurn(
  run: Readonly<Run>,
  options: ContinueOptions,
): Run {
  const trimmed = options.userMessage.trim();
  if (!trimmed) {
    throw new Error("User message cannot be empty");
  }

  const simulation = options.simulation ?? simulationEngine;
  const now = (options.now ?? defaultNow)();
  const createId = options.createId ?? defaultId;
  const scenario = cloneScenario(run.scenario);

  const existing = run.exchanges.map(cloneExchange);
  const lastExchange = existing.length > 0 ? existing[existing.length - 1] : undefined;
  const baseState: EngineState = lastExchange
    ? cloneValue(lastExchange.engineState)
    : simulation.start(scenario, run.seed);

  const previousPrompt = lastExchange
    ? lastExchange.response
    : openingLine(scenario, run.seed);

  const { response, state } = simulation.advance(baseState, options.userMessage);
  const tip = safeAssess(options.coaching, previousPrompt, options.userMessage);

  const nextExchange: Exchange = {
    id: createId("ex"),
    index: existing.length,
    userMessage: options.userMessage,
    normalizedUserMessage: normalizeText(options.userMessage),
    response,
    engineState: cloneValue(state),
    ...(tip ? { tip } : {}),
    createdAt: now,
  };

  return {
    ...cloneRun(run),
    status: "active",
    updatedAt: now,
    exchanges: [...existing, nextExchange],
    finalReview: undefined,
  };
}

/**
 * Completes a run and attaches a fresh coaching summary if a coaching service is available.
 * Feedback failures never interrupt completion.
 */
export function completeRun(
  run: Readonly<Run>,
  deps: ReplayDependencies = {},
): Run {
  const now = (deps.now ?? defaultNow)();
  const next = cloneRun(run);
  next.status = "completed";
  next.updatedAt = now;

  if (deps.coaching) {
    try {
      next.finalReview = cloneValue(deps.coaching.summarize(next));
    } catch {
      // Feedback failures must not interrupt run completion.
    }
  }

  return next;
}

/**
 * Starts a brand-new empty run from a scenario or an existing run's scenario snapshot.
 * Always starts with an empty exchange list and leaves any source run untouched.
 */
export function createEmptyRerun(
  source: Readonly<Scenario> | Readonly<Run>,
  options: {
    seed?: number;
    engineVersion?: string;
    now?: () => string;
    createId?: (prefix: string) => string;
  } = {},
): Run {
  const scenario = "scenario" in source
    ? cloneScenario(source.scenario)
    : cloneScenario(source);
  const now = (options.now ?? defaultNow)();
  const createId = options.createId ?? defaultId;
  const seed = options.seed ?? Math.floor(Math.random() * 1_000_000) + 1;

  return {
    id: createId("run"),
    scenario,
    seed,
    engineVersion: options.engineVersion ?? ("engineVersion" in source ? source.engineVersion : ENGINE_VERSION),
    status: "active",
    createdAt: now,
    updatedAt: now,
    exchanges: [],
  };
}
