import { describe, expect, it } from "vitest";
import type { Run, Scenario } from "../contracts";
import {
  createStorageAdapter,
  createStorageRepository,
  IndexedDbStorageAdapter,
  resolveStorageBackend,
  StorageError,
  TauriSqliteStorageAdapter,
  type PortableBundle,
  type StorageAdapter,
  type TauriInvoke,
} from "./index";

interface TestDoc {
  title: string;
  notes: string;
  count: number;
}

/**
 * In-memory transactional IDBFactory double that supports:
 * - database persistence across adapter restarts
 * - onupgradeneeded schema creation
 * - transactional rollback on QuotaExceededError
 */
function createFakeIdbFactory(options?: { maxBytes?: number }): {
  factory: IDBFactory;
  setMaxBytes: (limit: number) => void;
} {
  let maxBytes = options?.maxBytes ?? Number.POSITIVE_INFINITY;
  const databases = new Map<
    string,
    {
      version: number;
      stores: Map<string, { keyPath: string; indexes: Map<string, string>; rows: Map<string, unknown> }>;
    }
  >();

  const makeRequest = <T>(): {
    req: IDBRequest<T>;
    succeed: (val: T) => void;
    fail: (err: unknown) => void;
  } => {
    const req = {
      result: undefined as unknown as T,
      error: null as DOMException | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    } as unknown as IDBRequest<T>;
    return {
      req,
      succeed: (val: T) => {
        (req as { result: T }).result = val;
        queueMicrotask(() => req.onsuccess?.(new Event("success")));
      },
      fail: (err: unknown) => {
        (req as { error: DOMException }).error = err as DOMException;
        queueMicrotask(() => req.onerror?.(new Event("error")));
      },
    };
  };

  const factory = {
    open(name: string, version = 1): IDBOpenDBRequest {
      let dbEntry = databases.get(name);
      const needsUpgrade = !dbEntry || dbEntry.version < version;
      if (!dbEntry) {
        dbEntry = { version, stores: new Map() };
        databases.set(name, dbEntry);
      } else if (needsUpgrade) {
        dbEntry.version = version;
      }

      const openReq = {
        result: undefined as unknown as IDBDatabase,
        error: null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
      } as unknown as IDBOpenDBRequest;

      const dbObj = {
        objectStoreNames: {
          contains: (storeName: string) => dbEntry.stores.has(storeName),
        },
        createObjectStore: (storeName: string, opts?: IDBObjectStoreParameters) => {
          const store = {
            keyPath: String(opts?.keyPath ?? "id"),
            indexes: new Map<string, string>(),
            rows: new Map<string, unknown>(),
          };
          dbEntry.stores.set(storeName, store);
          return {
            createIndex: (idxName: string, keyPath: string) => {
              store.indexes.set(idxName, keyPath);
              return {} as IDBIndex;
            },
          } as unknown as IDBObjectStore;
        },
        close: () => undefined,
        onversionchange: null,
        transaction: (storeName: string, mode: IDBTransactionMode = "readonly") => {
          const store = dbEntry.stores.get(storeName);
          if (!store) throw new Error(`Missing store ${storeName}`);

          // Snapshot for atomic rollback on abort/error
          const snapshot = mode === "readwrite" ? new Map(store.rows) : null;
          let aborted = false;
          let pendingOps = 0;
          let finalized = false;

          const tx = {
            error: null as DOMException | null,
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            objectStore: () => storeApi,
          } as unknown as IDBTransaction;

          const scheduleCheck = () => {
            setTimeout(() => {
              if (finalized || pendingOps > 0 || aborted) return;
              finalized = true;
              tx.oncomplete?.(new Event("complete"));
            }, 0);
          };

          const abortTx = (err: unknown) => {
            if (aborted) return;
            aborted = true;
            if (snapshot) {
              store.rows = snapshot;
            }
            (tx as { error: DOMException }).error = err as DOMException;
            queueMicrotask(() => {
              tx.onerror?.(new Event("error"));
              tx.onabort?.(new Event("abort"));
            });
          };

          const computeSize = (rows: Map<string, unknown>): number => {
            let total = 0;
            for (const v of rows.values()) {
              total += JSON.stringify(v).length;
            }
            return total;
          };

          const storeApi = {
            get: (key: string) => {
              const { req, succeed } = makeRequest<unknown>();
              pendingOps += 1;
              queueMicrotask(() => {
                pendingOps -= 1;
                if (!aborted) {
                  const found = store.rows.get(key);
                  succeed(found !== undefined ? structuredClone(found) : undefined);
                  scheduleCheck();
                }
              });
              return req;
            },
            put: (value: Record<string, unknown>) => {
              const { req, succeed, fail } = makeRequest<IDBValidKey>();
              pendingOps += 1;
              queueMicrotask(() => {
                pendingOps -= 1;
                if (aborted) return;
                const key = String(value[store.keyPath]);
                const nextRows = new Map(store.rows);
                nextRows.set(key, structuredClone(value));
                if (computeSize(nextRows) > maxBytes) {
                  const quotaErr = new DOMException("Quota exceeded", "QuotaExceededError");
                  fail(quotaErr);
                  abortTx(quotaErr);
                  return;
                }
                store.rows.set(key, structuredClone(value));
                succeed(key);
                scheduleCheck();
              });
              return req;
            },
            delete: (key: string) => {
              const { req, succeed } = makeRequest<undefined>();
              pendingOps += 1;
              queueMicrotask(() => {
                pendingOps -= 1;
                if (!aborted) {
                  store.rows.delete(key);
                  succeed(undefined);
                  scheduleCheck();
                }
              });
              return req;
            },
            index: (idxName: string) => {
              const keyPath = store.indexes.get(idxName);
              if (!keyPath) throw new Error(`Missing index ${idxName}`);
              return {
                getAll: (query: unknown) => {
                  const { req, succeed } = makeRequest<unknown[]>();
                  pendingOps += 1;
                  queueMicrotask(() => {
                    pendingOps -= 1;
                    if (!aborted) {
                      const matches: unknown[] = [];
                      for (const row of store.rows.values()) {
                        if ((row as Record<string, unknown>)[keyPath] === query) {
                          matches.push(structuredClone(row));
                        }
                      }
                      succeed(matches);
                      scheduleCheck();
                    }
                  });
                  return req;
                },
              } as unknown as IDBIndex;
            },
          } as unknown as IDBObjectStore;

          scheduleCheck();
          return tx;
        },
      } as unknown as IDBDatabase;

      (openReq as { result: IDBDatabase }).result = dbObj;
      queueMicrotask(() => {
        if (needsUpgrade) {
          openReq.onupgradeneeded?.(new Event("upgradeneeded") as IDBVersionChangeEvent);
        }
        openReq.onsuccess?.(new Event("success"));
      });
      return openReq;
    },
  } as unknown as IDBFactory;

  return {
    factory,
    setMaxBytes: (limit: number) => {
      maxBytes = limit;
    },
  };
}

