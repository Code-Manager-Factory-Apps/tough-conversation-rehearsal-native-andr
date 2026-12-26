import { describe, expect, it } from "vitest";
import type {
  CoachingService,
  Exchange,
  Run,
  RunReview,
  Scenario,
  TurnTip,
} from "../contracts.ts";
import { ENGINE_VERSION, normalizeText, simulationEngine } from "../simulation/index.ts";
import {
  compareRuns,
  completeRun,
  continueRunTurn,
  createEmptyRerun,
  forkRunAtTurn,
} from "./index.ts";

function makeScenario(): Scenario {
  return {
    id: "scenario-raise-1",
    revision: 1,
    topic: "Ask for a raise after taking on more responsibility",
    counterpart: "Morgan",
    role: "My manager",
    goal: "Agree on a 10% salary increase and a clear review date",
    constraints: [
      "Keep the conversation respectful",
      "I need a concrete next step even if the answer is not today",
    ],
    persona: {
      preset: "skeptical",
      tone: 65,
      stubbornness: 68,
      compromise: 38,
      chattiness: 50,
    },
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
  };
}

function makeCoaching(): CoachingService {
  return {
    assess(previousPrompt: string, text: string): TurnTip {
      const hasAck = /\b(understand|appreciate|hear|budget|thanks)\b/i.test(text);
      const hasNumber = /\b\d+%|\bdate\b|\bnext step\b/i.test(text);
      return {
        summary: hasAck
          ? "Acknowledges their perspective while stating your ask."
          : "Try acknowledging their constraint before repeating your request.",
        signals: {
          acknowledged: hasAck,
          specific: hasNumber,
          promptLength: previousPrompt.length,
        },
      };
    },
    summarize(run: Run): RunReview {
      const last = run.exchanges[run.exchanges.length - 1];
      const trust = last?.engineState.trust ?? 40;
      const pressure = last?.engineState.pressure ?? 50;
      const outcome =
        pressure >= 75 ? "escalated" : trust >= 52 ? "reached" : "stalled";
      return {
        outcome,
        summary: `Finished after ${run.exchanges.length} exchanges.`,
        clarity: { value: 74, explanation: "Clear request." },
        empathy: { value: trust, explanation: "Reflected counterpart concerns." },
        firmness: { value: 70, explanation: "Held stated boundaries." },
        strengths: [
          {
            exchangeId: run.exchanges[0]?.id ?? "ex-0",
            label: "Clear opening",
            alternative: "Keep anchoring to your goal.",
          },
        ],
        opportunities: [
          {
            exchangeId: last?.id ?? "ex-last",
            label: "Closing next step",
            alternative: "Ask for a specific follow-up date.",
          },
        ],
      };
    },
  };
}

function buildFourTurnRun(coaching: CoachingService): Run {
  const scenario = makeScenario();
  const seed = 42;
  let state = simulationEngine.start(scenario, seed);
  const userTurns = [
    "Thanks for meeting. I'd like to discuss a 10% raise for the extra scope I took on.",
    "I get that budgets are tight, so what would it take to review this in Q2?",
    "I can share the project metrics this week, and I'd appreciate a concrete date.",
    "If 10% isn't possible now, could we agree on 6% now and a Q2 review?",
  ];

  const exchanges: Exchange[] = [];
  let prevPrompt = "";

  for (let i = 0; i < userTurns.length; i++) {
    const text = userTurns[i]!;
    const result = simulationEngine.advance(state, text);
    const tip = coaching.assess(prevPrompt, text);
    exchanges.push({
      id: `orig-ex-${i}`,
      index: i,
      userMessage: text,
      normalizedUserMessage: normalizeText(text),
      response: result.response,
      engineState: result.state,
      tip,
      createdAt: `2026-12-27T00:0${i}:00.000Z`,
    });
    state = result.state;
    prevPrompt = result.response;
  }

  const run: Run = {
    id: "run-original-1",
    scenario,
    seed,
    engineVersion: ENGINE_VERSION,
    status: "completed",
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:05:00.000Z",
    exchanges,
  };
  run.finalReview = coaching.summarize(run);
  return run;
}

