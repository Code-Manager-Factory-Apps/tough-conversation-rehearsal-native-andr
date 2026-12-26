import type {
  AppServices, EngineState, Exchange, Run, Scenario, SimulationEngine, TurnTip, ViewCleanup, ViewContext,
} from "../contracts";
import "./practice.css";

const JOURNAL_KEY = "talk-it-through.practice-journal.v1";
const ACTIVE_KEY = "talk-it-through.active-run.v1";
const STORAGE_PREFIX = "practice-run:";
const makeId = (): string => globalThis.crypto?.randomUUID?.() ?? `run-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const now = (): string => new Date().toISOString();

function starterScenario(): Scenario {
  const timestamp = now();
  return {
    id: "quick-practice", revision: 1, topic: "Ask for a change that matters to you", counterpart: "the other person",
    role: "someone preparing for a difficult conversation", goal: "make a clear request and understand their concerns",
    constraints: [], persona: { preset: "neutral", tone: 50, stubbornness: 45, compromise: 50, chattiness: 45 },
    createdAt: timestamp, updatedAt: timestamp,
  };
}

function fallbackEngine(): SimulationEngine {
  return {
    start: () => ({ version: "practice-fallback-1", turn: 0, trust: 50, pressure: 0, unresolvedQuestions: [], offeredTerms: [], repeatedMoves: [], priorLines: [] }),
    advance(state, text) {
      const turn = state.turn + 1;
      const line = text.trim();
      const shortAsk = line.length > 150 ? `${line.slice(0, 147)}…` : line;
      const response = turn < 3
        ? `I hear that you want to ${shortAsk.toLowerCase()}. What would make this workable for you?`
        : turn < 6
          ? `I understand your goal. I still have a concern about how that would work in practice. Could we look at one small next step?`
          : `I can see the request matters to you. Let’s agree on what happens next and when we’ll check in.`;
      return { response, state: { ...state, turn, priorLines: [...state.priorLines, line].slice(-8) } };
    },
  };
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function readJournal(): Run[] {
  try {
    const raw = localStorage.getItem(JOURNAL_KEY);
    const data: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(data) ? data.filter((item): item is Run => isRun(item)) : [];
  } catch { return []; }
}

function isRun(value: unknown): value is Run {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<Run>;
  return typeof candidate.id === "string" && !!candidate.scenario && Array.isArray(candidate.exchanges)
    && (candidate.status === "active" || candidate.status === "draft" || candidate.status === "completed" || candidate.status === "abandoned");
}

function persistJournal(run: Run): void {
  try {
    const current = readJournal().filter((saved) => saved.id !== run.id);
    localStorage.setItem(JOURNAL_KEY, JSON.stringify([...current, run]));
    localStorage.setItem(ACTIVE_KEY, run.status === "active" ? run.id : "");
  } catch { /* The storage adapter remains the durable path when browser storage is unavailable. */ }
}

function storedRun(record: { data?: unknown } | null): Run | null {
  if (!record?.data || typeof record.data !== "object") return null;
  const data = record.data as { run?: unknown; kind?: unknown };
  return isRun(data.run) ? data.run : isRun(record.data) ? record.data : null;
}

function tipFor(services: AppServices, previous: string, text: string): TurnTip | undefined {
  try { return services.coaching?.assess(previous, text); } catch { return undefined; }
}

export function mountPractice(context: ViewContext): ViewCleanup {
  const { root, services, navigation } = context;
  const engine = services.simulation ?? fallbackEngine();
  let run: Run | null = null;
  let paused = false;
  let showTips = true;
  let submitting = false;
  let saving: Promise<void> = Promise.resolve();
  let disposed = false;

  const page = element("section", "practice-page");
  page.setAttribute("aria-labelledby", "practice-title");
  const header = element("header", "practice-header");
  const headerText = element("div");
  const title = element("h1"); title.id = "practice-title"; title.textContent = "Practice conversation";
  const topic = element("p", "practice-topic");
  headerText.append(title, topic);
  const controls = element("div", "practice-controls");
  const tipsLabel = element("label", "tips-toggle");
  const tipsToggle = element("input"); tipsToggle.type = "checkbox"; tipsToggle.checked = true;
  tipsLabel.append(tipsToggle, document.createTextNode(" In-the-moment tips"));
  const pauseButton = element("button", "practice-control"); pauseButton.type = "button";
  const closeButton = element("button", "practice-control practice-close"); closeButton.type = "button"; closeButton.textContent = "Close conversation";
  controls.append(tipsLabel, pauseButton, closeButton);
  header.append(headerText, controls);

  const conversation = element("div", "conversation-layout");
  const transcript = element("ol", "transcript"); transcript.setAttribute("aria-label", "Conversation transcript");
  const footer = element("div", "composer-area");
  const status = element("p", "practice-status"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  const form = element("form", "composer");
  const input = element("textarea", "composer-input"); input.name = "reply"; input.rows = 2;
  input.maxLength = 4000; input.placeholder = "Write what you would say…"; input.setAttribute("aria-label", "Your reply");
  const actions = element("div", "composer-actions");
  const dictationHint = element("span", "dictation-hint"); dictationHint.textContent = "Use your device keyboard’s dictation button if available.";
  const send = element("button", "button button-primary send-button"); send.type = "submit"; send.textContent = "Send reply";
  actions.append(dictationHint, send); form.append(input, actions); footer.append(status, form);
  conversation.append(transcript, footer); page.append(header, conversation); root.replaceChildren(page);

  const appendExchange = (exchange: Exchange): void => {
    const user = element("li", "message-row message-user");
    const userLabel = element("span", "message-speaker"); userLabel.textContent = "You";
    const userText = element("p", "message-bubble"); userText.textContent = exchange.userMessage; user.append(userLabel, userText);
    const other = element("li", "message-row message-other");
    const otherLabel = element("span", "message-speaker"); otherLabel.textContent = run?.scenario.counterpart || "Other person";
    const otherText = element("p", "message-bubble"); otherText.textContent = exchange.response; other.append(otherLabel, otherText);
    if (showTips && exchange.tip?.summary) {
      const tip = element("p", "turn-tip");
      const summary = exchange.tip.summary.trim();
      tip.textContent = summary.length > 115 ? `${summary.slice(0, 112).trimEnd()}…` : summary;
      tip.setAttribute("aria-label", `Tip: ${tip.textContent}`); other.append(tip);
    }
    transcript.append(user, other);
  };

  const redraw = (): void => {
    if (!run) return;
    topic.textContent = run.scenario.topic;
    transcript.replaceChildren();
    for (const exchange of run.exchanges) appendExchange(exchange);
    pauseButton.textContent = paused ? "Resume" : "Pause";
    input.disabled = paused || run.status !== "active";
    send.disabled = paused || run.status !== "active" || submitting;
    closeButton.disabled = run.status !== "active";
    transcript.scrollTop = transcript.scrollHeight;
  };

  const queueSave = (snapshot: Run): void => {
    persistJournal(snapshot);
    if (!services.storage) return;
    saving = saving.then(async () => {
      try { await services.storage?.upsert(`${STORAGE_PREFIX}${snapshot.id}`, { kind: "practice-run", run: snapshot }); }
      catch { persistJournal(snapshot); }
    }).catch(() => { persistJournal(snapshot); });
  };

  const makeRun = (scenario = starterScenario()): Run => {
    const timestamp = now();
    return { id: makeId(), scenario: structuredClone(scenario), seed: Date.now() >>> 0, engineVersion: "simulation-injected", status: "active", createdAt: timestamp, updatedAt: timestamp, exchanges: [] };
  };

  const begin = (candidate: Run): void => {
    run = candidate;
    if (!run.exchanges.length) engine.start(run.scenario, run.seed);
    if (run.status !== "active") run.status = "active";
    redraw();
    queueSave(run);
    status.textContent = run.exchanges.length ? "Your conversation is ready to continue." : "Start whenever you’re ready. Your first reply sets the direction.";
  };

  const finish = async (): Promise<void> => {
    if (!run || run.status !== "active" || run.exchanges.length < 1) return;
    run = { ...run, status: "completed", updatedAt: now() };
    try { if (services.coaching) run.finalReview = services.coaching.summarize(run); } catch { /* Review screen can summarize again. */ }
    persistJournal(run); queueSave(run); redraw();
    if (!disposed) navigation.go("review");
  };

  tipsToggle.addEventListener("change", () => { showTips = tipsToggle.checked; redraw(); });
  pauseButton.addEventListener("click", () => {
    if (!run || run.status !== "active") return;
    paused = !paused; status.textContent = paused ? "Paused. Your draft is saved as you go." : "Resumed. Take your time."; redraw();
  });
  closeButton.addEventListener("click", () => { void finish(); });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (event instanceof SubmitEvent && event.submitter !== null && event.submitter !== send) return;
    if (submitting || paused || !run || run.status !== "active") return;
    const text = input.value;
    if (!text.trim()) { status.textContent = "Write a reply before sending."; input.focus(); return; }
    submitting = true; redraw();
    try {
      const state: EngineState = run.exchanges.at(-1)?.engineState ?? engine.start(run.scenario, run.seed);
      const result = engine.advance(state, text);
      const previous = run.exchanges.at(-1)?.response ?? run.scenario.goal;
      const tip = showTips ? tipFor(services, previous, text) : undefined;
      const exchange: Exchange = {
        id: makeId(), index: run.exchanges.length, userMessage: text, normalizedUserMessage: text.trim().replace(/\s+/g, " ").toLowerCase(),
        response: result.response, engineState: result.state, ...(tip ? { tip } : {}), createdAt: now(),
      };
      run = { ...run, exchanges: [...run.exchanges, exchange], updatedAt: now() };
      input.value = ""; queueSave(run); redraw(); status.textContent = "Reply saved. Keep going, or close when you reach a natural stopping point.";
    } catch {
      status.textContent = "That reply could not be processed. It’s still in the composer; try sending again.";
    } finally { submitting = false; redraw(); }
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault(); form.requestSubmit(send);
    }
  });

  const load = async (): Promise<void> => {
    let runs = readJournal();
    try {
      if (services.storage) {
        const records = await services.storage.list();
        const fromStorage = records.map(storedRun).filter((item): item is Run => !!item);
        const merged = new Map<string, Run>();
        [...fromStorage, ...runs].forEach((item) => merged.set(item.id, item));
        runs = [...merged.values()];
      }
    } catch { /* Continue from the local recovery journal. */ }
    if (disposed || run) return;
    let activeId = "";
    try { activeId = localStorage.getItem(ACTIVE_KEY) ?? ""; } catch { /* ignore */ }
    const resumable = runs.filter((item) => item.status === "active" || item.status === "draft");
    const candidate = resumable.find((item) => item.id === activeId) ?? resumable.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    begin(candidate ?? makeRun());
  };
  void load();

  return () => { disposed = true; };
}

export { mountPractice as mount };
