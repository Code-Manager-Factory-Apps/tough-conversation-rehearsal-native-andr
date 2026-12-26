export type Id = string;
export type PersonaPreset = "friendly" | "neutral" | "skeptical" | "stubborn" | "aggressive";
export type RunStatus = "draft" | "active" | "completed" | "abandoned";
export type ReviewOutcome = "reached" | "stalled" | "escalated" | "unfinished";

export interface PersonaSettings {
  preset: PersonaPreset;
  tone: number;
  stubbornness: number;
  compromise: number;
  chattiness: number;
}

export interface Scenario {
  id: Id;
  revision: number;
  topic: string;
  counterpart: string;
  role: string;
  goal: string;
  constraints: string[];
  persona: PersonaSettings;
  createdAt: string;
  updatedAt: string;
}

export interface EngineState {
  version: string;
  turn: number;
  trust: number;
  pressure: number;
  unresolvedQuestions: string[];
  offeredTerms: string[];
  repeatedMoves: string[];
  priorLines: string[];
  opaque?: Readonly<Record<string, unknown>>;
}

export interface TurnTip {
  summary: string;
  signals: Readonly<Record<string, number | boolean>>;
}

export interface Exchange {
  id: Id;
  index: number;
  userMessage: string;
  normalizedUserMessage: string;
  response: string;
  engineState: EngineState;
  tip?: TurnTip;
  createdAt: string;
}

export interface PracticeScore {
  value: number;
  explanation: string;
}

export interface ReviewMoment {
  exchangeId: Id;
  label: string;
  alternative: string;
}

export interface RunReview {
  outcome: ReviewOutcome;
  summary: string;
  clarity: PracticeScore;
  empathy: PracticeScore;
  firmness: PracticeScore;
  strengths: ReviewMoment[];
  opportunities: ReviewMoment[];
}

export interface Run {
  id: Id;
  scenario: Readonly<Scenario>;
  seed: number;
  engineVersion: string;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  exchanges: Exchange[];
  parentRunId?: Id;
  forkIndex?: number;
  finalReview?: RunReview;
}

export interface StoredRecord<T = Record<string, unknown>> {
  id: string;
  updatedAt: string;
  data: T;
}

export interface PortableBundle<T = Record<string, unknown>> {
  schemaVersion: number;
  appId: string;
  exportedAt: string;
  records: StoredRecord<T>[];
}

export type ChangeListener<T> = (records: StoredRecord<T>[]) => void;

export interface StorageAdapter<T = Record<string, unknown>> {
  readonly tier: 1 | 2 | 3 | 4;
  list(): Promise<StoredRecord<T>[]>;
  get(id: string): Promise<StoredRecord<T> | null>;
  upsert(id: string, data: T): Promise<StoredRecord<T>>;
  remove(id: string): Promise<boolean>;
  subscribe(listener: ChangeListener<T>): () => void;
  exportBundle(): Promise<PortableBundle<T>>;
  importBundle(bundle: PortableBundle<T>, mode?: "merge" | "replace"): Promise<number>;
}

export interface SimulationEngine {
  start(scenario: Readonly<Scenario>, seed: number): EngineState;
  advance(state: EngineState, text: string): {
    response: string;
    state: EngineState;
  };
}

export interface CoachingService {
  assess(previousPrompt: string, text: string): TurnTip | undefined;
  summarize(run: Run): RunReview;
}

export type RouteId = "setup" | "practice" | "review" | "library" | "sharing";

export interface Navigation {
  current(): RouteId;
  go(route: RouteId, options?: { replace?: boolean }): void;
  back(): void;
  subscribe(listener: (route: RouteId) => void): () => void;
}

export interface AppServices {
  storage?: StorageAdapter;
  simulation?: SimulationEngine;
  coaching?: CoachingService;
}

export type ViewCleanup = () => void;

export interface ViewContext {
  root: HTMLElement;
  services: AppServices;
  navigation: Navigation;
  route: RouteId;
}

export type ViewMount = (context: ViewContext) => ViewCleanup;

export type ViewRegistry = Partial<Record<RouteId, ViewMount>>;
