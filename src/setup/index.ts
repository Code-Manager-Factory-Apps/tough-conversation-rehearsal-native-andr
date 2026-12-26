import type { AppServices, Navigation, PersonaPreset, Scenario, ViewCleanup, ViewMount } from "../contracts";
import "./setup.css";

const STORAGE_KEY = "talk-it-through.scenarios.v1";
const ACTIVE_KEY = "talk-it-through.active-scenario.v1";

type ScenarioDraft = Omit<Scenario, "id" | "revision" | "createdAt" | "updatedAt">;

const presetValues: Record<PersonaPreset, { tone: number; stubbornness: number; compromise: number; chattiness: number }> = {
  friendly: { tone: 22, stubbornness: 18, compromise: 82, chattiness: 62 },
  neutral: { tone: 50, stubbornness: 45, compromise: 50, chattiness: 45 },
  skeptical: { tone: 68, stubbornness: 70, compromise: 32, chattiness: 48 },
  stubborn: { tone: 58, stubbornness: 88, compromise: 18, chattiness: 34 },
  aggressive: { tone: 92, stubbornness: 84, compromise: 12, chattiness: 70 },
};

export const scenarioTemplates: ReadonlyArray<{ title: string; detail: string; scenario: ScenarioDraft }> = [
  { title: "Ask for a raise", detail: "Talk with your manager about pay and growth.", scenario: { topic: "Ask for a raise after taking on more responsibility", counterpart: "Morgan", role: "My manager", goal: "Agree on a fair salary increase and a date to review it", constraints: ["Keep the conversation respectful", "I need a clear next step even if the answer is not today"], persona: { preset: "skeptical", ...presetValues.skeptical } } },
  { title: "Apologise to a friend", detail: "Take responsibility and make room for their feelings.", scenario: { topic: "Apologise for cancelling plans at the last minute", counterpart: "Jamie", role: "My friend", goal: "Own the impact and find a way to rebuild trust", constraints: ["Do not pressure them to forgive me", "Listen before explaining my reasons"], persona: { preset: "neutral", ...presetValues.neutral } } },
  { title: "Discuss the rent", detail: "Ask your landlord about a manageable rent change.", scenario: { topic: "Negotiate a smaller rent increase at renewal", counterpart: "Riley", role: "My landlord", goal: "Keep the rent within my monthly budget", constraints: ["I can offer a longer renewal", "I cannot commit above my stated budget"], persona: { preset: "stubborn", ...presetValues.stubborn } } },
  { title: "Give colleague feedback", detail: "Raise a specific issue while keeping the working relationship steady.", scenario: { topic: "Give feedback about handoffs arriving late", counterpart: "Taylor", role: "My colleague", goal: "Agree on a reliable handoff time", constraints: ["Use a specific example", "Focus on the work and its impact"], persona: { preset: "neutral", ...presetValues.neutral } } },
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}
function readLocal(): Scenario[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]"); return Array.isArray(value) ? value as Scenario[] : []; }
  catch { return []; }
}
function writeLocal(items: Scenario[]): void { localStorage.setItem(STORAGE_KEY, JSON.stringify(items)); }
function makeId(): string { return `scenario-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`; }
function valueInput(labelText: string, name: string, value = "", multiline = false): HTMLInputElement | HTMLTextAreaElement {
  const label = el("label", "setup-field");
  const caption = el("span", "setup-label"); caption.textContent = labelText;
  const input = multiline ? el("textarea", "setup-input") : el("input", "setup-input");
  input.name = name; input.value = value; input.required = true;
  if (input instanceof HTMLInputElement) input.type = "text";
  label.append(caption, input);
  return input;
}

export function getActiveScenario(): Scenario | null {
  try { const raw = sessionStorage.getItem(ACTIVE_KEY); return raw ? JSON.parse(raw) as Scenario : null; } catch { return null; }
}

