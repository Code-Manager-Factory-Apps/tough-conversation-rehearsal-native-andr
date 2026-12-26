import type { Scenario } from "../contracts.ts";
import { normalizeText } from "./intent.ts";
import type { RoleDialogueBank, RoleKind } from "./types.ts";

export function classifyRole(scenario: Readonly<Scenario>): RoleKind {
  const haystack = normalizeText(
    `${scenario.role} ${scenario.topic} ${scenario.goal}`,
  );
  if (
    /\b(manager|boss|supervisor|director|lead|vp|hr|employer)\b/.test(haystack) ||
    /\b(raise|salary|promotion|leave|holiday|pto|compensation)\b/.test(haystack)
  ) {
    return "manager";
  }
  if (
    /\b(landlord|property manager|letting agent|tenant|lease|rent)\b/.test(
      haystack,
    )
  ) {
    return "landlord";
  }
  if (
    /\b(friend|roommate|flatmate|mate|bestie|buddy|partner)\b/.test(haystack) ||
    /\b(apolog|forgiv|missed|birthday|trust)\b/.test(haystack)
  ) {
    return "friend";
  }
  if (
    /\b(colleague|coworker|teammate|peer|designer|engineer|pm)\b/.test(
      haystack,
    ) ||
    /\b(feedback|handoff|sprint|workload|credit|meeting)\b/.test(haystack)
  ) {
    return "colleague";
  }
  return "custom";
}

const MANAGER_BANK: RoleDialogueBank = {
  kind: "manager",
  openingLines: [
    "Thanks for setting aside time to talk about {topic}. Walk me through what you have in mind for {goal}.",
    "I know you wanted to discuss {topic} with me as your {role}. Where would you like to start?",
  ],
  questions: [
    "When you look at {goal}, what specific impact or deliverables are you anchoring that to?",
    "How does {ask} fit with the current team priorities and timeline?",
    "If we can't move on everything at once, which piece of {goal} matters most to you right now?",
    "What would success look like for both of us over the next quarter?",
  ],
  objections: [
    {
      id: "mgr-budget",
      topic: "budget freeze and cycle timing",
      prompt:
        "Even as your {role}, I'm working inside a tight budget cycle right now, and {ask} goes beyond what's currently approved.",
    },
    {
      id: "mgr-precedent",
      topic: "team precedent and consistency",
      prompt:
        "If I sign off on {ask} right away, I have to explain how that stays fair across the rest of the team.",
    },
    {
      id: "mgr-scope",
      topic: "role scope and measurable outcomes",
      prompt:
        "I hear your case on {topic}, but I'm not yet seeing how {goal} maps to expanded scope on our current projects.",
    },
  ],
  deflections: [
    "Compensation and policy decisions aren't only mine to make—let's step back and look at the broader review timeline first.",
    "Before we lock onto {ask}, we still haven't aligned on how the team covers the upcoming workload.",
    "I'd rather not throw out a number in the abstract when finance hasn't finalized next quarter's bands.",
  ],
  boundaryProbes: [
    "I hear that {constraint} is a firm line for you. If that stays off the table, where is there room to adjust?",
    "You've been clear about {constraint}. Help me understand what happens if my budget ceiling doesn't stretch that far.",
  ],
  counterOffers: {
    highCompromise: [
      "Given what you've laid out for {goal}, I can support {ask} if we pair it with clear milestones over the next 90 days.",
      "I can meet you most of the way on {topic}: let's approve the core part of {ask} now and revisit the remainder at the mid-year check-in.",
    ],
    midCompromise: [
      "I can't get all the way to {ask} today, but I can offer a partial step now and a formal review in three months.",
      "What if we split {goal} into two stages—start with a smaller adjustment this month and tie the rest to Q3 targets?",
    ],
    lowCompromise: [
      "The most I can put on the table right now is a written development plan toward {goal}, with a fresh look next cycle.",
      "I can't move on {ask} this quarter, though I can adjust your project mix so you have stronger evidence for the next review.",
    ],
  },
  acknowledgements: [
    "I appreciate you bringing concrete examples rather than just a broad request.",
    "That's a fair point about your recent delivery, and I do want to keep you motivated here.",
  ],
  closings: {
    agreement: [
      "Alright, we have a clear path on {topic}: we'll document {offered} and follow up on the review date.",
    ],
    nextStep: [
      "Let's pause here with a concrete next step: I'll take {offered} to leadership and come back to you by Friday.",
    ],
    impasse: [
      "We're still far apart on {goal} today. Let's take a day to reflect and reconvene once we've both checked what's possible.",
    ],
  },
};