describe("What-if replay branching and comparison", () => {
  it("forks the first, middle, and last replies with preserved prefixes, regenerated responses, and untouched parent", () => {
    const coaching = makeCoaching();
    const original = buildFourTurnRun(coaching);
    const originalSnapshot = JSON.stringify(original);

    // 1. Fork at FIRST reply (index 0)
    const firstFork = forkRunAtTurn(original, {
      forkIndex: 0,
      revisedUserMessage: "You need to pay me 15% more right now or I am leaving.",
      simulation: simulationEngine,
      coaching,
    });
    expect(firstFork.parentRunId).toBe(original.id);
    expect(firstFork.forkIndex).toBe(0);
    expect(firstFork.exchanges).toHaveLength(1);
    expect(firstFork.exchanges[0]?.userMessage).toBe(
      "You need to pay me 15% more right now or I am leaving.",
    );
    expect(firstFork.exchanges[0]?.response).not.toBe(original.exchanges[0]?.response);
    expect(firstFork.exchanges[0]?.tip).toBeDefined();

    // 2. Fork at MIDDLE reply (index 2)
    const middleFork = forkRunAtTurn(original, {
      forkIndex: 2,
      revisedUserMessage: "I hear your budget concern; let's set a concrete date next Tuesday to review the metrics.",
      simulation: simulationEngine,
      coaching,
    });
    expect(middleFork.parentRunId).toBe(original.id);
    expect(middleFork.forkIndex).toBe(2);
    expect(middleFork.exchanges).toHaveLength(3);
    // Prefix 0..1 preserved identically
    expect(middleFork.exchanges.slice(0, 2)).toEqual(original.exchanges.slice(0, 2));
    // Stale suffix (index 3) dropped
    expect(middleFork.exchanges[3]).toBeUndefined();
    expect(middleFork.exchanges[2]?.tip?.signals["acknowledged"]).toBe(true);

    // 3. Fork at LAST reply (index 3)
    const lastFork = forkRunAtTurn(original, {
      forkIndex: 3,
      revisedUserMessage: "I appreciate your time. Let's lock in a written date for the Q2 compensation review.",
      simulation: simulationEngine,
      coaching,
    });
    expect(lastFork.parentRunId).toBe(original.id);
    expect(lastFork.forkIndex).toBe(3);
    expect(lastFork.exchanges).toHaveLength(4);
    expect(lastFork.exchanges.slice(0, 3)).toEqual(original.exchanges.slice(0, 3));
    expect(lastFork.exchanges[3]?.userMessage).toContain("written date");

    // Original run must remain completely unchanged
    expect(JSON.stringify(original)).toBe(originalSnapshot);
  });

  it("continues interactively with fresh analysis and completes without letting coaching failures break flow", () => {
    const coaching = makeCoaching();
    const original = buildFourTurnRun(coaching);

    const branch = forkRunAtTurn(original, {
      forkIndex: 1,
      revisedUserMessage: "I understand the budget freeze. Could we agree on a 3-month checkpoint with clear targets?",
      simulation: simulationEngine,
      coaching,
    });

    const continued = continueRunTurn(branch, {
      userMessage: "Thank you, I appreciate that. Let's put those targets in writing.",
      simulation: simulationEngine,
      coaching,
    });
    expect(continued.exchanges).toHaveLength(3);
    expect(continued.exchanges[2]?.tip?.signals["acknowledged"]).toBe(true);

    const completed = completeRun(continued, { coaching });
    expect(completed.status).toBe("completed");
    expect(completed.finalReview).toBeDefined();

    // Coaching failure must not interrupt simulation or completion
    const brokenCoaching: CoachingService = {
      assess() {
        throw new Error("coaching down");
      },
      summarize() {
        throw new Error("summary down");
      },
    };
    const resilientContinue = continueRunTurn(branch, {
      userMessage: "Let's confirm the date.",
      simulation: simulationEngine,
      coaching: brokenCoaching,
    });
    expect(resilientContinue.exchanges).toHaveLength(3);
    const resilientComplete = completeRun(resilientContinue, { coaching: brokenCoaching });
    expect(resilientComplete.status).toBe("completed");
    expect(resilientComplete.finalReview).toBeUndefined();
  });

  it("creates an empty rerun without mutating the source run", () => {
    const coaching = makeCoaching();
    const original = buildFourTurnRun(coaching);
    const rerun = createEmptyRerun(original, { seed: 99 });

    expect(rerun.id).not.toBe(original.id);
    expect(rerun.exchanges).toEqual([]);
    expect(rerun.status).toBe("active");
    expect(rerun.parentRunId).toBeUndefined();
    expect(rerun.forkIndex).toBeUndefined();
    expect(rerun.scenario).toEqual(original.scenario);
    expect(original.exchanges).toHaveLength(4);
  });

  it("compares original and branch runs, allowing equivalent wording to reach the same outcome", () => {
    const coaching = makeCoaching();
    const original = buildFourTurnRun(coaching);

    const equivalentBranch = forkRunAtTurn(original, {
      forkIndex: 3,
      revisedUserMessage: "If 10% isn't possible today, could we do 6% now with a Q2 check-in?",
      simulation: simulationEngine,
      coaching,
    });
    const completedEquivalent = completeRun(equivalentBranch, { coaching });

    const comparison = compareRuns(original, completedEquivalent);
    expect(comparison.forkIndex).toBe(3);
    expect(comparison.sharedPrefixCount).toBe(3);
    expect(comparison.changedTurn?.originalUserMessage).toBe(original.exchanges[3]?.userMessage);
    expect(comparison.changedTurn?.branchUserMessage).toBe(
      completedEquivalent.exchanges[3]?.userMessage,
    );
    expect(comparison.outcomeComparison.originalOutcome).toBe(
      completedEquivalent.finalReview?.outcome,
    );
    expect(comparison.outcomeComparison.outcomeChanged).toBe(false);
    expect(comparison.rows).toHaveLength(4);
  });
});