/**
 * Transactional SQLite command harness that mirrors app/src-tauri/src/storage.rs
 * using bound-parameter semantics and atomic rollback on error/quota.
 */
function createFakeSqliteHarness(options?: { maxBytes?: number }): {
  invoke: TauriInvoke;
  setMaxBytes: (limit: number) => void;
  recordedCalls: Array<{ cmd: string; args: Record<string, unknown> }>;
} {
  let maxBytes = options?.maxBytes ?? Number.POSITIVE_INFINITY;
  const table = new Map<string, { namespace: string; id: string; updatedAt: string; payload: string }>();
  const recordedCalls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  const keyOf = (ns: string, id: string) => `${ns.length}:${ns}:${id}`;

  const totalPayloadBytes = (rows: Map<string, { payload: string }>): number => {
    let sum = 0;
    for (const r of rows.values()) sum += r.payload.length;
    return sum;
  };

  const invoke: TauriInvoke = async (cmd, args = {}) => {
    recordedCalls.push({ cmd, args });
    const namespace = String(args["namespace"] ?? "");
    switch (cmd) {
      case "storage_init":
        return null;
      case "storage_list": {
        const list = Array.from(table.values())
          .filter((r) => r.namespace === namespace)
          .map((r) => ({ id: r.id, updatedAt: r.updatedAt, payload: r.payload }));
        return list;
      }
      case "storage_get": {
        const id = String(args["id"] ?? "");
        const hit = table.get(keyOf(namespace, id));
        return hit ? { id: hit.id, updatedAt: hit.updatedAt, payload: hit.payload } : null;
      }
      case "storage_upsert": {
        const id = String(args["id"] ?? "");
        const updatedAt = String(args["updatedAt"] ?? "");
        const payload = String(args["payload"] ?? "");
        const next = new Map(table);
        next.set(keyOf(namespace, id), { namespace, id, updatedAt, payload });
        if (totalPayloadBytes(next) > maxBytes) {
          throw new Error("QUOTA_EXCEEDED: Local SQLite storage quota exceeded");
        }
        table.set(keyOf(namespace, id), { namespace, id, updatedAt, payload });
        return { id, updatedAt, payload };
      }
      case "storage_remove": {
        const id = String(args["id"] ?? "");
        return table.delete(keyOf(namespace, id));
      }
      case "storage_import_bundle": {
        const mode = String(args["mode"] ?? "merge");
        const records = args["records"] as Array<{ id: string; updatedAt: string; payload: string }>;
        const working = new Map(table);
        if (mode === "replace") {
          for (const [k, v] of working.entries()) {
            if (v.namespace === namespace) working.delete(k);
          }
        }
        let applied = 0;
        for (const rec of records) {
          const k = keyOf(namespace, rec.id);
          const prev = working.get(k);
          if (mode === "replace" || !prev || rec.updatedAt >= prev.updatedAt) {
            working.set(k, {
              namespace,
              id: rec.id,
              updatedAt: rec.updatedAt,
              payload: rec.payload,
            });
            applied += 1;
          }
        }
        if (totalPayloadBytes(working) > maxBytes) {
          throw new Error("QUOTA_EXCEEDED: Bundle import exceeds local SQLite storage quota");
        }
        table.clear();
        for (const [k, v] of working.entries()) table.set(k, v);
        return applied;
      }
      default:
        throw new Error(`Unknown command ${cmd}`);
    }
  };

  return {
    invoke,
    setMaxBytes: (limit: number) => {
      maxBytes = limit;
    },
    recordedCalls,
  };
}

