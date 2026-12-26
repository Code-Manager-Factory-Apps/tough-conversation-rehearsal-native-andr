import type { Run, Scenario } from "../contracts";
import { createStorageAdapter } from "./factory";
import type {
  ChangeListener,
  PortableBundle,
  StorageAdapter,
  StorageAdapterOptions,
  StorageBackend,
  StoredRecord,
  TauriInvoke,
} from "./types";
import { validateRunData, validateScenarioData } from "./validation";

export const DEFAULT_APP_ID = "tough-conversation-rehearsal";

export interface StorageRepositoryDeps {
  appId?: string;
  backend?: StorageBackend;
  idbFactory?: IDBFactory;
  invoke?: TauriInvoke;
  scenarios?: StorageAdapter<Scenario>;
  runs?: StorageAdapter<Run>;
  adapterFactory?: <T>(options: StorageAdapterOptions<T>) => StorageAdapter<T>;
}

export class StorageRepository {
  readonly scenarios: StorageAdapter<Scenario>;
  readonly runs: StorageAdapter<Run>;
  private readonly locks = new Map<string, Promise<void>>();

  constructor(deps: StorageRepositoryDeps = {}) {
    const appId = deps.appId ?? DEFAULT_APP_ID;
    const makeAdapter = deps.adapterFactory ?? createStorageAdapter;

    this.scenarios =
      deps.scenarios ??
      makeAdapter<Scenario>({
        appId,
        namespace: "scenarios",
        schemaVersion: 1,
        validateData: validateScenarioData,
        backend: deps.backend,
        idbFactory: deps.idbFactory,
        invoke: deps.invoke,
      });

    this.runs =
      deps.runs ??
      makeAdapter<Run>({
        appId,
        namespace: "runs",
        schemaVersion: 1,
        validateData: validateRunData,
        backend: deps.backend,
        idbFactory: deps.idbFactory,
        invoke: deps.invoke,
      });
  }

  private async withKeyLock<R>(lockKey: string, task: () => Promise<R>): Promise<R> {
    const previous = this.locks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.locks.set(lockKey, tail);

    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.locks.get(lockKey) === tail) {
        this.locks.delete(lockKey);
      }
    }
  }

  listScenarios(): Promise<StoredRecord<Scenario>[]> {
    return this.scenarios.list();
  }

  getScenario(id: string): Promise<StoredRecord<Scenario> | null> {
    return this.scenarios.get(id);
  }

  saveScenario(scenario: Scenario): Promise<StoredRecord<Scenario>> {
    return this.withKeyLock(`scenarios:${scenario.id}`, () =>
      this.scenarios.upsert(scenario.id, scenario),
    );
  }

  updateScenarioAtomically(
    id: string,
    updater: (current: Scenario | null) => Scenario | Promise<Scenario>,
  ): Promise<StoredRecord<Scenario>> {
    return this.withKeyLock(`scenarios:${id}`, async () => {
      const existing = await this.scenarios.get(id);
      const next = await updater(existing?.data ?? null);
      return this.scenarios.upsert(id, next);
    });
  }

  deleteScenario(id: string): Promise<boolean> {
    return this.withKeyLock(`scenarios:${id}`, () => this.scenarios.remove(id));
  }

  subscribeScenarios(listener: ChangeListener<Scenario>): () => void {
    return this.scenarios.subscribe(listener);
  }

  exportScenarios(): Promise<PortableBundle<Scenario>> {
    return this.scenarios.exportBundle();
  }

  importScenarios(bundle: PortableBundle<Scenario>, mode: "merge" | "replace" = "merge"): Promise<number> {
    return this.scenarios.importBundle(bundle, mode);
  }

  listRuns(): Promise<StoredRecord<Run>[]> {
    return this.runs.list();
  }

  getRun(id: string): Promise<StoredRecord<Run> | null> {
    return this.runs.get(id);
  }

  saveRun(run: Run): Promise<StoredRecord<Run>> {
    return this.withKeyLock(`runs:${run.id}`, () => this.runs.upsert(run.id, run));
  }

  updateRunAtomically(
    id: string,
    updater: (current: Run | null) => Run | Promise<Run>,
  ): Promise<StoredRecord<Run>> {
    return this.withKeyLock(`runs:${id}`, async () => {
      const existing = await this.runs.get(id);
      const next = await updater(existing?.data ?? null);
      return this.runs.upsert(id, next);
    });
  }

  deleteRun(id: string): Promise<boolean> {
    return this.withKeyLock(`runs:${id}`, () => this.runs.remove(id));
  }

  subscribeRuns(listener: ChangeListener<Run>): () => void {
    return this.runs.subscribe(listener);
  }

  exportRuns(): Promise<PortableBundle<Run>> {
    return this.runs.exportBundle();
  }

  importRuns(bundle: PortableBundle<Run>, mode: "merge" | "replace" = "merge"): Promise<number> {
    return this.runs.importBundle(bundle, mode);
  }
}

export function createStorageRepository(deps?: StorageRepositoryDeps): StorageRepository {
  return new StorageRepository(deps);
}
