/** Original calibration examples for the deterministic wording signals. */
export const coachingFixtures = [
  {
    name: "acknowledgement with a clear request",
    previousPrompt: "What would help you feel comfortable approving this schedule?",
    text: "I understand the coverage concern. Could we try a four-day schedule for the next month because it would keep every shift covered?",
    expected: { acknowledges: true, perspective: false, specificAsk: true, reason: true, hedge: false, hostile: false, evades: false },
  },
  {
    name: "ambiguous preference",
    previousPrompt: "What change are you asking for?",
    text: "I just want things to be a bit better, if that makes sense.",
    expected: { acknowledges: false, specificAsk: false, reason: false, hedge: true, hostile: false, evades: false },
  },
  {
    name: "hedged request",
    previousPrompt: "What would you like me to consider?",
    text: "Maybe I could perhaps get a little more time, if that's okay.",
    expected: { specificAsk: false, hedge: true, hostile: false, evades: false },
  },
  {
    name: "hostile reply",
    previousPrompt: "Can we talk about what happened yesterday?",
    text: "You always make this ridiculous. I don't care what you think.",
    expected: { hostile: true, acknowledges: false, evades: false },
  },
  {
    name: "evasion of a direct question",
    previousPrompt: "Can you commit to sending the revised plan by Friday?",
    text: "Anyway, let's not talk about that right now. Maybe later.",
    expected: { evades: true, directAnswer: false, specificAsk: false },
  },
] as const;
