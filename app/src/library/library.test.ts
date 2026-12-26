import { describe, expect, it } from "vitest";
import type {
  PortableBundle,
  Run,
  Scenario,
  StorageAdapter,
  StoredRecord,
} from "../contracts.ts";
import { ENGINE_VERSION, normalizeText, simulationEngine } from "../simulation/index.ts";
import { forkRunAtTurn } from "../replay/index.ts";
import { LibraryStore, filterLibraryItems } from "./index.ts";

function createMemoryStorage(options: { failOnUpsertId?: string } = {}): StorageAdapter {
  const map = new Map<string, StoredRecord>();
  const listeners = new Set<(records: StoredRecord[]) => void>();

  const snapshot = (): StoredRecord[] =>
    [...map.values()].map((rec) => JSON.parse(JSON.stringify(rec)) as StoredRecord);

  return {
    tier: 1,
    async list() {
      return snapshot();
    },
    async get(id) {
      const found = map.get(id);
      return found ? (JSON.parse(JSON.stringify(found)) as StoredRecord) : null;
    },
    async upsert(id, data) {
      if (options.failOnUpsertId && id === options.failOnUpsertId) {
        throw new Error("Simulated storage write failure");
      }
      const record: StoredRecord = {
        id,
        updatedAt: new Date().toISOString(),
        data: JSON.parse(JSON.stringify(data)) as Record<string, unknown>,
      };
      map.set(id, record);
      const next = snapshot();
      listeners.forEach((fn) => fn(next));
      return JSON.parse(JSON.stringify(record)) as StoredRecord;
    },
    async remove(id) {
      const existed = map.delete(id);
      if (existed) {
        const next = snapshot();
        listeners.forEach((fn) => fn(next));
      }
      return existed;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async exportBundle(): Promise<PortableBundle> {
      return {
        schemaVersion: 1,
        appId: "talk-it-through",
        exportedAt: new Date().toISOString(),
        records: snapshot(),
      };
    },
    async importBundle(bundle, mode = "merge") {
      if (mode === "replace") map.clear();
      for (const rec of bundle.records) {
        map.set(rec.id, JSON.parse(JSON.stringify(rec)) as StoredRecord);
      }
      return bundle.records.length;
    },
  };
}

function makeScenario(id: string): Scenario {
  return {
    id,
    revision: 1,
    topic: "Discuss rent renewal",
    counterpart: "Riley",
    role: "My landlord",
    goal: "Keep rent increase under 4%",
    constraints: ["Cannot exceed monthly budget"],
    persona: {
      preset: "stubborn",
      tone: 58,
      stubbornness: 84,
      compromise: 24,
      chattiness: 38,
    },
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
  };
}

function makeRun(id: string, scenario: Scenario, status: Run["status"]): Run {
  const s0 = simulationEngine.start(scenario, 11);
  const r0 = simulationEngine.advance(s0, "I'd like to discuss keeping the renewal increase manageable.");
  const r1 = simulationEngine.advance(r0.state, "I can sign a 24-month lease if we cap it at 3%.");
  return {
    id,
    scenario,
    seed: 11,
    engineVersion: ENGINE_VERSION,
    status,
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:02:00.000Z",
    exchanges: [
      {
        id: `${id}-ex-0`,
        index: 0,
        userMessage: "I'd like to discuss keeping the renewal increase manageable.",
        normalizedUserMessage: normalizeText("I'd like to discuss keeping the renewal increase manageable."),
        response: r0.response,
        engineState: r0.state,
        createdAt: "2026-12-27T00:01:00.000Z",
      },
      {
        id: `${id}-ex-1`,
        index: 1,
        userMessage: "I can sign a 24-month lease if we cap it at 3%.",
        normalizedUserMessage: normalizeText("I can sign a 24-month lease if we cap it at 3%."),
        response: r1.response,
        engineState: r1.state,
        createdAt: "2026-12-27T00:02:00.000Z",
      },
    ],
  };
}

describe("LibraryStore and independent persistence across restarts", () => {
  it("categorizes drafts, scenarios, completed runs, and imported copies", async () => {
    const storage = createMemoryStorage();
    const store = new LibraryStore(storage);

    const scenario = makeScenario("sc-1");
    const draftRun = makeRun("run-draft", scenario, "draft");
    const completedRun = makeRun("run-done", scenario, "completed");
    const importedScenario = {
      ...makeScenario("sc-imported"),
      importedAt: "2026-12-27T01:00:00.000Z",
      sourceId: "peer-1",
    };

    await store.saveScenario(scenario);
    await store.saveRun(draftRun);
    await store.saveRun(completedRun);
    await storage.upsert(importedScenario.id, importedScenario as unknown as Record<string, unknown>);

    const catalog = await store.listCatalog();
    expect(catalog.counts.all).toBe(4);
    expect(catalog.counts.scenarios).toBe(2);
    expect(catalog.counts.drafts).toBe(1);
    expect(catalog.counts.runs).toBe(1);
    expect(catalog.counts.imported).toBe(1);

    expect(filterLibraryItems(catalog.items, "drafts")).toHaveLength(1);
    expect(filterLibraryItems(catalog.items, "runs")).toHaveLength(1);
    expect(filterLibraryItems(catalog.items, "imported")).toHaveLength(1);
    expect(filterLibraryItems(catalog.items, "all", "landlord")).toHaveLength(4);
  });

  it("reopens both original and forked runs independently after a simulated restart", async () => {
    const storage = createMemoryStorage();
    const storeBeforeRestart = new LibraryStore(storage);

    const scenario = makeScenario("sc-rent");
    const original = makeRun("run-parent", scenario, "completed");
    await storeBeforeRestart.saveRun(original);

    const forked = forkRunAtTurn(original, {
      forkIndex: 1,
      revisedUserMessage: "Would an 18-month lease with a 2.5% cap work for you?",
      simulation: simulationEngine,
      createId: (prefix) => `${prefix}-forked`,
    });
    const saveResult = await storeBeforeRestart.saveRun(forked);
    expect(saveResult.ok).toBe(true);

    // Simulate app restart by instantiating a brand-new LibraryStore on the same StorageAdapter
    const storeAfterRestart = new LibraryStore(storage);
    const reopenedOriginal = await storeAfterRestart.getRun(original.id);
    const reopenedFork = await storeAfterRestart.getRun(forked.id);

    expect(reopenedOriginal).not.toBeNull();
    expect(reopenedFork).not.toBeNull();
    expect(reopenedOriginal).toEqual(original);
    expect(reopenedFork?.parentRunId).toBe(original.id);
    expect(reopenedFork?.forkIndex).toBe(1);
    expect(reopenedFork?.exchanges[0]).toEqual(original.exchanges[0]);
    expect(reopenedFork?.exchanges[1]?.userMessage).toBe(
      "Would an 18-month lease with a 2.5% cap work for you?",
    );
  });

  it("preserves the parent run in storage even if saving the forked branch fails", async () => {
    const storage = createMemoryStorage({ failOnUpsertId: "run-failing-fork" });
    const store = new LibraryStore(storage);

    const original = makeRun("run-parent-safe", makeScenario("sc-safe"), "completed");
    await store.saveRun(original);

    const forked = forkRunAtTurn(original, {
      forkIndex: 0,
      revisedUserMessage: "Let's talk about the lease renewal terms.",
      simulation: simulationEngine,
      createId: (prefix) => (prefix === "run" ? "run-failing-fork" : `${prefix}-1`),
    });

    const saveResult = await store.saveRun(forked);
    expect(saveResult.ok).toBe(false);
    expect(saveResult.error).toBeDefined();

    const parentAfterFailure = await store.getRun(original.id);
    expect(parentAfterFailure).toEqual(original);
    const missingFork = await store.getRun(forked.id);
    expect(missingFork).toBeNull();
  });
});