interface BackendTestRig {
  name: string;
  createAdapter: (namespace?: string, schemaVersion?: number) => StorageAdapter<TestDoc>;
  setMaxBytes: (limit: number) => void;
}

function makeIndexedDbRig(): BackendTestRig {
  const idb = createFakeIdbFactory();
  return {
    name: "IndexedDB",
    createAdapter: (namespace = "docs", schemaVersion = 1) =>
      new IndexedDbStorageAdapter<TestDoc>({
        appId: "test-app",
        namespace,
        schemaVersion,
        idbFactory: idb.factory,
      }),
    setMaxBytes: idb.setMaxBytes,
  };
}

function makeSqliteRig(): BackendTestRig {
  const sqlite = createFakeSqliteHarness();
  return {
    name: "SQLite",
    createAdapter: (namespace = "docs", schemaVersion = 1) =>
      new TauriSqliteStorageAdapter<TestDoc>({
        appId: "test-app",
        namespace,
        schemaVersion,
        invoke: sqlite.invoke,
      }),
    setMaxBytes: sqlite.setMaxBytes,
  };
}

describe.each([
  { label: "IndexedDB", makeRig: makeIndexedDbRig },
  { label: "SQLite", makeRig: makeSqliteRig },
])("StorageAdapter shared acceptance suite ($label)", ({ makeRig }) => {
  it("supports CRUD, ordering, namespace isolation, and restart persistence", async () => {
    const rig = makeRig();
    const adapter = rig.createAdapter("scenarios");
    const otherNs = rig.createAdapter("runs");

    expect(await adapter.list()).toEqual([]);
    expect(await adapter.get("missing")).toBeNull();

    const first = await adapter.upsert("a", { title: "First", notes: "n1", count: 1 });
    await new Promise((r) => setTimeout(r, 5));
    const second = await adapter.upsert("b", { title: "Second", notes: "n2", count: 2 });

    expect((await adapter.get("a"))?.data).toEqual(first.data);
    const listed = await adapter.list();
    expect(listed.map((r) => r.id)).toEqual(["b", "a"]);
    expect(second.updatedAt >= first.updatedAt).toBe(true);

    // Namespace isolation
    expect(await otherNs.list()).toEqual([]);

    // Restart: new adapter instance against the same backing store
    const restarted = rig.createAdapter("scenarios");
    expect((await restarted.list()).map((r) => r.id)).toEqual(["b", "a"]);
    expect((await restarted.get("a"))?.data.title).toBe("First");

    // Delete
    expect(await restarted.remove("a")).toBe(true);
    expect(await restarted.remove("a")).toBe(false);
    expect((await restarted.list()).map((r) => r.id)).toEqual(["b"]);
  });

  it("notifies subscribers on mutations and respects unsubscribe", async () => {
    const rig = makeRig();
    const adapter = rig.createAdapter();
    const snapshots: string[][] = [];
    const unsubscribe = adapter.subscribe((records) => {
      snapshots.push(records.map((r) => r.id));
    });

    await adapter.upsert("r1", { title: "One", notes: "", count: 1 });
    await new Promise((r) => setTimeout(r, 2));
    await adapter.upsert("r2", { title: "Two", notes: "", count: 2 });
    await adapter.remove("r1");
    unsubscribe();
    await adapter.upsert("r3", { title: "Three", notes: "", count: 3 });

    expect(snapshots).toEqual([["r1"], ["r2", "r1"], ["r2"]]);
  });

  it("exports, merges, and replaces bundles accurately", async () => {
    const rig = makeRig();
    const source = rig.createAdapter("docs");
    await source.upsert("keep-newer", { title: "Local Newer", notes: "local", count: 10 });
    await source.upsert("only-local", { title: "Only Local", notes: "keep", count: 1 });
    const exported = await source.exportBundle();
    expect(exported.schemaVersion).toBe(1);
    expect(exported.appId).toBe("test-app");
    expect(exported.records).toHaveLength(2);

    const target = rig.createAdapter("docs");
    const olderIncoming: PortableBundle<TestDoc> = {
      schemaVersion: 1,
      appId: "test-app",
      exportedAt: new Date().toISOString(),
      records: [
        {
          id: "keep-newer",
          updatedAt: "2020-01-01T00:00:00.000Z",
          data: { title: "Stale", notes: "old", count: 0 },
        },
        {
          id: "new-from-bundle",
          updatedAt: "2026-12-27T00:00:00.000Z",
          data: { title: "Imported", notes: "fresh", count: 5 },
        },
      ],
    };

    const mergedCount = await target.importBundle(olderIncoming, "merge");
    expect(mergedCount).toBe(1);
    expect((await target.get("keep-newer"))?.data.title).toBe("Local Newer");
    expect((await target.get("only-local"))?.data.title).toBe("Only Local");
    expect((await target.get("new-from-bundle"))?.data.title).toBe("Imported");

    const replacedCount = await target.importBundle(
      {
        schemaVersion: 1,
        appId: "test-app",
        exportedAt: new Date().toISOString(),
        records: [
          {
            id: "only-replaced",
            updatedAt: "2026-12-27T01:00:00.000Z",
            data: { title: "Replaced", notes: "clean", count: 99 },
          },
        ],
      },
      "replace",
    );
    expect(replacedCount).toBe(1);
    expect((await target.list()).map((r) => r.id)).toEqual(["only-replaced"]);
  });

  it("rejects corrupt or incompatible bundles without partial writes", async () => {
    const rig = makeRig();
    const adapter = rig.createAdapter();
    await adapter.upsert("baseline", { title: "Safe", notes: "intact", count: 1 });

    // Incompatible future version
    await expect(
      adapter.importBundle(
        {
          schemaVersion: 99,
          appId: "test-app",
          exportedAt: new Date().toISOString(),
          records: [],
        },
        "replace",
      ),
    ).rejects.toMatchObject({ code: "INCOMPATIBLE_VERSION" });

    // App ID mismatch
    await expect(
      adapter.importBundle(
        {
          schemaVersion: 1,
          appId: "other-app",
          exportedAt: new Date().toISOString(),
          records: [],
        },
        "replace",
      ),
    ).rejects.toMatchObject({ code: "INVALID_BUNDLE" });

    // Mixed valid + corrupt record in replace mode -> must not wipe baseline!
    await expect(
      adapter.importBundle(
        {
          schemaVersion: 1,
          appId: "test-app",
          exportedAt: new Date().toISOString(),
          records: [
            {
              id: "valid-first",
              updatedAt: "2026-12-27T01:00:00.000Z",
              data: { title: "Should Rollback", notes: "", count: 2 },
            },
            {
              id: "bad\0id",
              updatedAt: "2026-12-27T01:00:00.000Z",
              data: { title: "Bad", notes: "", count: 3 },
            },
          ],
        },
        "replace",
      ),
    ).rejects.toBeInstanceOf(StorageError);

    expect((await adapter.list()).map((r) => r.id)).toEqual(["baseline"]);
  });

  it("handles quota failure atomically without partial writes", async () => {
    const rig = makeRig();
    const adapter = rig.createAdapter();
    await adapter.upsert("keep", { title: "Keep", notes: "ok", count: 1 });

    rig.setMaxBytes(120);

    await expect(
      adapter.upsert("too-big", { title: "Big", notes: "x".repeat(300), count: 2 }),
    ).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });

    await expect(
      adapter.importBundle(
        {
          schemaVersion: 1,
          appId: "test-app",
          exportedAt: new Date().toISOString(),
          records: [
            {
              id: "r1",
              updatedAt: "2026-12-27T01:00:00.000Z",
              data: { title: "Oversized", notes: "y".repeat(300), count: 3 },
            },
          ],
        },
        "replace",
      ),
    ).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });

    expect((await adapter.list()).map((r) => r.id)).toEqual(["keep"]);
  });

  it("preserves adversarial text and SQL injection payloads verbatim", async () => {
    const rig = makeRig();
    const adapter = rig.createAdapter();
    const adversarialId = `'; DROP TABLE records; -- " \\ \n 💬`;
    const adversarialNotes = `Robert'); DELETE FROM records;-- <script>alert(1)</script> ' " \\`;

    await adapter.upsert(adversarialId, {
      title: "Adversarial",
      notes: adversarialNotes,
      count: 42,
    });

    const fetched = await adapter.get(adversarialId);
    expect(fetched?.id).toBe(adversarialId);
    expect(fetched?.data.notes).toBe(adversarialNotes);
  });
});

