import { IndexedDbStorageAdapter } from "./indexeddb-adapter";
import { isTauriRuntime, TauriSqliteStorageAdapter } from "./tauri-sqlite-adapter";
import type { StorageAdapter, StorageAdapterOptions } from "./types";

export { isTauriRuntime };

export function resolveStorageBackend(options?: Pick<StorageAdapterOptions<unknown>, "backend" | "invoke">): "sqlite" | "indexeddb" {
  const requested = options?.backend ?? "auto";
  if (requested === "sqlite") return "sqlite";
  if (requested === "indexeddb") return "indexeddb";
  if (options?.invoke || isTauriRuntime()) {
    return "sqlite";
  }
  return "indexeddb";
}

export function createStorageAdapter<T = Record<string, unknown>>(
  options: StorageAdapterOptions<T>,
): StorageAdapter<T> {
  const backend = resolveStorageBackend(options);
  if (backend === "sqlite") {
    return new TauriSqliteStorageAdapter<T>(options);
  }
  return new IndexedDbStorageAdapter<T>(options);
}
