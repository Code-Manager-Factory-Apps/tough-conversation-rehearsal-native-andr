import {
  StorageError,
  type ChangeListener,
  type MigrationStep,
  type PortableBundle,
  type StorageAdapter,
  type StorageAdapterOptions,
  type StoredRecord,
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

const STORE_RECORDS = "records";
const STORE_META = "meta";
const INDEX_BY_NAMESPACE = "by_namespace";

interface StoredEntry<T> {
  compositeKey: string;
  namespace: string;
  id: string;
  updatedAt: string;
  data: T;
}

function makeCompositeKey(namespace: string, id: string): string {
  return `${namespace.length}:${namespace}:${id}`;
}

function toStoredRecord<T>(entry: StoredEntry<T>): StoredRecord<T> {
  return {
    id: entry.id,
    updatedAt: entry.updatedAt,
    data: entry.data,
  };
}

function requestToPromise<R>(request: IDBRequest<R>): Promise<R> {
  return new Promise<R>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export class IndexedDbStorageAdapter<T = Record<string, unknown>> implements StorageAdapter<T> {
  readonly tier = 1 as const;
  private readonly appId: string;
  private readonly namespace: string;
  private readonly schemaVersion: number;
  private readonly minSupportedSchemaVersion: number;
  private readonly dbVersion: number;
  private readonly dbName: string;
  private readonly validateData?: (data: unknown, id: string) => T;
  private readonly migrations?: ReadonlyArray<MigrationStep<unknown>>;
  private readonly idbFactory: IDBFactory;
  private readonly listeners = new Set<ChangeListener<T>>();
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(options: StorageAdapterOptions<T>) {
    this.appId = validateAppId(options.appId);
    this.namespace = validateNamespace(options.namespace ?? "records");
    this.schemaVersion = options.schemaVersion ?? 1;
    this.minSupportedSchemaVersion = options.minSupportedSchemaVersion ?? 1;
    this.dbVersion = options.dbVersion ?? 1;
    this.dbName = `cmf:${this.appId}`;
    this.validateData = options.validateData;
    this.migrations = options.migrations;

    const factory = options.idbFactory ?? globalThis.indexedDB;
    if (!factory) {
      throw new StorageError("STORAGE_UNAVAILABLE", "IndexedDB is not available in this environment");
    }
    this.idbFactory = factory;
  }

  private async openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.idbFactory.open(this.dbName, this.dbVersion);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_RECORDS)) {
          const store = db.createObjectStore(STORE_RECORDS, { keyPath: "compositeKey" });
          store.createIndex(INDEX_BY_NAMESPACE, "namespace", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        this.dbPromise = null;
        reject(
          new StorageError("STORAGE_UNAVAILABLE", "Failed to open IndexedDB database", {
            cause: request.error,
          }),
        );
      };
    });
    return this.dbPromise;
  }

  close(): void {
    if (!this.dbPromise) return;
    const pending = this.dbPromise;
    this.dbPromise = null;
    void pending.then((db) => db.close()).catch(() => undefined);
  }

  private async notifyListeners(): Promise<void> {
    if (this.listeners.size === 0) return;
    const snapshot = await this.list();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private mapError(err: unknown, fallbackMessage: string): StorageError {
    if (err instanceof StorageError) return err;
    if (isQuotaError(err)) {
      return new StorageError("QUOTA_EXCEEDED", "IndexedDB storage quota exceeded", { cause: err });
    }
    return new StorageError("BACKEND_ERROR", fallbackMessage, { cause: err });
  }

  async list(): Promise<StoredRecord<T>[]> {
    const db = await this.openDb();
    try {
      const tx = db.transaction(STORE_RECORDS, "readonly");
      const store = tx.objectStore(STORE_RECORDS);
      const index = store.index(INDEX_BY_NAMESPACE);
      const entries = (await requestToPromise(index.getAll(this.namespace))) as StoredEntry<T>[];
      await transactionDone(tx);
      return sortStoredRecords(entries.map(toStoredRecord));
    } catch (err) {
      throw this.mapError(err, "Failed to list IndexedDB records");
    }
  }

  async get(id: string): Promise<StoredRecord<T> | null> {
    const validId = validateRecordId(id);
    const db = await this.openDb();
    try {
      const tx = db.transaction(STORE_RECORDS, "readonly");
      const store = tx.objectStore(STORE_RECORDS);
      const entry = (await requestToPromise(
        store.get(makeCompositeKey(this.namespace, validId)),
      )) as StoredEntry<T> | undefined;
      await transactionDone(tx);
      return entry ? toStoredRecord(entry) : null;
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
    const entry: StoredEntry<T> = {
      compositeKey: makeCompositeKey(this.namespace, validId),
      namespace: this.namespace,
      id: validId,
      updatedAt,
      data: finalData,
    };

    const db = await this.openDb();
    try {
      const tx = db.transaction(STORE_RECORDS, "readwrite");
      const store = tx.objectStore(STORE_RECORDS);
      const done = transactionDone(tx);
      store.put(entry);
      await done;
    } catch (err) {
      throw this.mapError(err, `Failed to upsert record "${validId}"`);
    }

    await this.notifyListeners();
    return toStoredRecord(entry);
  }

  async remove(id: string): Promise<boolean> {
    const validId = validateRecordId(id);
    const key = makeCompositeKey(this.namespace, validId);
    const db = await this.openDb();
    let deleted = false;
    try {
      const tx = db.transaction(STORE_RECORDS, "readwrite");
      const store = tx.objectStore(STORE_RECORDS);
      const done = transactionDone(tx);
      const existing = await requestToPromise(store.get(key));
      if (existing !== undefined) {
        store.delete(key);
        deleted = true;
      }
      await done;
    } catch (err) {
      throw this.mapError(err, `Failed to remove record "${validId}"`);
    }

    if (deleted) {
      await this.notifyListeners();
    }
    return deleted;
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

    // Validate and migrate every record before opening any write transaction.
    const validatedRecords = validatePortableBundle<T>(bundle, {
      appId: this.appId,
      schemaVersion: this.schemaVersion,
      minSupportedSchemaVersion: this.minSupportedSchemaVersion,
      validateData: this.validateData,
      migrations: this.migrations,
    });

    const db = await this.openDb();
    let appliedCount = 0;

    try {
      const tx = db.transaction(STORE_RECORDS, "readwrite");
      const store = tx.objectStore(STORE_RECORDS);
      const index = store.index(INDEX_BY_NAMESPACE);
      const done = transactionDone(tx);

      const existingEntries = (await requestToPromise(index.getAll(this.namespace))) as StoredEntry<T>[];
      const existingById = new Map<string, StoredEntry<T>>();
      for (const entry of existingEntries) {
        existingById.set(entry.id, entry);
      }

      if (mode === "replace") {
        for (const entry of existingEntries) {
          store.delete(entry.compositeKey);
        }
        for (const rec of validatedRecords) {
          store.put({
            compositeKey: makeCompositeKey(this.namespace, rec.id),
            namespace: this.namespace,
            id: rec.id,
            updatedAt: rec.updatedAt,
            data: rec.data,
          });
          appliedCount += 1;
        }
      } else {
        for (const rec of validatedRecords) {
          const prev = existingById.get(rec.id);
          if (!prev || rec.updatedAt >= prev.updatedAt) {
            store.put({
              compositeKey: makeCompositeKey(this.namespace, rec.id),
              namespace: this.namespace,
              id: rec.id,
              updatedAt: rec.updatedAt,
              data: rec.data,
            });
            appliedCount += 1;
          }
        }
      }

      await done;
    } catch (err) {
      throw this.mapError(err, "Failed to import bundle into IndexedDB");
    }

    await this.notifyListeners();
    return appliedCount;
  }
}