describe("Migrations, factory selection, and DI Repository", () => {
  it("migrates older compatible bundles to current schemaVersion", async () => {
    const idb = createFakeIdbFactory();
    const adapter = new IndexedDbStorageAdapter<{ title: string; v2Flag: boolean }>({
      appId: "test-app",
      namespace: "migrated",
      schemaVersion: 2,
      minSupportedSchemaVersion: 1,
      idbFactory: idb.factory,
      migrations: [
        {
          fromVersion: 1,
          toVersion: 2,
          migrate: (rec) => {
            const old = rec.data as { title: string };
            return {
              ...rec,
              data: { title: old.title, v2Flag: true },
            };
          },
        },
      ],
    });

    const count = await adapter.importBundle(
      {
        schemaVersion: 1,
        appId: "test-app",
        exportedAt: "2026-12-27T00:00:00.000Z",
        records: [{ id: "m1", updatedAt: "2026-12-27T00:00:00.000Z", data: { title: "Legacy" } as never }],
      },
      "replace",
    );
    expect(count).toBe(1);
    expect((await adapter.get("m1"))?.data).toEqual({ title: "Legacy", v2Flag: true });
  });

  it("selects IndexedDB in browser and SQLite when invoke is injected", () => {
    const idb = createFakeIdbFactory();
    const sqlite = createFakeSqliteHarness();

    expect(resolveStorageBackend()).toBe("indexeddb");
    expect(resolveStorageBackend({ invoke: sqlite.invoke })).toBe("sqlite");

    const browserAdapter = createStorageAdapter({ appId: "test-app", idbFactory: idb.factory });
    const nativeAdapter = createStorageAdapter({ appId: "test-app", invoke: sqlite.invoke });

    expect(browserAdapter).toBeInstanceOf(IndexedDbStorageAdapter);
    expect(nativeAdapter).toBeInstanceOf(TauriSqliteStorageAdapter);
  });

  it("serializes atomic updates in StorageRepository without lost writes", async () => {
    const idb = createFakeIdbFactory();
    const repo = createStorageRepository({ idbFactory: idb.factory });

    const scenario: Scenario = {
      id: "sc-1",
      revision: 1,
      topic: "Ask for a raise",
      counterpart: "Jordan",
      role: "Engineering Manager",
      goal: "Agree on a 10% adjustment",
      constraints: ["Stay constructive"],
      persona: {
        preset: "skeptical",
        tone: 55,
        stubbornness: 65,
        compromise: 45,
        chattiness: 50,
      },
      createdAt: "2026-12-27T00:00:00.000Z",
      updatedAt: "2026-12-27T00:00:00.000Z",
    };

    await repo.saveScenario(scenario);

    const run: Run = {
      id: "run-1",
      scenario,
      seed: 12345,
      engineVersion: "1.0.0",
      status: "active",
      createdAt: "2026-12-27T00:00:00.000Z",
      updatedAt: "2026-12-27T00:00:00.000Z",
      exchanges: [],
    };
    await repo.saveRun(run);

    // Fire 5 concurrent atomic updates; every single update must be preserved.
    await Promise.all(
      [1, 2, 3, 4, 5].map((turn) =>
        repo.updateRunAtomically("run-1", (current) => {
          if (!current) throw new Error("Missing run");
          return {
            ...current,
            updatedAt: new Date().toISOString(),
            exchanges: [
              ...current.exchanges,
              {
                id: `ex-${turn}`,
                index: turn,
                userMessage: `Message ${turn}`,
                normalizedUserMessage: `message ${turn}`,
                response: `Reply ${turn}`,
                engineState: {
                  version: "1.0.0",
                  turn,
                  trust: 50,
                  pressure: 30,
                  unresolvedQuestions: [],
                  offeredTerms: [],
                  repeatedMoves: [],
                  priorLines: [],
                },
                createdAt: new Date().toISOString(),
              },
            ],
          };
        }),
      ),
    );

    const finalRun = await repo.getRun("run-1");
    expect(finalRun?.data.exchanges).toHaveLength(5);
    expect(finalRun?.data.exchanges.map((e) => e.index)).toEqual([1, 2, 3, 4, 5]);
  });
});
