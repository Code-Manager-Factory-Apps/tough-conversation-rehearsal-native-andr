import type {
  CoachingService,
  Exchange,
  PracticeScore,
  ReviewMoment,
  Run,
  RunReview,
  TurnTip,
} from "../contracts";

type Signals = {
  acknowledges: boolean;
  perspective: boolean;
  specificAsk: boolean;
  reason: boolean;
  directAnswer: boolean;
  hedge: boolean;
  hostile: boolean;
  evades: boolean;
  boundary: boolean;
  nextStep: boolean;
};

type AnalyzedExchange = { exchange: Exchange; signals: Signals; scores: [number, number, number] };

const patterns = {
  acknowledgement: /\b(i hear|i understand|i see|thanks for|thank you for|that makes sense|i appreciate|i can see)\b/i,
  perspective: /\b(you may|you might|from your|your concern|i know this|i realize|i can imagine|i recognize)\b/i,
  ask: /\b(can we|could we|could i|would you|i'd like|i want|i'm asking|please|let's agree|my request is|i need)\b/i,
  vague: /\b(just|things|something|a bit|somehow|a little|whatever)\b/i,
  reason: /\b(because|so that|which means|the reason|given that|as a result|this would)\b/i,
  hedge: /\b(maybe|perhaps|kind of|sort of|i guess|if that's okay|just|whatever you think|i don't know if)\b/i,
  hostility: /\b(you always|you never|ridiculous|stupid|shut up|your fault|idiot|what's wrong with you|i don't care)\b/i,
  evade: /\b(anyway|that's not the point|let's not talk about|we'll see|maybe later|i'd rather not|can we move on|not now)\b/i,
  boundary: /\b(i can't|i cannot|i won't|i will not|my limit|i need to|i'm not able to|i'm willing to .* but)\b/i,
  nextStep: /\b(by [a-z]+day|on [a-z]+day|next week|tomorrow|today|at \d|check in|follow up|next step|i can [a-z]+ by)\b/i,
  question: /\?\s*$/,
  concrete: /\b(\d+|\$\s?\d+|\d+\s?(%|hours?|days?|weeks?|months?))\b/i,
};

function signalsFor(previousPrompt: string, text: string): Signals {
  const prompt = previousPrompt.trim();
  const reply = text.trim();
  const promptAskedQuestion = patterns.question.test(prompt);
  const evades = patterns.evade.test(reply);
  const directAnswer = !promptAskedQuestion || (reply.length >= 12 && !evades && !/^\s*(no|yes|maybe|i don't know)\b/i.test(reply));
  return {
    acknowledges: patterns.acknowledgement.test(reply),
    perspective: patterns.perspective.test(reply),
    specificAsk: (patterns.ask.test(reply) && !patterns.vague.test(reply)) || patterns.concrete.test(reply),
    reason: patterns.reason.test(reply),
    directAnswer,
    hedge: patterns.hedge.test(reply),
    hostile: patterns.hostility.test(reply),
    evades,
    boundary: patterns.boundary.test(reply),
    nextStep: patterns.nextStep.test(reply),
  };
}

function clamp(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function turnScores(s: Signals): [number, number, number] {
  const clarity = 42 + (s.specificAsk ? 22 : 0) + (s.reason ? 14 : 0) + (s.directAnswer ? 14 : -18) - (s.evades ? 18 : 0);
  const empathy = 38 + (s.acknowledges ? 28 : 0) + (s.perspective ? 22 : 0) - (s.hostile ? 42 : 0);
  const firmness = 42 + (s.specificAsk ? 18 : 0) + (s.boundary ? 24 : 0) + (s.nextStep ? 10 : 0) - (s.hedge ? 20 : 0) - (s.hostile ? 22 : 0);
  return [clamp(clarity), clamp(empathy), clamp(firmness)];
}

function analyze(exchange: Exchange, prompt: string): AnalyzedExchange {
  const signals = signalsFor(prompt, exchange.userMessage);
  return { exchange, signals, scores: turnScores(signals) };
}

function average(items: AnalyzedExchange[], slot: 0 | 1 | 2): number {
  if (!items.length) return 50;
  return clamp(items.reduce((sum, item) => sum + item.scores[slot], 0) / items.length);
}

function score(value: number, explanation: string): PracticeScore {
  return { value, explanation };
}

function reasonFor(items: AnalyzedExchange[], keys: (keyof Signals)[], positive: string, negative: string): string {
  const count = items.filter(({ signals }) => keys.some((key) => signals[key])).length;
  if (count === 0) return negative;
  return `${positive} This showed up in ${count} of ${items.length} ${items.length === 1 ? "reply" : "replies"}.`;
}

function outcomeFor(run: Run, items: AnalyzedExchange[]): RunReview["outcome"] {
  if (run.status !== "completed") return "unfinished";
  const text = items.map(({ exchange }) => exchange.response).join(" ").toLowerCase();
  const reached = /\b(agree|agreed|we have a deal|let's do that|that works|we can make that work|confirmed|i'll do that|we'll do that)\b/.test(text);
  if (reached) return "reached";
  const escalation = items.filter(({ signals }) => signals.hostile).length;
  const hostileResponses = (text.match(/\b(unacceptable|this is over|don't contact me|i'm done|not discussing this)\b/g) ?? []).length;
  if (escalation >= 2 || hostileResponses >= 2) return "escalated";
  return "stalled";
}

function rewrite(run: Run, item: AnalyzedExchange, kind: "strength" | "opportunity"): string {
  const goal = run.scenario.goal.trim().replace(/[.!?]+$/, "");
  if (kind === "strength") {
    if (item.signals.acknowledges) return `I understand your concern. I’m asking for ${goal}, because it would help me plan a clear next step.`;
    if (item.signals.specificAsk) return `I’m asking for ${goal}. Could we agree on a next step and when we’ll check in?`;
    return `I hear your concern. I’m asking for ${goal}; could we decide on one practical next step?`;
  }
  if (item.signals.hostile) return `I’m frustrated, and I want to keep this constructive. Could we focus on ${goal} and agree what happens next?`;
  if (item.signals.evades || !item.signals.directAnswer) return `To answer your question directly: ${goal}. I understand the concern, and I’d suggest we ${goal}.`;
  if (item.signals.hedge) return `I’d like to ${goal}. This matters because it gives us a clear way forward. Could we agree on a next step?`;
  if (!item.signals.specificAsk) return `I hear what you’re saying. I’m asking for ${goal}, because it would address the main issue for me.`;
  return `I understand your perspective. I’m asking for ${goal}, and I can ${run.scenario.constraints[0] ? `work within ${run.scenario.constraints[0]}` : "discuss a practical next step"}.`;
}

function rankMoments(items: AnalyzedExchange[], type: "strength" | "opportunity"): AnalyzedExchange[] {
  return [...items].sort((a, b) => {
    const value = (item: AnalyzedExchange) => {
      const s = item.signals;
      if (type === "strength") return Number(s.acknowledges) * 3 + Number(s.perspective) * 2 + Number(s.specificAsk) * 2 + Number(s.reason) + Number(s.boundary) + Number(s.directAnswer) - Number(s.hostile) * 5 - Number(s.evades) * 3;
      return Number(s.hostile) * 4 + Number(s.evades) * 3 + Number(s.hedge) * 2 + Number(!s.specificAsk) * 2 + Number(!s.acknowledges);
    };
    const delta = value(b) - value(a);
    return delta || a.exchange.index - b.exchange.index;
  });
}

function moments(run: Run, items: AnalyzedExchange[], type: "strength" | "opportunity", excludedIds: Set<string> = new Set()): ReviewMoment[] {
  const candidates = rankMoments(items, type);
  const chosen: AnalyzedExchange[] = [];
  for (const candidate of candidates) {
    if (excludedIds.has(candidate.exchange.id)) continue;
    if (chosen.every((entry) => entry.exchange.id !== candidate.exchange.id)) chosen.push(candidate);
    if (chosen.length === 2) break;
  }
  // Short or malformed imported runs still get distinct, useful evidence entries where possible.
  return chosen.map((item) => ({
    exchangeId: item.exchange.id,
    label: type === "strength"
      ? `${item.signals.acknowledges ? "Acknowledged their concern" : item.signals.specificAsk ? "Made a clear request" : "Kept the conversation moving"} (turn ${item.exchange.index + 1})`
      : `${item.signals.hostile ? "Tone may have raised tension" : item.signals.evades ? "The question stayed open" : item.signals.hedge ? "The request sounded tentative" : "A clearer ask could help"} (turn ${item.exchange.index + 1})`,
    alternative: rewrite(run, item, type),
  })).slice(0, 2);
}

export class DeterministicCoachingService implements CoachingService {
  constructor(private readonly tipsEnabled = true) {}

  assess(previousPrompt: string, text: string): TurnTip | undefined {
    if (!this.tipsEnabled) return undefined;
    const s = signalsFor(previousPrompt, text);
    const strengths = [s.acknowledges && "You acknowledged their concern.", s.specificAsk && "Your ask is concrete.", s.directAnswer && "You responded to the point."]
      .filter((line): line is string => Boolean(line));
    const coaching = [s.hostile && "Try naming the problem without a personal attack.", s.evades && "Answer the open question directly.", s.hedge && "State the request without softening it.", !s.acknowledges && "A brief acknowledgement could lower defensiveness."]
      .filter((line): line is string => Boolean(line));
    const summary = coaching[0] ?? strengths[0] ?? "Try making one clear request and naming why it matters.";
    return { summary, signals: s };
  }

  summarize(run: Run): RunReview {
    const items: AnalyzedExchange[] = [];
    let prompt = run.scenario.topic;
    for (const exchange of run.exchanges) {
      items.push(analyze(exchange, prompt));
      prompt = exchange.response;
    }
    const strengths = moments(run, items, "strength");
    const opportunities = moments(run, items, "opportunity", new Set(strengths.map((moment) => moment.exchangeId)));
    const outcome = outcomeFor(run, items);
    const clarity = average(items, 0);
    const empathy = average(items, 1);
    const firmness = average(items, 2);
    const ending = outcome === "reached" ? "You reached an agreement or concrete next step."
      : outcome === "escalated" ? "The exchange showed signs of rising tension."
      : outcome === "unfinished" ? "This practice run ended before a closing outcome."
      : "The conversation ended with the main issue unresolved.";
    return {
      outcome,
      summary: `${ending} This review is based on your wording and the question or prompt immediately before each reply. It is practice feedback, not a prediction of the real conversation.`,
      clarity: score(clarity, reasonFor(items, ["specificAsk", "reason", "directAnswer"], "Your replies included clear asks, reasons, or direct answers.", "A specific request and a direct answer to the preceding question would make your point easier to follow.")),
      empathy: score(empathy, reasonFor(items, ["acknowledges", "perspective"], "You recognized the other person’s concern or perspective.", "Naming what you heard from the other person before making your point could show more understanding.") + (items.some(({ signals }) => signals.hostile) ? " Personal or dismissive wording lowered this score." : "")),
      firmness: score(firmness, reasonFor(items, ["specificAsk", "boundary", "nextStep"], "You stated requests, limits, or next steps.", "A direct request or respectful limit would make your position clearer.") + (items.some(({ signals }) => signals.hedge) ? " Hedging softened some requests." : "")),
      strengths,
      opportunities,
    };
  }
}

export function createCoachingService(options: { tipsEnabled?: boolean } = {}): CoachingService {
  return new DeterministicCoachingService(options.tipsEnabled ?? true);
}

export type { AnalyzedExchange, Signals };
