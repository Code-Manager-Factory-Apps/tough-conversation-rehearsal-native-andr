import type { AppServices, Navigation, Run, ViewCleanup, ViewMount } from "../contracts.ts";
import {
  ACTIVE_RUN_KEY,
  ACTIVE_SCENARIO_KEY,
  REPLAY_TARGET_KEY,
  createEmptyRerun,
  mountReplayWorkspace,
} from "../replay/index.ts";
import {
  LibraryStore,
  filterLibraryItems,
  type LibraryCatalog,
  type LibraryCategory,
  type LibraryItem,
} from "./store.ts";
import "./library.css";

export {
  IMPORTED_LOCAL_KEY,
  LibraryStore,
  RUNS_LOCAL_KEY,
  SCENARIOS_LOCAL_KEY,
  filterLibraryItems,
} from "./store.ts";
export type {
  ImportedMetadata,
  LibraryCatalog,
  LibraryCategory,
  LibraryItem,
  SaveResult,
} from "./store.ts";

const CATEGORY_LABELS: ReadonlyArray<{ id: LibraryCategory; label: string }> = [
  { id: "all", label: "All" },
  { id: "drafts", label: "Drafts" },
  { id: "scenarios", label: "Scenarios" },
  { id: "runs", label: "Runs" },
  { id: "imported", label: "Imported" },
];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function writeSession(key: string, value: unknown): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Session storage may be unavailable in restricted contexts.
  }
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function itemBadges(item: LibraryItem): Array<{ text: string; isBranch?: boolean }> {
  const badges: Array<{ text: string; isBranch?: boolean }> = [];
  if (item.kind === "scenario") {
    badges.push({ text: "Scenario" });
  } else {
    if (item.isDraft) {
      badges.push({ text: item.run.status === "abandoned" ? "Paused draft" : "Draft" });
    } else {
      badges.push({ text: item.run.finalReview ? `Completed · ${item.run.finalReview.outcome}` : "Completed" });
    }
    if (item.run.parentRunId) {
      const turnNum = typeof item.run.forkIndex === "number" ? item.run.forkIndex + 1 : 1;
      badges.push({ text: `What-if branch · turn ${turnNum}`, isBranch: true });
    }
  }
  if (item.imported) {
    badges.push({ text: "Imported copy" });
  }
  return badges;
}

