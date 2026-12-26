export {
  StorageError,
  type ChangeListener,
  type MigrationStep,
  type PortableBundle,
  type StorageAdapter,
  type StorageAdapterOptions,
  type StorageBackend,
  type StorageErrorCode,
  type StoredRecord,
  type TauriInvoke,
} from "./types";

export {
  assertJsonSerializable,
  isQuotaError,
  migrateRecord,
  sortStoredRecords,
  validateAppId,
  validateIsoTimestamp,
  validateNamespace,
  validatePortableBundle,
  validateRecordId,
  validateRunData,
  validateScenarioData,
  type BundleValidationOptions,
} from "./validation";

export { IndexedDbStorageAdapter } from "./indexeddb-adapter";
export { isTauriRuntime, TauriSqliteStorageAdapter } from "./tauri-sqlite-adapter";
export { createStorageAdapter, resolveStorageBackend } from "./factory";
export {
  createStorageRepository,
  DEFAULT_APP_ID,
  StorageRepository,
  type StorageRepositoryDeps,
} from "./repository";
