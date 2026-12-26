import type { Exchange, ReviewOutcome, Run, RunStatus, TurnTip } from "../contracts.ts";

export interface ComparisonRow {
  index: number;
  original?: Exchange;
  branch?: Exchange;
  isForkPoint: boolean;
  isSharedPrefix: boolean;
}

export interface ChangedTurnSummary {
  index: number;
  originalUserMessage: string;
  branchUserMessage: string;
  originalResponse: string;
  branchResponse: string;
  originalTip?: TurnTip;
  branchTip?: TurnTip;
}

export interface ScoreSnapshot {
  clarity?: number;
  empathy?: number;
  firmness?: number;
}

export interface OutcomeComparison {
  originalOutcome: ReviewOutcome | RunStatus;
  branchOutcome: ReviewOutcome | RunStatus;
  outcomeChanged: boolean;
  originalScores: ScoreSnapshot;
  branchScores: ScoreSnapshot;
  exchangeCountDelta: number;
}

export interface RunComparison {
  forkIndex: number;
  sharedPrefixCount: number;
  changedTurn: ChangedTurnSummary | null;
  rows: ComparisonRow[];
  outcomeComparison: OutcomeComparison;
}

function readOutcome(run: Readonly<Run>): ReviewOutcome | RunStatus {
  return run.finalReview?.outcome ?? run.status;
}

function readScores(run: Readonly<Run>): ScoreSnapshot {
  if (!run.finalReview) return {};
  return {
    clarity: run.finalReview.clarity.value,
    empathy: run.finalReview.empathy.value,
    firmness: run.finalReview.firmness.value,
  };
}

function resolveForkIndex(original: Readonly<Run>, branch: Readonly<Run>): number {
  if (typeof branch.forkIndex === "number" && branch.forkIndex >= 0) {
    return branch.forkIndex;
  }
  const limit = Math.min(original.exchanges.length, branch.exchanges.length);
  for (let i = 0; i < limit; i++) {
    const a = original.exchanges[i];
    const b = branch.exchanges[i];
    if (!a || !b || a.userMessage !== b.userMessage || a.response !== b.response) {
      return i;
    }
  }
  return limit;
}

/**
 * Compares an original run and a branched continuation across changed wording,
 * counterpart responses, aligned turns, and outcomes/scores.
 * Equivalent wording that leads to the same outcome is represented cleanly with `outcomeChanged: false`.
 */
export function compareRuns(original: Readonly<Run>, branch: Readonly<Run>): RunComparison {
  const forkIndex = resolveForkIndex(original, branch);
  const maxLen = Math.max(original.exchanges.length, branch.exchanges.length);
  const rows: ComparisonRow[] = [];
  let sharedPrefixCount = 0;

  for (let i = 0; i < maxLen; i++) {
    const origEx = original.exchanges[i];
    const branchEx = branch.exchanges[i];
    const isSharedPrefix = i < forkIndex && Boolean(origEx) && Boolean(branchEx);
    if (isSharedPrefix) sharedPrefixCount += 1;

    rows.push({
      index: i,
      ...(origEx ? { original: origEx } : {}),
      ...(branchEx ? { branch: branchEx } : {}),
      isForkPoint: i === forkIndex,
      isSharedPrefix,
    });
  }

  const origChanged = original.exchanges[forkIndex];
  const branchChanged = branch.exchanges[forkIndex];
  const changedTurn: ChangedTurnSummary | null =
    origChanged && branchChanged
      ? {
          index: forkIndex,
          originalUserMessage: origChanged.userMessage,
          branchUserMessage: branchChanged.userMessage,
          originalResponse: origChanged.response,
          branchResponse: branchChanged.response,
          ...(origChanged.tip ? { originalTip: origChanged.tip } : {}),
          ...(branchChanged.tip ? { branchTip: branchChanged.tip } : {}),
        }
      : null;

  const originalOutcome = readOutcome(original);
  const branchOutcome = readOutcome(branch);

  return {
    forkIndex,
    sharedPrefixCount,
    changedTurn,
    rows,
    outcomeComparison: {
      originalOutcome,
      branchOutcome,
      outcomeChanged: originalOutcome !== branchOutcome,
      originalScores: readScores(original),
      branchScores: readScores(branch),
      exchangeCountDelta: branch.exchanges.length - original.exchanges.length,
    },
  };
}
