import type { PersonaPreset, Scenario } from "../contracts.ts";

export type RoleKind =
  | "manager"
  | "friend"
  | "landlord"
  | "colleague"
  | "custom";

export type ConversationPhase =
  | "exploring"
  | "testing_objections"
  | "negotiating"
  | "closing"
  | "closed";

export type MoveType =
  | "question"
  | "objection"
  | "deflection"
  | "counter_offer"
  | "boundary_probe"
  | "acknowledgement"
  | "close_agreement"
  | "close_next_step"
  | "close_impasse";

export type UserIntent =
  | "concrete_ask"
  | "justification"
  | "empathy_ack"
  | "answer_question"
  | "boundary_firm"
  | "concession_offer"
  | "pushback_combat"
  | "wrap_up"
  | "vague_or_dodge";

export interface ParsedUserTurn {
  raw: string;
  normalized: string;
  primaryIntent: UserIntent;
  intents: UserIntent[];
  concreteAsk: string | null;
  mentionedTerms: string[];
  addressedQuestion: boolean;
  acknowledgedOther: boolean;
  assertedBoundary: boolean;
  offeredConcession: boolean;
  combative: boolean;
  vague: boolean;
  moveSignature: string;
}

export interface ObjectionRecord {
  id: string;
  topic: string;
  prompt: string;
  addressed: boolean;
  raisedOnTurn: number;
}

export interface RoleDialogueBank {
  kind: RoleKind;
  openingLines: readonly string[];
  questions: readonly string[];
  objections: readonly { id: string; topic: string; prompt: string }[];
  deflections: readonly string[];
  boundaryProbes: readonly string[];
  counterOffers: {
    highCompromise: readonly string[];
    midCompromise: readonly string[];
    lowCompromise: readonly string[];
  };
  acknowledgements: readonly string[];
  closings: {
    agreement: readonly string[];
    nextStep: readonly string[];
    impasse: readonly string[];
  };
}

export interface EffectivePersona {
  preset: PersonaPreset;
  tone: number;
  stubbornness: number;
  compromise: number;
  chattiness: number;
}

export interface SimOpaqueState {
  scenario: Readonly<Scenario>;
  seed: number;
  roleKind: RoleKind;
  phase: ConversationPhase;
  objections: ObjectionRecord[];
  concessionsMade: number;
  deflectionsUsed: number;
  lastConcreteAsk: string | null;
  lastMoveType: MoveType | null;
  lastQuestionAsked: string | null;
  closeOutcome: "agreement" | "next_step" | "impasse" | null;
  turnsInClose: number;
}
