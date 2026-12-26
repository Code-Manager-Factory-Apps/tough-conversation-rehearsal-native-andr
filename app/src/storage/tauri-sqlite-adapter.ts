import {
  StorageError,
  type ChangeListener,
  type MigrationStep,
  type PortableBundle,
  type StorageAdapter,
  type StorageAdapterOptions,
  type StoredRecord,
  type TauriInvoke,
} from "./types";
import {
  assertJsonSerializable,
  isQuotaError,
  sortStoredRecords,
  validateAppId,
  validateNamespace,
  validatePortableBundle,
  validateRecordId,
} from "./validation";

interface RawSqliteRecord {
  id: string;
  updatedAt: string;
  payload: string;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function resolveDefaultInvoke(): TauriInvoke | null {
  if (!isTauriRuntime()) {
    return null;
  }
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: TauriInvoke } })
    .__TAURI_INTERNALS__;
  return typeof internals?.invoke === "function" ? internals.invoke : null;
}

export class TauriSqliteStorageAdapter<T = Record<string, unknown>> implements StorageAdapter<T> {
  readonly tier = 1 as const;
  private readonly appId: string;
  private readonly namespace: string;
  private readonly schemaVersion: number;
  private readonly minSupportedSchemaVersion: number;
  private readonly validateData?: (data: unknown, id: string) => T;
  private readonly migrations?: ReadonlyArray<MigrationStep<unknown>>;
  private readonly invoke: TauriInvoke;
  private readonly listeners = new Set<ChangeListener<T>>();
  private initPromise: Promise<void> | null = null;

  constructor(options: StorageAdapterOptions<T>) {
    this.appId = validateAppId(options.appId);
    this.namespace = validateNamespace(options.namespace ?? "records");
    this.schemaVersion = options.schemaVersion ?? 1;
    this.minSupportedSchemaVersion = options.minSupportedSchemaVersion ?? 1;
    this.validateData = options.validateData;
    this.migrations = options.migrations;

    const invoker = options.invoke ?? resolveDefaultInvoke();
    if (!invoker) {
      throw new StorageError(
        "STORAGE_UNAVAILABLE",
        "Tauri SQLite runtime is not available in this environment",
      );
    }
    this.invoke = invoker;
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.invoke("storage_init", {
        appId: this.appId,
        namespace: this.namespace,
      })
        .then(() => undefined)
        .catch((err) => {
          this.initPromise = null;
          throw this.mapError(err, "Failed to initialize SQLite storage");
        });
    }
    return this.initPromise;
  }

  private mapError(err: unknown, fallbackMessage: string): StorageError {
    if (err instanceof StorageError) return err;
    if (isQuotaError(err)) {
      return new StorageError("QUOTA_EXCEEDED", "SQLite storage quota exceeded", { cause: err });
    }
    const msg = typeof err === "string"
      ? err
      : err instanceof Error
        ? err.message
        : fallbackMessage;
    if (msg.startsWith("INVALID_ID:")) {
      return new StorageError("INVALID_ID", msg, { cause: err });
    }
    if (msg.startsWith("VALIDATION_FAILED:")) {
      return new StorageError("VALIDATION_FAILED", msg, { cause: err });
    }
    if (msg.startsWith("QUOTA_EXCEEDED:")) {
      return new StorageError("QUOTA_EXCEEDED", msg, { cause: err });
    }
    return new StorageError("BACKEND_ERROR", msg || fallbackMessage, { cause: err });
  }

  private deserializeRecord(raw: RawSqliteRecord): StoredRecord<T> {
    try {
      const parsed = JSON.parse(raw.payload) as T;
      return {
        id: raw.id,
        updatedAt: raw.updatedAt,
        data: parsed,
      };
    } catch (err) {
      throw new StorageError("VALIDATION_FAILED", `Corrupt JSON payload for record "${raw.id}"`, {
        cause: err,
      });
    }
  }

  private async notifyListeners(): Promise<void> {
    if (this.listeners.size === 0) return;
    const snapshot = await this.list();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  async list(): Promise<StoredRecord<T>[]> {
    await this.ensureInitialized();
    try {
      const rows = (await this.invoke("storage_list", {
        namespace: this.namespace,
      })) as RawSqliteRecord[];
      return sortStoredRecords(rows.map((row) => this.deserializeRecord(row)));
    } catch (err) {
      throw this.mapError(err, "Failed to list SQLite records");
    }
  }

  async get(id: string): Promise<StoredRecord<T> | null> {
    const validId = validateRecordId(id);
    await this.ensureInitialized();
    try {
      const row = (await this.invoke("storage_get", {
        namespace: this.namespace,
        id: validId,
      })) as RawSqliteRecord | null;
      return row ? this.deserializeRecord(row) : null;
    } catch (err) {
      throw this.mapError(err, `Failed to get record "${validId}"`);
    }
  }

  async upsert(id: string, data: T): Promise<StoredRecord<T>> {
    const validId = validateRecordId(id);
    const serialized = assertJsonSerializable(data);
    const validated = this.validateData ? this.validateData(serialized, validId) : serialized;
    const finalData = assertJsonSerializable(validated);
    const updatedAt = new Date().toISOString();
    const payload = JSON.stringify(finalData);

    await this.ensureInitialized();
    try {
      const saved = (await this.invoke("storage_upsert", {
        namespace: this.namespace,
        id: validId,
        updatedAt,
        payload,
      })) as RawSqliteRecord;
      const record = this.deserializeRecord(saved);
      await this.notifyListeners();
      return record;
    } catch (err) {
      throw this.mapError(err, `Failed to upsert record "${validId}"`);
    }
  }

  async remove(id: string): Promise<boolean> {
    const validId = validateRecordId(id);
    await this.ensureInitialized();
    try {
      const deleted = (await this.invoke("storage_remove", {
        namespace: this.namespace,
        id: validId,
      })) as boolean;
      if (deleted) {
        await this.notifyListeners();
      }
      return deleted;
    } catch (err) {
      throw this.mapError(err, `Failed to remove record "${validId}"`);
    }
  }

  subscribe(listener: ChangeListener<T>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async exportBundle(): Promise<PortableBundle<T>> {
    return {
      schemaVersion: this.schemaVersion,
      appId: this.appId,
      exportedAt: new Date().toISOString(),
      records: await this.list(),
    };
  }

  async importBundle(bundle: PortableBundle<T>, mode: "merge" | "replace" = "merge"): Promise<number> {
    if (mode !== "merge" && mode !== "replace") {
      throw new StorageError("INVALID_BUNDLE", `Unsupported import mode "${String(mode)}"`);
    }

    const validatedRecords = validatePortableBundle<T>(bundle, {
      appId: this.appId,
      schemaVersion: this.schemaVersion,
      minSupportedSchemaVersion: this.minSupportedSchemaVersion,
      validateData: this.validateData,
      migrations: this.migrations,
    });

    const recordsPayload: RawSqliteRecord[] = validatedRecords.map((rec) => ({
      id: rec.id,
      updatedAt: rec.updatedAt,
      payload: JSON.stringify(rec.data),
    }));

    await this.ensureInitialized();
    try {
      const applied = (await this.invoke("storage_import_bundle", {
        namespace: this.namespace,
        mode,
        records: recordsPayload,
      })) as number;
      await this.notifyListeners();
      return applied;
    } catch (err) {
      throw this.mapError(err, "Failed to import bundle into SQLite");
    }
  }
}
