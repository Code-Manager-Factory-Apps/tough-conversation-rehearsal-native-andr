import type { PersonaPreset, PersonaSettings } from "../contracts.ts";
import { clamp, pickDeterministic } from "./rng.ts";
import type { EffectivePersona, MoveType } from "./types.ts";

const PRESET_OFFSETS: Record<
  PersonaPreset,
  { tone: number; stubbornness: number; compromise: number }
> = {
  friendly: { tone: 12, stubbornness: -12, compromise: 12 },
  neutral: { tone: 0, stubbornness: 0, compromise: 0 },
  skeptical: { tone: -6, stubbornness: 12, compromise: -8 },
  stubborn: { tone: -8, stubbornness: 20, compromise: -15 },
  aggressive: { tone: -18, stubbornness: 16, compromise: -14 },
};

export function resolveEffectivePersona(
  settings: Readonly<PersonaSettings>,
): EffectivePersona {
  const offset = PRESET_OFFSETS[settings.preset];
  return {
    preset: settings.preset,
    tone: clamp(settings.tone + offset.tone, 0, 100),
    stubbornness: clamp(settings.stubbornness + offset.stubbornness, 0, 100),
    compromise: clamp(settings.compromise + offset.compromise, 0, 100),
    chattiness: clamp(settings.chattiness, 0, 100),
  };
}

const WARM_PREFIXES = [
  "I appreciate you sharing that openly.",
  "Thank you for walking me through your side.",
  "I want us to find a way that works well for both of us.",
];

const MEASURED_PREFIXES = [
  "Let's look at this plainly.",
  "From where I sit,",
  "To be straightforward with you,",
];

const BLUNT_PREFIXES = [
  "Let's not dance around it:",
  "Here is the reality on my side:",
  "I'm going to be blunt:",
];

const ELABORATION_ADDONS: Record<MoveType, readonly string[]> = {
  question: [
    "Having specifics here helps me understand what actually changes day to day rather than keeping this abstract.",
    "Once I see the concrete details behind that, it's much easier to weigh what's realistic.",
  ],
  objection: [
    "I'm not bringing this up to stonewall you—it's a real constraint I have to account for before anything moves.",
    "If we gloss over that tension now, it will only come back harder once we try to put it into practice.",
  ],
  deflection: [
    "There are moving pieces outside this conversation that still affect what I can commit to right now.",
    "Jumping straight to a final answer before we clear up the context wouldn't be honest on my part.",
  ],
  counter_offer: [
    "That structure gives both of us something concrete to point to while keeping the risk manageable.",
    "I'd rather put a realistic option on the table than overpromise and have to walk it back later.",
  ],
  boundary_probe: [
    "Knowing where your hard lines are helps, as long as we are just as clear about what I can and cannot stretch on.",
    "When both sides state their limits clearly, we can at least see whether a middle path actually exists.",
  ],
  acknowledgement: [
    "It genuinely helps when we can talk about the substance without talking past each other.",
    "That kind of clarity makes it easier to keep working through the harder parts.",
  ],
  close_agreement: [
    "I'm glad we stayed with it long enough to land somewhere both of us can stand behind.",
  ],
  close_next_step: [
    "Having a clear follow-up keeps this from drifting into another vague conversation later.",
  ],
  close_impasse: [
    "Stepping back now is better than forcing a promise neither of us believes will hold.",
  ],
};

export function styleResponse(
  coreLine: string,
  moveType: MoveType,
  persona: EffectivePersona,
  seed: number,
  turn: number,
  priorLines: readonly string[],
): string {
  const avoid = new Set(priorLines);
  const parts: string[] = [];

  // Tone prefix: skipped when very terse (chattiness < 25) so low chattiness stays crisp,
  // unless tone is strongly polarized (< 30 or > 75) where diction still signals tone.
  if (persona.chattiness >= 25 || persona.tone < 30 || persona.tone > 75) {
    if (persona.tone >= 65) {
      const prefix = pickDeterministic(WARM_PREFIXES, seed, turn * 17 + 1, avoid);
      parts.push(prefix);
    } else if (persona.tone < 35) {
      const prefix = pickDeterministic(BLUNT_PREFIXES, seed, turn * 17 + 2, avoid);
      parts.push(prefix);
    } else if (persona.chattiness >= 45) {
      const prefix = pickDeterministic(
        MEASURED_PREFIXES,
        seed,
        turn * 17 + 3,
        avoid,
      );
      parts.push(prefix);
    }
  }

  // Core authored line
  let body = coreLine.trim();
  if (persona.chattiness < 25 && body.length > 135) {
    const firstSentence = body.split(/(?<=[.!?])\s+/)[0];
    if (firstSentence && firstSentence.length >= 35) {
      body = firstSentence;
    }
  }
  parts.push(body);

  // High chattiness adds context/elaboration
  if (persona.chattiness >= 68) {
    const addons = ELABORATION_ADDONS[moveType];
    const addon = pickDeterministic(addons, seed, turn * 31 + 7, avoid);
    parts.push(addon);
  }

  return parts.join(" ").replace(/\s+/g, " ").trim();
}