export function mountLibraryView({
  root,
  services,
  navigation,
}: {
  root: HTMLElement;
  services: AppServices;
  navigation: Navigation;
}): ViewCleanup {
  const store = new LibraryStore(services.storage);
  let activeCategory: LibraryCategory = "all";
  let searchQuery = "";
  let catalog: LibraryCatalog = {
    items: [],
    counts: { all: 0, drafts: 0, scenarios: 0, runs: 0, imported: 0 },
  };
  let statusText = "";
  let replayTarget: { original: Run; branch?: Run | null } | null = null;
  let replayCleanup: ViewCleanup | null = null;
  let disposed = false;

  const openReplay = (original: Run, branch: Run | null = null): void => {
    writeSession(REPLAY_TARGET_KEY, original);
    replayTarget = { original, branch };
    render();
  };

  const refresh = async (): Promise<void> => {
    const next = await store.listCatalog();
    if (disposed) return;
    catalog = next;
    render();
  };

  const render = (): void => {
    if (disposed) return;

    if (replayCleanup) {
      replayCleanup();
      replayCleanup = null;
    }

    if (replayTarget) {
      const page = el("section", "page-card library-page");
      page.setAttribute("aria-labelledby", "page-title");
      const heading = el("h1");
      heading.id = "page-title";
      heading.textContent = "What-if replay";
      const replayHost = el("div");
      page.append(heading, replayHost);
      root.replaceChildren(page);

      replayCleanup = mountReplayWorkspace({
        root: replayHost,
        services,
        navigation,
        originalRun: replayTarget.original,
        branchRun: replayTarget.branch ?? null,
        onSaveRun: async (run) => {
          const result = await store.saveRun(run);
          return result.ok ? { ok: true } : { ok: false, error: result.error };
        },
        onRerunEmpty: (freshRun) => {
          void (async () => {
            await store.saveRun(freshRun);
            writeSession(ACTIVE_SCENARIO_KEY, freshRun.scenario);
            writeSession(ACTIVE_RUN_KEY, freshRun);
            navigation.go("practice");
          })();
        },
        onClose: () => {
          replayTarget = null;
          void refresh();
        },
      });
      return;
    }

    const page = el("section", "page-card library-page");
    page.setAttribute("aria-labelledby", "page-title");

    const heading = el("h1");
    heading.id = "page-title";
    heading.textContent = "Library";

    const intro = el("p", "page-intro");
    intro.textContent =
      "Browse your saved drafts, scenarios, completed runs, and imported copies. Reopen any conversation, start a fresh empty rerun, or fork a reply to compare what-if branches.";

    const toolbar = el("div", "library-toolbar");
    const tabs = el("div", "library-tabs");
    tabs.setAttribute("role", "group");
    tabs.setAttribute("aria-label", "Filter library items");

    for (const cat of CATEGORY_LABELS) {
      const btn = el("button", "library-tab");
      btn.type = "button";
      btn.textContent = `${cat.label} (${catalog.counts[cat.id]})`;
      btn.setAttribute("aria-pressed", activeCategory === cat.id ? "true" : "false");
      btn.addEventListener("click", () => {
        activeCategory = cat.id;
        render();
      });
      tabs.append(btn);
    }

    const search = el("input", "library-search");
    search.type = "search";
    search.value = searchQuery;
    search.placeholder = "Search by topic, person, role, or goal";
    search.setAttribute("aria-label", "Search library");
    search.addEventListener("input", () => {
      searchQuery = search.value;
      renderListOnly();
    });

    toolbar.append(tabs, search);

    const status = el("p", "library-status");
    status.setAttribute("aria-live", "polite");
    status.textContent = statusText;

    const listWrap = el("div", "library-list");

    const renderListOnly = (): void => {
      listWrap.replaceChildren();
      const filtered = filterLibraryItems(catalog.items, activeCategory, searchQuery);

      if (filtered.length === 0) {
        const empty = el("div", "library-empty");
        const msg = el("p");
        msg.textContent =
          catalog.items.length === 0
            ? "No saved scenarios, drafts, or runs yet. Set up a scenario to begin practising."
            : "No items match this filter.";
        const cta = el("button", "button button-primary");
        cta.type = "button";
        cta.textContent = "Set up a scenario";
        cta.addEventListener("click", () => navigation.go("setup"));
        empty.append(msg, cta);
        listWrap.append(empty);
        return;
      }

      for (const item of filtered) {
        const card = el("article", "library-card");
        const head = el("div", "library-card-head");
        const info = el("div");
        const title = el("h2", "library-card-title");
        const scenario = item.kind === "run" ? item.run.scenario : item.scenario;
        title.textContent = scenario.topic;

        const meta = el("p", "library-card-meta");
        meta.textContent =
          item.kind === "run"
            ? `${scenario.counterpart} (${scenario.role}) · ${item.run.exchanges.length} turns · Updated ${formatDate(item.updatedAt)}`
            : `${scenario.counterpart} (${scenario.role}) · Goal: ${scenario.goal} · Updated ${formatDate(item.updatedAt)}`;

        info.append(title, meta);

        const badges = el("div", "library-badges");
        for (const b of itemBadges(item)) {
          const span = el("span", b.isBranch ? "library-badge is-branch" : "library-badge");
          span.textContent = b.text;
          badges.append(span);
        }

        head.append(info, badges);

        const actions = el("div", "library-actions");

        if (item.kind === "scenario") {
          const reopenBtn = el("button", "library-btn");
          reopenBtn.type = "button";
          reopenBtn.textContent = "Reopen in setup";
          reopenBtn.addEventListener("click", () => {
            writeSession(ACTIVE_SCENARIO_KEY, item.scenario);
            navigation.go("setup");
          });

          const startBtn = el("button", "library-btn library-btn-primary");
          startBtn.type = "button";
          startBtn.textContent = "Start empty run";
          startBtn.addEventListener("click", () => {
            const freshRun = createEmptyRerun(item.scenario);
            void (async () => {
              await store.saveRun(freshRun);
              writeSession(ACTIVE_SCENARIO_KEY, freshRun.scenario);
              writeSession(ACTIVE_RUN_KEY, freshRun);
              navigation.go("practice");
            })();
          });

          actions.append(reopenBtn, startBtn);
        } else {
          const run = item.run;
          const reopenBtn = el("button", "library-btn library-btn-primary");
          reopenBtn.type = "button";
          reopenBtn.textContent = item.isDraft ? "Reopen draft" : "Reopen transcript";
          reopenBtn.addEventListener("click", () => {
            writeSession(ACTIVE_SCENARIO_KEY, run.scenario);
            writeSession(ACTIVE_RUN_KEY, run);
            navigation.go(item.isDraft ? "practice" : "review");
          });

          const rerunBtn = el("button", "library-btn");
          rerunBtn.type = "button";
          rerunBtn.textContent = "Rerun empty";
          rerunBtn.addEventListener("click", () => {
            const freshRun = createEmptyRerun(run);
            void (async () => {
              await store.saveRun(freshRun);
              writeSession(ACTIVE_SCENARIO_KEY, freshRun.scenario);
              writeSession(ACTIVE_RUN_KEY, freshRun);
              navigation.go("practice");
            })();
          });

          actions.append(reopenBtn, rerunBtn);

          if (run.exchanges.length > 0) {
            const forkBtn = el("button", "library-btn");
            forkBtn.type = "button";
            forkBtn.textContent = "What-if fork";
            forkBtn.addEventListener("click", () => openReplay(run, null));
            actions.append(forkBtn);
          }

          if (run.parentRunId) {
            const compareBtn = el("button", "library-btn");
            compareBtn.type = "button";
            compareBtn.textContent = "Compare with original";
            compareBtn.addEventListener("click", () => {
              void (async () => {
                const parent = run.parentRunId ? await store.getRun(run.parentRunId) : null;
                if (parent) {
                  openReplay(parent, run);
                } else {
                  statusText = "Original parent run is no longer in the library.";
                  openReplay(run, null);
                }
              })();
            });
            actions.append(compareBtn);
          }
        }

        const deleteBtn = el("button", "library-btn");
        deleteBtn.type = "button";
        deleteBtn.textContent = "Remove";
        deleteBtn.addEventListener("click", () => {
          void (async () => {
            const removed = await store.removeItem(item.id);
            statusText = removed ? "Removed item from library." : "Could not remove item.";
            await refresh();
          })();
        });
        actions.append(deleteBtn);

        card.append(head, actions);
        listWrap.append(card);
      }
    };

    renderListOnly();
    page.append(heading, intro, toolbar, status, listWrap);
    root.replaceChildren(page);
  };

  const unsubscribe = store.subscribe(() => {
    void refresh();
  });

  render();
  void refresh();

  return () => {
    disposed = true;
    unsubscribe();
    if (replayCleanup) {
      replayCleanup();
      replayCleanup = null;
    }
    root.replaceChildren();
  };
}

export const libraryView: ViewMount = (context) => mountLibraryView(context);