const FRIEND_BANK: RoleDialogueBank = {
  kind: "friend",
  openingLines: [
    "I'm glad you asked to talk about {topic}. Honestly, I've been carrying some frustration about it, so let's be real with each other.",
    "Hey—thanks for reaching out about {topic}. I'm here to listen, even if things still feel a bit raw.",
  ],
  questions: [
    "When that happened, did you realize how it landed on my end?",
    "When you say {goal}, what does that actually look like going forward between us?",
    "Why did it take until now to bring up {topic} directly?",
    "What do you need from me right now, and what are you willing to do differently?",
  ],
  objections: [
    {
      id: "fr-hurt",
      topic: "feeling dismissed or sidelined",
      prompt:
        "I hear that you want {goal}, but I still feel like my side of {topic} got brushed past when it mattered.",
    },
    {
      id: "fr-pattern",
      topic: "worry about a repeated pattern",
      prompt:
        "It's easy to say the right things now about {ask}, yet I'm worried we'll end up in the exact same spot next month.",
    },
    {
      id: "fr-trust",
      topic: "rebuilding trust slowly",
      prompt:
        "Even if I accept your point on {topic}, trust doesn't reset overnight just because we're talking today.",
    },
  ],
  deflections: [
    "I'm not sure I'm ready to jump straight to {goal} while I'm still processing what happened.",
    "Let's not rush to smooth this over—I need a minute before we talk about fixing everything.",
    "Wait, before we move on to {ask}, it feels like you're skipping past how awkward that was for me.",
  ],
  boundaryProbes: [
    "I respect that {constraint} is non-negotiable for you. At the same time, I need my own space respected too.",
    "You mentioned {constraint}, and I get that—just tell me where that leaves us when plans clash.",
  ],
  counterOffers: {
    highCompromise: [
      "I appreciate you owning your part. Let's start fresh with {ask} and check in honestly if either of us feels off.",
      "Okay, I can meet you there on {topic}—let's keep things low-key this week and rebuild from there.",
    ],
    midCompromise: [
      "I'm not ready to act like nothing happened, but I'm open to {ask} if we agree to flag issues early next time.",
      "Let's take a middle step: we can move forward on {topic}, just give me a little time before everything goes back to normal.",
    ],
    lowCompromise: [
      "I hear your apology, though I still need a few days of breathing room before we commit to {goal}.",
      "I can't promise everything is fine right away, but I'm willing to keep talking next week.",
    ],
  },
  acknowledgements: [
    "Thank you for actually saying that out loud—it helps to know you're not brushing it off.",
    "I hear that you didn't mean for it to land that way, and I appreciate you listening.",
  ],
  closings: {
    agreement: [
      "I feel a lot better about where we stand on {topic}. Thanks for having this conversation with me.",
    ],
    nextStep: [
      "Let's leave it here for today: I appreciate the effort, and let's check back in later this week.",
    ],
    impasse: [
      "I don't think we're seeing {topic} the same way yet. Let's take some space and revisit when things feel calmer.",
    ],
  },
};

