import type { AppServices, Navigation, Run, ViewCleanup, ViewMount } from "../contracts.ts";
import { openingLine } from "../simulation/index.ts";
import {
  completeRun,
  continueRunTurn,
  createEmptyRerun,
  forkRunAtTurn,
} from "./branch.ts";
import { compareRuns } from "./compare.ts";
import "./replay.css";

export {
  cloneExchange,
  cloneRun,
  cloneScenario,
  completeRun,
  continueRunTurn,
  createEmptyRerun,
  forkRunAtTurn,
} from "./branch.ts";
export type { ContinueOptions, ForkOptions, ReplayDependencies } from "./branch.ts";
export { compareRuns } from "./compare.ts";
export type {
  ChangedTurnSummary,
  ComparisonRow,
  OutcomeComparison,
  RunComparison,
  ScoreSnapshot,
} from "./compare.ts";

export const REPLAY_TARGET_KEY = "talk-it-through.replay-target.v1";
export const ACTIVE_RUN_KEY = "talk-it-through.active-run.v1";
export const ACTIVE_SCENARIO_KEY = "talk-it-through.active-scenario.v1";

export type CompareLayout = "side-by-side" | "stacked";

export interface ReplayMountOptions {
  root: HTMLElement;
  services: AppServices;
  navigation: Navigation;
  originalRun: Run;
  branchRun?: Run | null;
  initialLayout?: CompareLayout;
  onSaveRun?: (run: Run) => Promise<{ ok: boolean; error?: string }>;
  onRerunEmpty?: (newRun: Run) => void;
  onClose?: () => void;
}

const SIMULATION_DISCLOSURE =
  "You’re practising with a built-in simulation. It uses your scenario and persona settings. It isn’t a real person or live AI and can’t predict how someone will react.";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function readSessionRun(key: string): Run | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Run) : null;
  } catch {
    return null;
  }
}

function writeSessionJson(key: string, value: unknown): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Session storage may be unavailable in restricted contexts.
  }
}

