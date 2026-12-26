import type { ParsedUserTurn, UserIntent } from "./types.ts";

export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^a-z0-9%$€£.,!?'\-\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const EMPATHY_PATTERNS = [
  /\bi understand\b/,
  /\bi get that\b/,
  /\bi hear you\b/,
  /\bmake(s)? sense\b/,
  /\bi appreciate\b/,
  /\bfrom your (side|perspective|point of view)\b/,
  /\bi know (this|it|that)('s| is| has been)\b/,
  /\bsorry\b/,
  /\bi apologize\b/,
  /\bmy fault\b/,
  /\bvalid\b/,
  /\bfair point\b/,
];

const BOUNDARY_PATTERNS = [
  /\bnon-?negotiable\b/,
  /\bcannot\b|\bcan't\b|\bwon't\b|\bnot able to\b/,
  /\bminimum\b|\bat least\b|\bno less than\b|\bno more than\b/,
  /\blimit\b|\bboundary\b|\bdealbreaker\b/,
  /\bneed to keep\b|\bmust have\b|\bhave to insist\b/,
  /\bnot willing to\b|\bcan't go (below|above|past)\b/,
];

const CONCESSION_PATTERNS = [
  /\bmeet halfway\b|\bmiddle ground\b|\bcompromise\b/,
  /\bwhat if we\b|\bhow about\b|\bwould you consider\b/,
  /\bi could\b|\bi'm willing to\b|\bi can offer\b|\bi can adjust\b/,
  /\bflexible on\b|\bopen to\b|\bin exchange\b|\bin return\b/,
  /\bphased\b|\btrial\b|\breview in\b|\bsplit\b/,
];

const JUSTIFICATION_PATTERNS = [
  /\bbecause\b|\bsince\b|\bgiven that\b|\bfor the past\b/,
  /\bmarket rate\b|\bcomparable\b|\bbenchmark\b|\brecord\b|\bmetrics\b/,
  /\bimpact\b|\bdelivered\b|\bresults\b|\bbudget\b|\bcost\b/,
  /\breason\b|\bevidence\b|\bexample\b|\btrack record\b/,
];

const COMBAT_PATTERNS = [
  /\bridiculous\b|\bunfair\b|\babsurd\b|\bwaste of time\b/,
  /\byou always\b|\byou never\b|\bwhatever\b|\bnot my problem\b/,
  /\bdemand\b|\btake it or leave it\b|\bultimatum\b/,
  /\bstop\b.*\bexcuses\b|\bblame\b/,
];

const WRAP_UP_PATTERNS = [
  /\bsounds good\b|\bdeal\b|\bagreed\b|\bwe have an agreement\b/,
  /\blet's do that\b|\bthat works\b|\bi can live with that\b/,
  /\bthank you for\b|\bthanks for talking\b|\bfollow up\b|\bnext step\b/,
  /\bwe're stuck\b|\bnot going to work\b|\blet's pause\b/,
];

const ASK_PATTERNS = [
  /\bi('d| would) like\b|\bi'm asking for\b|\bi need\b|\bi want\b/,
  /\bpropose\b|\brequest\b|\bsuggest\b|\baiming for\b/,
  /\braise\b|\bincrease\b|\bdiscount\b|\breduce\b|\bextend\b|\bapologize\b/,
];

const CONCRETE_TERM_REGEX =
  /(?:[$€£]\s?\d+(?:[.,]\d+)?k?|\d+(?:[.,]\d+)?\s?%|\d+\s?(?:days?|weeks?|months?|hours?|years?|percent))/gi;

function extractConcreteTerms(raw: string): string[] {
  const matches = raw.match(CONCRETE_TERM_REGEX);
  if (!matches) {
    return [];
  }
  const seen = new Set<string>();
  const results: string[] = [];
  for (const m of matches) {
    const cleaned = m.replace(/\s+/g, " ").trim();
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      results.push(cleaned);
    }
  }
  return results;
}

function extractConcreteAsk(raw: string, terms: string[]): string | null {
  if (terms.length > 0) {
    return terms.join(", ");
  }
  const clauses = raw
    .split(/[.!?]/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);

  for (const clause of clauses) {
    const lower = clause.toLowerCase();
    if (
      ASK_PATTERNS.some((p) => p.test(lower)) ||
      CONCESSION_PATTERNS.some((p) => p.test(lower))
    ) {
      return clause.length > 90 ? `${clause.slice(0, 87).trim()}...` : clause;
    }
  }
  return null;
}

function matchesAny(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((p) => p.test(text));
}

export function analyzeUserTurn(
  rawText: string,
  unresolvedQuestions: readonly string[],
  constraints: readonly string[],
): ParsedUserTurn {
  const normalized = normalizeText(rawText);
  const words = normalized.split(" ").filter((w) => w.length > 0);
  const mentionedTerms = extractConcreteTerms(rawText);
  const concreteAsk = extractConcreteAsk(rawText, mentionedTerms);

  const acknowledgedOther = matchesAny(normalized, EMPATHY_PATTERNS);
  const offeredConcession = matchesAny(normalized, CONCESSION_PATTERNS);
  const hasJustification =
    matchesAny(normalized, JUSTIFICATION_PATTERNS) || words.length >= 16;
  const combative = matchesAny(normalized, COMBAT_PATTERNS);
  const wrapUp = matchesAny(normalized, WRAP_UP_PATTERNS);

  let assertedBoundary = matchesAny(normalized, BOUNDARY_PATTERNS);
  if (!assertedBoundary && constraints.length > 0) {
    for (const c of constraints) {
      const cWords = normalizeText(c)
        .split(" ")
        .filter((w) => w.length >= 4);
      const overlap = cWords.filter((w) => normalized.includes(w));
      if (overlap.length >= 2) {
        assertedBoundary = true;
        break;
      }
    }
  }

  let addressedQuestion = false;
  if (unresolvedQuestions.length > 0 && words.length >= 5) {
    const latestQ = unresolvedQuestions[unresolvedQuestions.length - 1] ?? "";
    const qWords = normalizeText(latestQ)
      .split(" ")
      .filter((w) => w.length >= 4);
    const overlap = qWords.filter((w) => normalized.includes(w));
    if (
      overlap.length >= 1 ||
      mentionedTerms.length > 0 ||
      hasJustification ||
      offeredConcession
    ) {
      addressedQuestion = true;
    }
  }

  const vague =
    words.length < 5 &&
    mentionedTerms.length === 0 &&
    !acknowledgedOther &&
    !wrapUp &&
    !assertedBoundary;

  const intents: UserIntent[] = [];
  if (combative) intents.push("pushback_combat");
  if (wrapUp) intents.push("wrap_up");
  if (assertedBoundary) intents.push("boundary_firm");
  if (offeredConcession) intents.push("concession_offer");
  if (concreteAsk || matchesAny(normalized, ASK_PATTERNS)) {
    intents.push("concrete_ask");
  }
  if (acknowledgedOther) intents.push("empathy_ack");
  if (addressedQuestion) intents.push("answer_question");
  if (hasJustification) intents.push("justification");
  if (vague || intents.length === 0) intents.push("vague_or_dodge");

  const primaryIntent = intents[0] ?? "vague_or_dodge";
  const moveSignature = `${primaryIntent}:${mentionedTerms.join("+") || "none"}`;

  return {
    raw: rawText,
    normalized,
    primaryIntent,
    intents,
    concreteAsk,
    mentionedTerms,
    addressedQuestion,
    acknowledgedOther,
    assertedBoundary,
    offeredConcession,
    combative,
    vague,
    moveSignature,
  };
}
