import type {
  ChangeListener,
  PortableBundle,
  StorageAdapter,
  StoredRecord,
} from "../contracts";

export type { ChangeListener, PortableBundle, StorageAdapter, StoredRecord };

export type StorageBackend = "auto" | "sqlite" | "indexeddb";

export type StorageErrorCode =
  | "INVALID_ID"
  | "INVALID_BUNDLE"
  | "INCOMPATIBLE_VERSION"
  | "VALIDATION_FAILED"
  | "QUOTA_EXCEEDED"
  | "STORAGE_UNAVAILABLE"
  | "BACKEND_ERROR";

export class StorageError extends Error {
  readonly code: StorageErrorCode;

  constructor(code: StorageErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StorageError";
    this.code = code;
  }
}

export type TauriInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export interface MigrationStep<T = unknown> {
  fromVersion: number;
  toVersion: number;
  migrate: (record: StoredRecord<unknown>) => StoredRecord<T>;
}

export interface StorageAdapterOptions<T = Record<string, unknown>> {
  appId: string;
  namespace?: string;
  schemaVersion?: number;
  minSupportedSchemaVersion?: number;
  dbVersion?: number;
  validateData?: (data: unknown, id: string) => T;
  migrations?: ReadonlyArray<MigrationStep<unknown>>;
  backend?: StorageBackend;
  idbFactory?: IDBFactory;
  invoke?: TauriInvoke;
}
