import type { Scenario } from "../contracts";
import type { CounterpartTemplate, SwappedRoleInput } from "./types";

function makeSwappedId(): string {
  return `scenario-swap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Builds an editable counterpart-perspective template from a shared scenario.
 * Does not pre-confirm the recipient's goal or limits: the recipient must confirm them.
 */
export function buildCounterpartTemplate(source: Scenario, senderLabel?: string): CounterpartTemplate {
  const cleanTopic = source.topic.trim() || "this conversation";
  const cleanSender = senderLabel?.trim() || "Your friend";
  const yourAssumedRole = [source.counterpart.trim(), source.role.trim()].filter(Boolean).join(" · ") || "The other person";

  return {
    topic: `Responding as ${yourAssumedRole}: ${cleanTopic}`,
    counterpart: cleanSender,
    role: `Person raising "${cleanTopic}"`,
    originalTopic: cleanTopic,
    yourAssumedRole,
    suggestedGoal: "",
    suggestedConstraints: [],
  };
}

/**
 * Creates a new Scenario for practising from the counterpart's perspective.
 * Throws if the recipient has not provided their own goal or at least one limit/boundary.
 */
export function createSwappedScenario(
  source: Scenario,
  input: SwappedRoleInput,
  senderLabel?: string,
): Scenario {
  const myGoal = input.myGoal.trim();
  const myConstraints = input.myConstraints.map((line) => line.trim()).filter(Boolean);

  if (!myGoal) {
    throw new Error("Please enter your own goal before starting.");
  }
  if (myConstraints.length === 0) {
    throw new Error("Please add at least one boundary or limit before starting.");
  }

  const template = buildCounterpartTemplate(source, senderLabel);
  const now = new Date().toISOString();

  return {
    id: makeSwappedId(),
    revision: 1,
    topic: template.topic,
    counterpart: input.counterpartLabel?.trim() || template.counterpart,
    role: template.role,
    goal: myGoal,
    constraints: myConstraints,
    persona: {
      preset: source.persona.preset,
      tone: source.persona.tone,
      stubbornness: source.persona.stubbornness,
      compromise: source.persona.compromise,
      chattiness: source.persona.chattiness,
    },
    createdAt: now,
    updatedAt: now,
  };
}