const LANDLORD_BANK: RoleDialogueBank = {
  kind: "landlord",
  openingLines: [
    "I received your note about {topic}. As your {role}, I want to keep things clear and practical—what are you proposing?",
    "Thanks for speaking with me about {topic}. Let's go through the numbers and terms for {goal}.",
  ],
  questions: [
    "What exact figure or timeline are you proposing for {goal}?",
    "How does {ask} line up with the current lease terms and upkeep costs?",
    "If I consider {ask}, what certainty do I have on lease renewal or payment timing?",
    "Have you looked at comparable units in the building or neighborhood?",
  ],
  objections: [
    {
      id: "ll-costs",
      topic: "rising maintenance and property costs",
      prompt:
        "My own property taxes, insurance, and repair bills have gone up, so {ask} leaves me short on covering the unit's expenses.",
    },
    {
      id: "ll-market",
      topic: "local market rate",
      prompt:
        "As a {role}, I have to look at what similar units rent for nearby, and {goal} sits below the current market rate.",
    },
    {
      id: "ll-lease",
      topic: "written lease terms",
      prompt:
        "The signed agreement already sets expectations around {topic}, so changing it mid-stream creates complications.",
    },
  ],
  deflections: [
    "I'm not the only stakeholder on the building's expenses, so I can't agree to {ask} on the spot.",
    "Before we talk about {goal}, I still need clarity on how long you plan to stay in the unit.",
    "Let's look at the lease schedule first rather than jumping straight to a new number.",
  ],
  boundaryProbes: [
    "You've made clear that {constraint} is a hard limit for you. What does that mean if my baseline costs don't drop?",
    "I note {constraint} on your side. If that can't move, what other lease term can you adjust?",
  ],
  counterOffers: {
    highCompromise: [
      "Since you've been a reliable tenant, I can meet you close to {ask} if you sign a 12-month renewal.",
      "I'm willing to work with you on {topic}: let's lock in {ask} provided payments stay on the first of each month.",
    ],
    midCompromise: [
      "I can't match {ask} in full, but I can split the difference and hold that rate steady for the next six months.",
      "What if we meet halfway on {goal} and include the minor maintenance fix in the same agreement?",
    ],
    lowCompromise: [
      "The furthest I can go is a modest one-time credit or a 30-day grace window, not a permanent change to {goal}.",
      "I can't reduce the rate to {ask}, though I can spread the adjustment over two quarters.",
    ],
  },
  acknowledgements: [
    "I do value having a tenant who communicates early and keeps the place in good shape.",
    "That's a reasonable breakdown of your budget, and I appreciate you sharing the numbers.",
  ],
  closings: {
    agreement: [
      "Alright, we have terms we can both sign: {offered}. I'll send the updated addendum in writing.",
    ],
    nextStep: [
      "Let's take {offered} as our working option—I'll verify the paperwork and follow up within 48 hours.",
    ],
    impasse: [
      "It looks like our limits on {topic} don't line up right now. Let's put our current positions in writing and decide next steps.",
    ],
  },
};

const COLLEAGUE_BANK: RoleDialogueBank = {
  kind: "colleague",
  openingLines: [
    "Sure, let's talk through {topic}. From my seat as your {role}, I want to make sure we're actually aligned on {goal}.",
    "Thanks for pulling me aside about {topic}. What's been on your mind?",
  ],
  questions: [
    "Can you point to a specific example of where {topic} broke down?",
    "When you ask for {goal}, what are you expecting me to change day-to-day?",
    "How do we balance {ask} with the deadlines we're already committed to?",
    "Is there something on my plate you're not seeing that's affecting how this looks?",
  ],
  objections: [
    {
      id: "col-workload",
      topic: "competing deadlines and bandwidth",
      prompt:
        "I'm already stretched across three deliverables, so taking on {ask} without dropping something else isn't realistic.",
    },
    {
      id: "col-intent",
      topic: "different working styles",
      prompt:
        "From my perspective as your {role}, I wasn't trying to create friction around {topic}—we just work differently.",
    },
    {
      id: "col-process",
      topic: "unclear ownership",
      prompt:
        "The team never defined who owns {topic}, so it feels unfair to pin the whole gap on my side.",
    },
  ],
  deflections: [
    "I hear you, though a lot of {topic} came from last-minute scope changes above both of us.",
    "Before we change how I work on {ask}, shouldn't we check whether the rest of the team agrees?",
    "Let's not turn this into a scorecard—let's look at next week's sprint first.",
  ],
  boundaryProbes: [
    "You've stated {constraint} clearly. If that's fixed on your side, how do we keep the handoff from stalling?",
    "I respect {constraint}, as long as we also protect my focus blocks for core delivery.",
  ],
  counterOffers: {
    highCompromise: [
      "That's fair. Let's try {ask} for the next two sprints and do a quick Friday retro to see if it helps.",
      "I can get behind {goal} if we put a shared checklist in place so neither of us is guessing.",
    ],
    midCompromise: [
      "I can't overhaul everything overnight, but I can take {ask} on the main deliverable if you handle the status updates.",
      "What if we meet halfway on {topic}—a 15-minute sync twice a week instead of daily check-ins?",
    ],
    lowCompromise: [
      "I can adjust my handoff notes a bit, but I can't commit to {ask} while my current workload stands.",
      "Let's keep the current workflow for this week and revisit {goal} once this release ships.",
    ],
  },
  acknowledgements: [
    "Thanks for telling me directly instead of letting it fester.",
    "I see how that handoff looked from your side, and I appreciate the clear example.",
  ],
  closings: {
    agreement: [
      "Great—we're aligned on {offered}. Let's test this out this week and keep communication open.",
    ],
    nextStep: [
      "Let's try {offered} as our next step and check in after the next milestone.",
    ],
    impasse: [
      "We clearly see {topic} differently right now. Let's bring the open question to our team sync so we get a clean decision.",
    ],
  },
};

