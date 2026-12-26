import type { Run, Scenario, StorageAdapter, StoredRecord } from "../contracts.ts";
import { cloneRun, cloneScenario } from "../replay/branch.ts";

export const SCENARIOS_LOCAL_KEY = "talk-it-through.scenarios.v1";
export const RUNS_LOCAL_KEY = "talk-it-through.runs.v1";
export const IMPORTED_LOCAL_KEY = "talk-it-through.imported.v1";

export type LibraryCategory = "all" | "drafts" | "scenarios" | "runs" | "imported";

export interface ImportedMetadata {
  importedAt?: string;
  sourceId?: string;
  transferId?: string;
  isImported?: boolean;
}

export type LibraryItem =
  | {
      kind: "scenario";
      id: string;
      updatedAt: string;
      imported: boolean;
      scenario: Scenario;
    }
  | {
      kind: "run";
      id: string;
      updatedAt: string;
      imported: boolean;
      isDraft: boolean;
      run: Run;
    };

export interface LibraryCatalog {
  items: LibraryItem[];
  counts: Record<LibraryCategory, number>;
}

export interface SaveResult<T> {
  ok: boolean;
  value: T;
  error?: string;
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function readLocalArray<T>(key: string): T[] {
  const ls = safeLocalStorage();
  if (!ls) return [];
  try {
    const parsed: unknown = JSON.parse(ls.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeLocalArray<T>(key: string, items: T[]): void {
  const ls = safeLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(key, JSON.stringify(items));
  } catch {
    // Ignore storage quota or restricted-context errors in fallback mirror.
  }
}

function isRunData(data: unknown): data is Run {
  if (!data || typeof data !== "object") return false;
  const candidate = data as Partial<Run>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.seed === "number" &&
    Array.isArray(candidate.exchanges) &&
    Boolean(candidate.scenario) &&
    typeof candidate.scenario === "object"
  );
}

function isScenarioData(data: unknown): data is Scenario {
  if (!data || typeof data !== "object") return false;
  if (isRunData(data)) return false;
  const candidate = data as Partial<Scenario>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.topic === "string" &&
    typeof candidate.counterpart === "string" &&
    typeof candidate.role === "string" &&
    typeof candidate.goal === "string"
  );
}

function hasImportedMarker(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const meta = data as ImportedMetadata;
  return Boolean(meta.isImported || meta.importedAt || meta.sourceId || meta.transferId);
}

function isDraftStatus(status: Run["status"]): boolean {
  return status === "draft" || status === "active" || status === "abandoned";
}

function toLibraryItem(
  recordData: unknown,
  updatedAt: string,
  forceImported = false,
): LibraryItem | null {
  const imported = forceImported || hasImportedMarker(recordData);

  if (isRunData(recordData)) {
    const run = cloneRun(recordData);
    return {
      kind: "run",
      id: run.id,
      updatedAt: run.updatedAt || updatedAt,
      imported,
      isDraft: isDraftStatus(run.status),
      run,
    };
  }

  if (isScenarioData(recordData)) {
    const scenario = cloneScenario(recordData);
    return {
      kind: "scenario",
      id: scenario.id,
      updatedAt: scenario.updatedAt || updatedAt,
      imported,
      scenario,
    };
  }

  return null;
}

export function filterLibraryItems(
  items: ReadonlyArray<LibraryItem>,
  category: LibraryCategory,
  query = "",
): LibraryItem[] {
  const q = query.trim().toLowerCase();

  return items.filter((item) => {
    if (category === "drafts" && !(item.kind === "run" && item.isDraft)) return false;
    if (category === "scenarios" && item.kind !== "scenario") return false;
    if (category === "runs" && !(item.kind === "run" && !item.isDraft)) return false;
    if (category === "imported" && !item.imported) return false;

    if (!q) return true;
    const scenario = item.kind === "run" ? item.run.scenario : item.scenario;
    const haystack = [
      scenario.topic,
      scenario.counterpart,
      scenario.role,
      scenario.goal,
      item.kind === "run" ? item.run.status : "scenario",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export class LibraryStore {
  private readonly storage: StorageAdapter | undefined;

  constructor(storage?: StorageAdapter) {
    this.storage = storage;
  }

  async listCatalog(): Promise<LibraryCatalog> {
    const byId = new Map<string, LibraryItem>();

    if (this.storage) {
      const records: StoredRecord[] = await this.storage.list();
      for (const rec of records) {
        const item = toLibraryItem(rec.data, rec.updatedAt);
        if (item) byId.set(item.id, item);
      }
    } else {
      for (const scenario of readLocalArray<Scenario>(SCENARIOS_LOCAL_KEY)) {
        const item = toLibraryItem(scenario, scenario.updatedAt);
        if (item) byId.set(item.id, item);
      }
      for (const run of readLocalArray<Run>(RUNS_LOCAL_KEY)) {
        const item = toLibraryItem(run, run.updatedAt);
        if (item) byId.set(item.id, item);
      }
      for (const imported of readLocalArray<Record<string, unknown>>(IMPORTED_LOCAL_KEY)) {
        const item = toLibraryItem(imported, new Date().toISOString(), true);
        if (item) byId.set(item.id, item);
      }
    }

    const items = [...byId.values()].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );

    const counts: Record<LibraryCategory, number> = {
      all: items.length,
      drafts: items.filter((i) => i.kind === "run" && i.isDraft).length,
      scenarios: items.filter((i) => i.kind === "scenario").length,
      runs: items.filter((i) => i.kind === "run" && !i.isDraft).length,
      imported: items.filter((i) => i.imported).length,
    };

    return { items, counts };
  }

  async getRun(id: string): Promise<Run | null> {
    if (this.storage) {
      const rec = await this.storage.get(id);
      if (rec && isRunData(rec.data)) return cloneRun(rec.data);
      return null;
    }

    const localRun = readLocalArray<Run>(RUNS_LOCAL_KEY).find((r) => r.id === id);
    if (localRun) return cloneRun(localRun);

    const importedRun = readLocalArray<unknown>(IMPORTED_LOCAL_KEY).find(
      (entry) => isRunData(entry) && entry.id === id,
    );
    return importedRun && isRunData(importedRun) ? cloneRun(importedRun) : null;
  }

  async getScenario(id: string): Promise<Scenario | null> {
    if (this.storage) {
      const rec = await this.storage.get(id);
      if (rec && isScenarioData(rec.data)) return cloneScenario(rec.data);
      return null;
    }

    const localScenario = readLocalArray<Scenario>(SCENARIOS_LOCAL_KEY).find((s) => s.id === id);
    if (localScenario) return cloneScenario(localScenario);

    const importedScenario = readLocalArray<unknown>(IMPORTED_LOCAL_KEY).find(
      (entry) => isScenarioData(entry) && entry.id === id,
    );
    return importedScenario && isScenarioData(importedScenario)
      ? cloneScenario(importedScenario)
      : null;
  }

  async saveRun(run: Readonly<Run>): Promise<SaveResult<Run>> {
    const copy = cloneRun(run);
    if (this.storage) {
      try {
        await this.storage.upsert(copy.id, copy as unknown as Record<string, unknown>);
        return { ok: true, value: copy };
      } catch (err) {
        return {
          ok: false,
          value: copy,
          error:
            err instanceof Error
              ? err.message
              : "Could not save run to storage. Any existing original run is unchanged.",
        };
      }
    }

    const existing = readLocalArray<Run>(RUNS_LOCAL_KEY).filter((r) => r.id !== copy.id);
    writeLocalArray(RUNS_LOCAL_KEY, [copy, ...existing]);
    return { ok: true, value: copy };
  }

  async saveScenario(scenario: Readonly<Scenario>): Promise<SaveResult<Scenario>> {
    const copy = cloneScenario(scenario);
    if (this.storage) {
      try {
        await this.storage.upsert(copy.id, copy as unknown as Record<string, unknown>);
        return { ok: true, value: copy };
      } catch (err) {
        return {
          ok: false,
          value: copy,
          error: err instanceof Error ? err.message : "Could not save scenario.",
        };
      }
    }

    const existing = readLocalArray<Scenario>(SCENARIOS_LOCAL_KEY).filter((s) => s.id !== copy.id);
    writeLocalArray(SCENARIOS_LOCAL_KEY, [copy, ...existing]);
    return { ok: true, value: copy };
  }

  async removeItem(id: string): Promise<boolean> {
    if (this.storage) {
      return this.storage.remove(id);
    }

    const runs = readLocalArray<Run>(RUNS_LOCAL_KEY);
    const nextRuns = runs.filter((r) => r.id !== id);
    if (nextRuns.length !== runs.length) {
      writeLocalArray(RUNS_LOCAL_KEY, nextRuns);
      return true;
    }

    const scenarios = readLocalArray<Scenario>(SCENARIOS_LOCAL_KEY);
    const nextScenarios = scenarios.filter((s) => s.id !== id);
    if (nextScenarios.length !== scenarios.length) {
      writeLocalArray(SCENARIOS_LOCAL_KEY, nextScenarios);
      return true;
    }

    const imported = readLocalArray<{ id?: string }>(IMPORTED_LOCAL_KEY);
    const nextImported = imported.filter((item) => item.id !== id);
    if (nextImported.length !== imported.length) {
      writeLocalArray(IMPORTED_LOCAL_KEY, nextImported);
      return true;
    }

    return false;
  }

  subscribe(listener: () => void): () => void {
    if (!this.storage) return () => undefined;
    return this.storage.subscribe(() => listener());
  }
}