export function mountSetupView({ root, services, navigation }: { root: HTMLElement; services: AppServices; navigation: Navigation }): ViewCleanup {
  const page = el("section", "page-card scenario-studio"); page.setAttribute("aria-labelledby", "page-title");
  const title = el("h1"); title.id = "page-title"; title.textContent = "What do you want to say?";
  const intro = el("p", "page-intro"); intro.textContent = "Shape the conversation, choose how the other person tends to respond, and save a copy to practise.";
  const note = el("p", "simulation-note"); note.textContent = "You’re practising with a built-in simulation. It uses your scenario and persona settings. It isn’t a real person or live AI and can’t predict how someone will react.";
  const templateSection = el("section", "studio-section");
  const templateHeading = el("h2"); templateHeading.textContent = "Start with a scenario";
  const cards = el("div", "starter-grid"); cards.setAttribute("aria-label", "Original scenario templates");
  const form = el("form", "scenario-form");
  const formHeading = el("h2"); formHeading.textContent = "Scenario details";
  const status = el("p", "setup-status"); status.setAttribute("aria-live", "polite");
  let editingId: string | null = null;
  let createdAt: string | null = null;
  const fields = {
    topic: valueInput("What conversation do you want to have?", "topic"),
    counterpart: valueInput("Other person’s name", "counterpart"),
    role: valueInput("Their role in this conversation", "role"),
    goal: valueInput("What would you like to achieve?", "goal", "", true),
    constraints: valueInput("Your boundaries or non-negotiables (one per line)", "constraints", "", true),
  };
  form.append(formHeading, fields.topic, fields.counterpart, fields.role, fields.goal, fields.constraints);

  const personaSection = el("section", "persona-section");
  const personaHeading = el("h2"); personaHeading.textContent = "How might they respond?";
  const presetLabel = el("label", "setup-field"); const presetCaption = el("span", "setup-label"); presetCaption.textContent = "Starting persona";
  const preset = el("select", "setup-input"); preset.name = "preset";
  const presetHint = el("span", "field-hint"); presetHint.textContent = "Choosing a preset resets all four sliders to its starting values.";
  const presetNames: PersonaPreset[] = ["friendly", "neutral", "skeptical", "stubborn", "aggressive"];
  for (const name of presetNames) { const option = el("option"); option.value = name; option.textContent = name[0]!.toUpperCase() + name.slice(1); preset.append(option); }
  presetLabel.append(presetCaption, preset, presetHint);
  const sliderWrap = el("div", "slider-grid");
  const sliders = [
    ["tone", "Tone", "Calm", "Forceful"], ["stubbornness", "Stubbornness", "Flexible", "Firmly fixed"],
    ["compromise", "Willingness to compromise", "Low", "High"], ["chattiness", "Chattiness", "Brief", "Talkative"],
  ] as const;
  const ranges = new Map<string, HTMLInputElement>();
  for (const [key, labelText, low, high] of sliders) {
    const label = el("label", "range-field"); const top = el("span", "range-heading"); top.textContent = labelText;
    const range = el("input"); range.type = "range"; range.min = "0"; range.max = "100"; range.step = "1"; range.name = key; range.setAttribute("aria-label", labelText);
    const ends = el("span", "range-ends"); const left = el("span"); left.textContent = low; const right = el("span"); right.textContent = high;
    const output = el("output"); output.className = "range-value"; output.textContent = "50";
    range.value = "50"; range.addEventListener("input", () => { output.value = range.value; output.textContent = range.value; });
    ends.append(left, right); label.append(top, range, ends, output); sliderWrap.append(label); ranges.set(key, range);
  }
  const applyPreset = (name: PersonaPreset): void => { for (const [key, range] of ranges) { const next = presetValues[name][key as keyof typeof presetValues[PersonaPreset]]; range.value = String(next); range.dispatchEvent(new Event("input")); } };
  preset.addEventListener("change", () => applyPreset(preset.value as PersonaPreset));
  applyPreset("friendly");
  personaSection.append(personaHeading, presetLabel, sliderWrap);

  const actions = el("div", "setup-actions");
  const save = el("button", "button button-secondary"); save.type = "submit"; save.textContent = "Save scenario";
  const start = el("button", "button button-primary"); start.type = "button"; start.textContent = "Save and start practising";
  actions.append(save, start); form.append(personaSection, status, actions);

  const library = el("section", "saved-section"); const libraryHeading = el("h2"); libraryHeading.textContent = "Your saved scenarios"; const savedList = el("div", "saved-list"); library.append(libraryHeading, savedList);
  const readAll = async (): Promise<Scenario[]> => {
    if (!services.storage) return readLocal();
    try { return (await services.storage.list()).map((record) => record.data as unknown as Scenario); } catch { return readLocal(); }
  };
  const saveScenario = async (scenario: Scenario): Promise<void> => {
    const current = await readAll(); const next = [...current.filter((item) => item.id !== scenario.id), scenario];
    if (services.storage) { try { await services.storage.upsert(scenario.id, scenario as unknown as Record<string, unknown>); } catch { /* browser persistence remains available */ } }
    writeLocal(next);
  };
  const renderSaved = async (): Promise<void> => {
    savedList.replaceChildren(); const saved = await readAll();
    if (!saved.length) { const empty = el("p", "empty-list"); empty.textContent = "Saved scenarios will be ready to reopen here."; savedList.append(empty); return; }
    for (const scenario of saved) {
      const row = el("div", "saved-row"); const text = el("div", "saved-copy"); const name = el("strong"); name.textContent = scenario.topic; const meta = el("span"); meta.textContent = `${scenario.counterpart} · ${scenario.role}`; text.append(name, meta);
      const edit = el("button", "small-button"); edit.type = "button"; edit.textContent = "Edit copy"; edit.addEventListener("click", () => loadScenario({ ...scenario, id: makeId(), revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }));
      const reopen = el("button", "small-button"); reopen.type = "button"; reopen.textContent = "Reopen"; reopen.addEventListener("click", () => loadScenario(scenario));
      row.append(text, edit, reopen); savedList.append(row);
    }
  };
  const loadScenario = (scenario: Scenario): void => {
    editingId = scenario.id; createdAt = scenario.createdAt;
    fields.topic.value = scenario.topic; fields.counterpart.value = scenario.counterpart; fields.role.value = scenario.role; fields.goal.value = scenario.goal; fields.constraints.value = scenario.constraints.join("\n");
    preset.value = scenario.persona.preset;
    for (const [key, range] of ranges) { range.value = String(scenario.persona[key as keyof typeof scenario.persona]); range.dispatchEvent(new Event("input")); }
    status.textContent = "Scenario loaded. Changes save as a separate editable copy when selected from the library.";
    form.scrollIntoView({ behavior: "smooth", block: "start" }); fields.topic.focus({ preventScroll: true });
  };
  const readForm = (): Scenario | null => {
    if (!form.reportValidity()) return null;
    const now = new Date().toISOString();
    return { id: editingId ?? makeId(), revision: editingId ? 2 : 1, topic: fields.topic.value.trim(), counterpart: fields.counterpart.value.trim(), role: fields.role.value.trim(), goal: fields.goal.value.trim(), constraints: fields.constraints.value.split("\n").map((line) => line.trim()).filter(Boolean), persona: { preset: preset.value as PersonaPreset, tone: Number(ranges.get("tone")!.value), stubbornness: Number(ranges.get("stubbornness")!.value), compromise: Number(ranges.get("compromise")!.value), chattiness: Number(ranges.get("chattiness")!.value) }, createdAt: createdAt ?? now, updatedAt: now };
  };
  form.addEventListener("submit", (event) => { event.preventDefault(); void (async () => { const scenario = readForm(); if (!scenario) return; await saveScenario(scenario); editingId = scenario.id; createdAt = scenario.createdAt; status.textContent = "Scenario saved. You can reopen it from this list."; await renderSaved(); })(); });
  start.addEventListener("click", () => { void (async () => { const scenario = readForm(); if (!scenario) return; try { await saveScenario(scenario); sessionStorage.setItem(ACTIVE_KEY, JSON.stringify(scenario)); await renderSaved(); navigation.go("practice"); } catch { status.textContent = "Could not save this scenario. Please try again."; } })(); });

  for (const template of scenarioTemplates) {
    const card = el("button", "starter-card"); card.type = "button"; const strong = el("strong"); strong.textContent = template.title; const detail = el("span"); detail.textContent = template.detail; const cue = el("span", "template-cue"); cue.textContent = "Use this template"; card.append(strong, detail, cue);
    card.addEventListener("click", () => loadScenario({ ...template.scenario, constraints: [...template.scenario.constraints], persona: { ...template.scenario.persona }, id: makeId(), revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })); cards.append(card);
  }
  templateSection.append(templateHeading, cards);
  page.append(title, intro, note, templateSection, form, library); root.replaceChildren(page);
  void renderSaved();
  return () => { root.replaceChildren(); };
}

export const setupView: ViewMount = (context) => mountSetupView(context);