const CUSTOM_BANK: RoleDialogueBank = {
  kind: "custom",
  openingLines: [
    "Thanks for making time to discuss {topic}. Speaking as {counterpart} ({role}), I want to hear what you're hoping for with {goal}.",
    "I know {topic} matters to you. From my perspective as {role}, let's walk through what {goal} would take.",
  ],
  questions: [
    "When you say {goal}, what concrete outcome are you looking for from me as {role}?",
    "How do you see {ask} working in practice without creating new issues around {topic}?",
    "What part of {goal} is highest priority if we can't solve everything in one go?",
    "What are you willing to adjust on your side to make {topic} workable?",
  ],
  objections: [
    {
      id: "cust-capacity",
      topic: "practical limits of the role",
      prompt:
        "In my position as {role}, {ask} runs up against real limits on time, resources, and what I can authorize.",
    },
    {
      id: "cust-fairness",
      topic: "balance and expectations",
      prompt:
        "I understand why you want {goal}, yet {ask} feels one-sided unless we balance what both sides are putting in.",
    },
    {
      id: "cust-risk",
      topic: "risk of unintended consequences",
      prompt:
        "If I agree to {ask} on {topic} too quickly, it sets a precedent that could backfire for both of us later.",
    },
  ],
  deflections: [
    "Before I respond to {ask}, I need to understand why {topic} has to be resolved on that exact timeline.",
    "Let's step back from {goal} for a moment—there are still open questions on how this affects my responsibilities as {role}.",
    "I'm not ready to commit to {ask} without seeing how the details hold up.",
  ],
  boundaryProbes: [
    "I hear that {constraint} is non-negotiable for you. If that stays fixed, where else can we find flexibility?",
    "You've been clear about {constraint}. What happens if my constraints as {role} collide with that?",
  ],
  counterOffers: {
    highCompromise: [
      "You've made a solid case on {topic}. As {role}, I can agree to {ask} if we confirm the details in writing.",
      "I'm willing to meet you closely on {goal}: let's move forward with {ask} and review how it's working next month.",
    ],
    midCompromise: [
      "I can't grant {ask} in full right now, but I can meet you halfway on {topic} with a trial arrangement.",
      "What if we adjust {goal} into a smaller first step now and revisit the rest once we see results?",
    ],
    lowCompromise: [
      "As {role}, the most I can offer today is a limited step on {topic}, not {ask}.",
      "I can't move far on {goal} right now, though I'm open to revisiting it after a short cooling-off period.",
    ],
  },
  acknowledgements: [
    "I appreciate you explaining your reasoning clearly instead of talking past each other.",
    "That's a fair point—I can see why {topic} carries real weight for you.",
  ],
  closings: {
    agreement: [
      "Alright, we have a workable agreement on {topic}: {offered}. Thanks for working through this constructively.",
    ],
    nextStep: [
      "Let's take {offered} as our next step on {topic} and follow up once we've both checked the details.",
    ],
    impasse: [
      "We've hit a real limit on {goal} today. Let's pause here rather than force an agreement neither of us can keep.",
    ],
  },
};

const BANKS: Record<RoleKind, RoleDialogueBank> = {
  manager: MANAGER_BANK,
  friend: FRIEND_BANK,
  landlord: LANDLORD_BANK,
  colleague: COLLEAGUE_BANK,
  custom: CUSTOM_BANK,
};

export function getRoleBank(kind: RoleKind): RoleDialogueBank {
  return BANKS[kind];
}

export interface InterpolationSlots {
  counterpart: string;
  role: string;
  topic: string;
  goal: string;
  constraint: string;
  ask: string;
  offered: string;
}

export function interpolateLine(
  template: string,
  slots: InterpolationSlots,
): string {
  return template
    .replace(/\{counterpart\}/g, slots.counterpart)
    .replace(/\{role\}/g, slots.role)
    .replace(/\{topic\}/g, slots.topic)
    .replace(/\{goal\}/g, slots.goal)
    .replace(/\{constraint\}/g, slots.constraint)
    .replace(/\{ask\}/g, slots.ask)
    .replace(/\{offered\}/g, slots.offered);
}
