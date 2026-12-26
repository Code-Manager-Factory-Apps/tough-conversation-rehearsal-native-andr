export {
  createSimulationEngine,
  ENGINE_VERSION,
  openingLine,
  simulationEngine,
} from "./engine.ts";
export { analyzeUserTurn, normalizeText } from "./intent.ts";
export { classifyRole } from "./roles.ts";
export type {
  ConversationPhase,
  EffectivePersona,
  MoveType,
  ObjectionRecord,
  ParsedUserTurn,
  RoleKind,
  SimOpaqueState,
  UserIntent,
} from "./types.ts";