export function mountReplayWorkspace(options: ReplayMountOptions): ViewCleanup {
  const {
    root,
    services,
    navigation,
    originalRun,
    onSaveRun,
    onRerunEmpty,
    onClose,
  } = options;

  let activeBranch: Run | null = options.branchRun ?? null;
  let layout: CompareLayout = options.initialLayout ?? "side-by-side";
  let editingTurnIndex: number | null = null;
  let statusMessage = "";
  let statusIsError = false;

  const persistRun = async (run: Run): Promise<boolean> => {
    if (onSaveRun) {
      const result = await onSaveRun(run);
      if (!result.ok) {
        statusMessage =
          result.error ??
          "Could not save this branch right now. Your original transcript remains unchanged.";
        statusIsError = true;
        return false;
      }
      return true;
    }

    if (services.storage) {
      try {
        await services.storage.upsert(run.id, run as unknown as Record<string, unknown>);
        return true;
      } catch {
        statusMessage =
          "Could not save this branch right now. Your original transcript remains unchanged.";
        statusIsError = true;
        return false;
      }
    }

    return true;
  };

  const renderExchangeBlock = (
    title: string,
    counterpartName: string,
    userText: string,
    responseText: string,
    tipSummary: string | undefined,
    isBranch: boolean,
  ): HTMLElement => {
    const lane = el("div", isBranch ? "replay-lane is-branch" : "replay-lane");
    const label = el("span", "replay-lane-title");
    label.textContent = title;

    const userSpeaker = el("span", "replay-speaker");
    userSpeaker.textContent = "You";
    const userBody = el("p", "replay-bubble");
    userBody.textContent = userText;

    const otherSpeaker = el("span", "replay-speaker");
    otherSpeaker.textContent = counterpartName;
    const otherBody = el("p", "replay-bubble");
    otherBody.textContent = responseText;

    lane.append(label, userSpeaker, userBody, otherSpeaker, otherBody);

    if (tipSummary) {
      const tip = el("p", "replay-tip");
      tip.textContent = `Tip: ${tipSummary}`;
      lane.append(tip);
    }

    return lane;
  };

  const render = (): void => {
    const container = el("section", "replay-workspace");
    container.setAttribute("aria-label", "What-if replay and comparison");

    const header = el("div", "replay-header");
    const titleGroup = el("div", "replay-title-group");
    const heading = el("h2");
    heading.textContent = `What-if replay: ${originalRun.scenario.topic}`;
    const meta = el("p", "replay-meta");
    meta.textContent = `${originalRun.scenario.counterpart} (${originalRun.scenario.role}) · Goal: ${originalRun.scenario.goal}`;
    titleGroup.append(heading, meta);

    const controls = el("div", "replay-controls");
    if (activeBranch) {
      const toggle = el("div", "replay-toggle");
      toggle.setAttribute("role", "group");
      toggle.setAttribute("aria-label", "Comparison layout");

      const sideBtn = el("button", "replay-toggle-btn");
      sideBtn.type = "button";
      sideBtn.textContent = "Side by side";
      sideBtn.setAttribute("aria-pressed", layout === "side-by-side" ? "true" : "false");
      sideBtn.addEventListener("click", () => {
        layout = "side-by-side";
        render();
      });

      const stackBtn = el("button", "replay-toggle-btn");
      stackBtn.type = "button";
      stackBtn.textContent = "Stacked";
      stackBtn.setAttribute("aria-pressed", layout === "stacked" ? "true" : "false");
      stackBtn.addEventListener("click", () => {
        layout = "stacked";
        render();
      });

      toggle.append(sideBtn, stackBtn);
      controls.append(toggle);
    }

    const rerunBtn = el("button", "replay-btn");
    rerunBtn.type = "button";
    rerunBtn.textContent = "Rerun from start";
    rerunBtn.addEventListener("click", () => {
      const fresh = createEmptyRerun(originalRun);
      writeSessionJson(ACTIVE_SCENARIO_KEY, fresh.scenario);
      writeSessionJson(ACTIVE_RUN_KEY, fresh);
      if (onRerunEmpty) {
        onRerunEmpty(fresh);
      } else {
        navigation.go("practice");
      }
    });
    controls.append(rerunBtn);

    if (onClose) {
      const closeBtn = el("button", "replay-btn");
      closeBtn.type = "button";
      closeBtn.textContent = "Back to library";
      closeBtn.addEventListener("click", onClose);
      controls.append(closeBtn);
    }

    header.append(titleGroup, controls);

    const disclosure = el("p", "simulation-note");
    disclosure.setAttribute("role", "note");
    disclosure.textContent = SIMULATION_DISCLOSURE;

    container.append(header, disclosure);

    if (statusMessage) {
      const banner = el(
        "p",
        statusIsError ? "replay-banner replay-banner-error" : "replay-banner",
      );
      banner.setAttribute("aria-live", "polite");
      banner.textContent = statusMessage;
      container.append(banner);
    }

    const opening = el("div", "replay-banner");
    opening.textContent = `Opening (${originalRun.scenario.counterpart}): ${openingLine(originalRun.scenario, originalRun.seed)}`;
    container.append(opening);

    if (activeBranch) {
      const comparison = compareRuns(originalRun, activeBranch);
      const strip = el("div", "replay-summary-strip");

      const origStat = el("div", "replay-stat-card");
      const origLbl = el("span", "replay-stat-label");
      origLbl.textContent = "Original outcome";
      const origVal = el("span", "replay-stat-value");
      origVal.textContent = `${comparison.outcomeComparison.originalOutcome} (${originalRun.exchanges.length} turns)`;
      origStat.append(origLbl, origVal);

      const branchStat = el("div", "replay-stat-card");
      const branchLbl = el("span", "replay-stat-label");
      branchLbl.textContent = "What-if branch";
      const branchVal = el("span", "replay-stat-value");
      branchVal.textContent = `${comparison.outcomeComparison.branchOutcome} (${activeBranch.exchanges.length} turns)`;
      branchStat.append(branchLbl, branchVal);

      const forkStat = el("div", "replay-stat-card");
      const forkLbl = el("span", "replay-stat-label");
      forkLbl.textContent = "Branch point";
      const forkVal = el("span", "replay-stat-value");
      forkVal.textContent = `Turn ${comparison.forkIndex + 1} · ${comparison.sharedPrefixCount} shared prefix`;
      forkStat.append(forkLbl, forkVal);

      strip.append(origStat, branchStat, forkStat);
      container.append(strip);

      const turnsWrap = el("div", "replay-turns");
      for (const row of comparison.rows) {
        const card = el(
          "article",
          row.isForkPoint ? "replay-turn-card is-fork-point" : "replay-turn-card",
        );

        const cardHead = el("div", "replay-turn-head");
        const badge = el(
          "span",
          row.isForkPoint ? "replay-turn-badge is-branch" : "replay-turn-badge",
        );
        badge.textContent = row.isForkPoint
          ? `Turn ${row.index + 1} · Forked wording`
          : row.isSharedPrefix
            ? `Turn ${row.index + 1} · Preserved prefix`
            : `Turn ${row.index + 1}`;
        cardHead.append(badge);

        if (row.original) {
          const forkHere = el("button", "replay-btn");
          forkHere.type = "button";
          forkHere.textContent = `Fork at turn ${row.index + 1}`;
          forkHere.addEventListener("click", () => {
            editingTurnIndex = row.index;
            render();
          });
          cardHead.append(forkHere);
        }

        card.append(cardHead);

        const grid = el(
          "div",
          layout === "stacked" ? "replay-compare-grid is-stacked" : "replay-compare-grid",
        );

        if (row.original) {
          grid.append(
            renderExchangeBlock(
              "Original",
              originalRun.scenario.counterpart,
              row.original.userMessage,
              row.original.response,
              row.original.tip?.summary,
              false,
            ),
          );
        }

        if (row.branch) {
          grid.append(
            renderExchangeBlock(
              "What-if branch",
              activeBranch.scenario.counterpart,
              row.branch.userMessage,
              row.branch.response,
              row.branch.tip?.summary,
              true,
            ),
          );
        }

        card.append(grid);
        turnsWrap.append(card);
      }

      container.append(turnsWrap);

      const continueForm = el("form", "replay-continue-form");
      const continueLabel = el("label", "replay-speaker");
      continueLabel.textContent = "Continue this what-if branch";
      const continueInput = el("textarea", "replay-textarea");
      continueInput.placeholder = "Write your next reply in this branch...";
      continueInput.setAttribute("aria-label", "Write your next reply in this branch");

      const formActions = el("div", "replay-form-actions");
      const sendBtn = el("button", "replay-btn replay-btn-primary");
      sendBtn.type = "submit";
      sendBtn.textContent = "Send reply";

      const finishBtn = el("button", "replay-btn");
      finishBtn.type = "button";
      finishBtn.textContent = "Finish and summarize branch";
      finishBtn.addEventListener("click", () => {
        if (!activeBranch) return;
        const finished = completeRun(activeBranch, {
          ...(services.coaching ? { coaching: services.coaching } : {}),
        });
        activeBranch = finished;
        void (async () => {
          const saved = await persistRun(finished);
          if (saved) {
            statusMessage = "Branch completed and saved independently.";
            statusIsError = false;
          }
          render();
        })();
      });

      formActions.append(sendBtn, finishBtn);
      continueForm.append(continueLabel, continueInput, formActions);
      continueForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!activeBranch) return;
        const text = continueInput.value.trim();
        if (!text) return;

        const updated = continueRunTurn(activeBranch, {
          userMessage: continueInput.value,
          ...(services.simulation ? { simulation: services.simulation } : {}),
          ...(services.coaching ? { coaching: services.coaching } : {}),
        });
        activeBranch = updated;
        void (async () => {
          const saved = await persistRun(updated);
          if (saved) {
            statusMessage = `Added turn ${updated.exchanges.length} to what-if branch.`;
            statusIsError = false;
          }
          render();
        })();
      });

      container.append(continueForm);
    } else {
      const turnsWrap = el("div", "replay-turns");
      for (const exchange of originalRun.exchanges) {
        const card = el("article", "replay-turn-card");
        const head = el("div", "replay-turn-head");
        const badge = el("span", "replay-turn-badge");
        badge.textContent = `Turn ${exchange.index + 1}`;
        const forkBtn = el("button", "replay-btn");
        forkBtn.type = "button";
        forkBtn.textContent = "Fork from this reply";
        forkBtn.addEventListener("click", () => {
          editingTurnIndex = exchange.index;
          render();
        });
        head.append(badge, forkBtn);
        card.append(
          head,
          renderExchangeBlock(
            "Original transcript",
            originalRun.scenario.counterpart,
            exchange.userMessage,
            exchange.response,
            exchange.tip?.summary,
            false,
          ),
        );

        if (editingTurnIndex === exchange.index) {
          const form = el("form", "replay-fork-form");
          const label = el("label", "replay-speaker");
          label.textContent = `What if you had said something else at turn ${exchange.index + 1}?`;
          const textarea = el("textarea", "replay-textarea");
          textarea.value = exchange.userMessage;
          textarea.setAttribute("aria-label", `Revised wording for turn ${exchange.index + 1}`);

          const actions = el("div", "replay-form-actions");
          const submit = el("button", "replay-btn replay-btn-primary");
          submit.type = "submit";
          submit.textContent = "Create what-if branch";
          const cancel = el("button", "replay-btn");
          cancel.type = "button";
          cancel.textContent = "Cancel";
          cancel.addEventListener("click", () => {
            editingTurnIndex = null;
            render();
          });

          actions.append(submit, cancel);
          form.append(label, textarea, actions);
          form.addEventListener("submit", (event) => {
            event.preventDefault();
            const revised = textarea.value;
            if (!revised.trim()) return;
            const forked = forkRunAtTurn(originalRun, {
              forkIndex: exchange.index,
              revisedUserMessage: revised,
              ...(services.simulation ? { simulation: services.simulation } : {}),
              ...(services.coaching ? { coaching: services.coaching } : {}),
            });
            activeBranch = forked;
            editingTurnIndex = null;
            void (async () => {
              const saved = await persistRun(forked);
              if (saved) {
                statusMessage = `Forked a new branch at turn ${exchange.index + 1}. Original run is unchanged.`;
                statusIsError = false;
              }
              render();
            })();
          });

          card.append(form);
        }

        turnsWrap.append(card);
      }
      container.append(turnsWrap);
    }

    if (editingTurnIndex !== null && activeBranch) {
      const target = originalRun.exchanges[editingTurnIndex];
      if (target) {
        const form = el("form", "replay-fork-form");
        const label = el("label", "replay-speaker");
        label.textContent = `Fork again from turn ${target.index + 1}`;
        const textarea = el("textarea", "replay-textarea");
        textarea.value = target.userMessage;
        textarea.setAttribute("aria-label", `Revised wording for turn ${target.index + 1}`);

        const actions = el("div", "replay-form-actions");
        const submit = el("button", "replay-btn replay-btn-primary");
        submit.type = "submit";
        submit.textContent = "Create new branch";
        const cancel = el("button", "replay-btn");
        cancel.type = "button";
        cancel.textContent = "Cancel";
        cancel.addEventListener("click", () => {
          editingTurnIndex = null;
          render();
        });
        actions.append(submit, cancel);
        form.append(label, textarea, actions);
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const revised = textarea.value;
          if (!revised.trim()) return;
          const forked = forkRunAtTurn(originalRun, {
            forkIndex: target.index,
            revisedUserMessage: revised,
            ...(services.simulation ? { simulation: services.simulation } : {}),
            ...(services.coaching ? { coaching: services.coaching } : {}),
          });
          activeBranch = forked;
          editingTurnIndex = null;
          void (async () => {
            const saved = await persistRun(forked);
            if (saved) {
              statusMessage = `Forked a new branch at turn ${target.index + 1}. Original run is unchanged.`;
              statusIsError = false;
            }
            render();
          })();
        });
        container.append(form);
      }
    }

    root.replaceChildren(container);
  };

  render();
  return () => {
    root.replaceChildren();
  };
}

export const replayView: ViewMount = ({ root, services, navigation }) => {
  const target = readSessionRun(REPLAY_TARGET_KEY) ?? readSessionRun(ACTIVE_RUN_KEY);
  if (!target) {
    const card = el("section", "page-card");
    const heading = el("h1");
    heading.textContent = "What-if replay";
    const intro = el("p", "page-intro");
    intro.textContent = "Choose a saved conversation in your library to fork a reply and compare outcomes.";
    const goLibrary = el("button", "button button-primary");
    goLibrary.type = "button";
    goLibrary.textContent = "Open library";
    goLibrary.addEventListener("click", () => navigation.go("library"));
    card.append(heading, intro, goLibrary);
    root.replaceChildren(card);
    return () => {
      root.replaceChildren();
    };
  }

  return mountReplayWorkspace({
    root,
    services,
    navigation,
    originalRun: target,
  });
};
