use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{params, Connection, ErrorCode, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

const MAX_NAMESPACE_LEN: usize = 128;
const MAX_ID_LEN: usize = 256;
const MAX_TIMESTAMP_LEN: usize = 64;
const DEFAULT_MAX_PAYLOAD_BYTES: usize = 2 * 1024 * 1024; // 2 MiB per record
const DEFAULT_MAX_TOTAL_BYTES: usize = 32 * 1024 * 1024; // 32 MiB local store cap

const MIGRATION_0001: &str = include_str!("../migrations/0001_init.sql");

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RawSqliteRecord {
    pub id: String,
    pub updated_at: String,
    pub payload: String,
}

#[derive(Debug, Clone, Copy)]
pub struct StorageQuotaConfig {
    pub max_payload_bytes: usize,
    pub max_total_bytes: usize,
}

impl Default for StorageQuotaConfig {
    fn default() -> Self {
        Self {
            max_payload_bytes: DEFAULT_MAX_PAYLOAD_BYTES,
            max_total_bytes: DEFAULT_MAX_TOTAL_BYTES,
        }
    }
}

pub struct StorageState {
    inner: Mutex<Option<StorageEngine>>,
    quota: StorageQuotaConfig,
}

impl Default for StorageState {
    fn default() -> Self {
        Self::new(StorageQuotaConfig::default())
    }
}

impl StorageState {
    pub fn new(quota: StorageQuotaConfig) -> Self {
        Self {
            inner: Mutex::new(None),
            quota,
        }
    }

    fn with_engine<F, R>(&self, app: &AppHandle, op: F) -> Result<R, String>
    where
        F: FnOnce(&mut StorageEngine) -> Result<R, String>,
    {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "BACKEND_ERROR: Storage mutex poisoned".to_string())?;
        if guard.is_none() {
            let dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("BACKEND_ERROR: Failed to resolve app data dir: {e}"))?;
            fs::create_dir_all(&dir)
                .map_err(|e| format!("BACKEND_ERROR: Failed to create app data dir: {e}"))?;
            let db_path = dir.join("tcr_storage.sqlite3");
            let engine = StorageEngine::open(&db_path, self.quota)?;
            *guard = Some(engine);
        }
        let engine = guard
            .as_mut()
            .ok_or_else(|| "BACKEND_ERROR: Storage engine unavailable".to_string())?;
        op(engine)
    }
}

pub struct StorageEngine {
    conn: Connection,
    quota: StorageQuotaConfig,
}

impl StorageEngine {
    pub fn open(path: &Path, quota: StorageQuotaConfig) -> Result<Self, String> {
        let conn = Connection::open(path).map_err(map_sqlite_err)?;
        configure_connection(&conn)?;
        run_migrations(&conn)?;
        Ok(Self { conn, quota })
    }

    pub fn open_in_memory(quota: StorageQuotaConfig) -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(map_sqlite_err)?;
        configure_connection(&conn)?;
        run_migrations(&conn)?;
        Ok(Self { conn, quota })
    }

    pub fn list(&self, namespace: &str) -> Result<Vec<RawSqliteRecord>, String> {
        validate_namespace(namespace)?;
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, updated_at, payload
                 FROM records
                 WHERE namespace = ?1
                 ORDER BY updated_at DESC, id ASC",
            )
            .map_err(map_sqlite_err)?;
        let rows = stmt
            .query_map(params![namespace], |row| {
                Ok(RawSqliteRecord {
                    id: row.get(0)?,
                    updated_at: row.get(1)?,
                    payload: row.get(2)?,
                })
            })
            .map_err(map_sqlite_err)?;

        let mut records = Vec::new();
        for row in rows {
            records.push(row.map_err(map_sqlite_err)?);
        }
        Ok(records)
    }

    pub fn get(&self, namespace: &str, id: &str) -> Result<Option<RawSqliteRecord>, String> {
        validate_namespace(namespace)?;
        validate_record_id(id)?;
        self.conn
            .query_row(
                "SELECT id, updated_at, payload
                 FROM records
                 WHERE namespace = ?1 AND id = ?2",
                params![namespace, id],
                |row| {
                    Ok(RawSqliteRecord {
                        id: row.get(0)?,
                        updated_at: row.get(1)?,
                        payload: row.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(map_sqlite_err)
    }

    pub fn upsert(
        &mut self,
        namespace: &str,
        id: &str,
        updated_at: &str,
        payload: &str,
    ) -> Result<RawSqliteRecord, String> {
        validate_namespace(namespace)?;
        validate_record_id(id)?;
        validate_timestamp(updated_at)?;
        validate_payload(payload, self.quota.max_payload_bytes)?;

        let tx = self.conn.transaction().map_err(map_sqlite_err)?;
        let existing_bytes: i64 = tx
            .query_row(
                "SELECT COALESCE(SUM(LENGTH(CAST(payload AS BLOB))), 0) FROM records",
                [],
                |row| row.get(0),
            )
            .map_err(map_sqlite_err)?;
        let prev_record_bytes: i64 = tx
            .query_row(
                "SELECT COALESCE(LENGTH(CAST(payload AS BLOB)), 0)
                 FROM records WHERE namespace = ?1 AND id = ?2",
                params![namespace, id],
                |row| row.get(0),
            )
            .optional()
            .map_err(map_sqlite_err)?
            .unwrap_or(0);

        let projected = (existing_bytes - prev_record_bytes).max(0) as usize + payload.len();
        if projected > self.quota.max_total_bytes {
            return Err("QUOTA_EXCEEDED: Local SQLite storage quota exceeded".to_string());
        }

        tx.execute(
            "INSERT INTO records (namespace, id, updated_at, payload)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(namespace, id) DO UPDATE SET
               updated_at = excluded.updated_at,
               payload = excluded.payload",
            params![namespace, id, updated_at, payload],
        )
        .map_err(map_sqlite_err)?;
        tx.commit().map_err(map_sqlite_err)?;

        Ok(RawSqliteRecord {
            id: id.to_string(),
            updated_at: updated_at.to_string(),
            payload: payload.to_string(),
        })
    }

    pub fn remove(&mut self, namespace: &str, id: &str) -> Result<bool, String> {
        validate_namespace(namespace)?;
        validate_record_id(id)?;
        let tx = self.conn.transaction().map_err(map_sqlite_err)?;
        let affected = tx
            .execute(
                "DELETE FROM records WHERE namespace = ?1 AND id = ?2",
                params![namespace, id],
            )
            .map_err(map_sqlite_err)?;
        tx.commit().map_err(map_sqlite_err)?;
        Ok(affected > 0)
    }

    pub fn import_bundle(
        &mut self,
        namespace: &str,
        mode: &str,
        records: &[RawSqliteRecord],
    ) -> Result<usize, String> {
        validate_namespace(namespace)?;
        if mode != "merge" && mode != "replace" {
            return Err(format!("VALIDATION_FAILED: Unsupported import mode '{mode}'"));
        }

        // Validate every record before starting any write transaction.
        for rec in records {
            validate_record_id(&rec.id)?;
            validate_timestamp(&rec.updated_at)?;
            validate_payload(&rec.payload, self.quota.max_payload_bytes)?;
        }

        let tx = self.conn.transaction().map_err(map_sqlite_err)?;

        if mode == "replace" {
            tx.execute("DELETE FROM records WHERE namespace = ?1", params![namespace])
                .map_err(map_sqlite_err)?;
        }

        let mut applied = 0usize;
        for rec in records {
            let should_write = if mode == "replace" {
                true
            } else {
                let existing_ts: Option<String> = tx
                    .query_row(
                        "SELECT updated_at FROM records WHERE namespace = ?1 AND id = ?2",
                        params![namespace, &rec.id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(map_sqlite_err)?;
                match existing_ts {
                    None => true,
                    Some(prev) => rec.updated_at >= prev,
                }
            };

            if should_write {
                tx.execute(
                    "INSERT INTO records (namespace, id, updated_at, payload)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(namespace, id) DO UPDATE SET
                       updated_at = excluded.updated_at,
                       payload = excluded.payload",
                    params![namespace, &rec.id, &rec.updated_at, &rec.payload],
                )
                .map_err(map_sqlite_err)?;
                applied += 1;
            }
        }

        let total_bytes: i64 = tx
            .query_row(
                "SELECT COALESCE(SUM(LENGTH(CAST(payload AS BLOB))), 0) FROM records",
                [],
                |row| row.get(0),
            )
            .map_err(map_sqlite_err)?;
        if total_bytes.max(0) as usize > self.quota.max_total_bytes {
            return Err("QUOTA_EXCEEDED: Bundle import exceeds local SQLite storage quota".to_string());
        }

        tx.commit().map_err(map_sqlite_err)?;
        Ok(applied)
    }
}

fn configure_connection(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;",
    )
    .map_err(map_sqlite_err)
}

pub fn run_migrations(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(MIGRATION_0001).map_err(map_sqlite_err)?;

    let already_applied: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = ?1)",
            params![1i64],
            |row| row.get(0),
        )
        .map_err(map_sqlite_err)?;

    if !already_applied {
        conn.execute(
            "INSERT INTO schema_migrations (version, name, applied_at)
             VALUES (?1, ?2, datetime('now'))",
            params![1i64, "0001_init"],
        )
        .map_err(map_sqlite_err)?;
    }
    Ok(())
}

fn map_sqlite_err(err: rusqlite::Error) -> String {
    if let Some(sqlite_err) = err.sqlite_error() {
        if sqlite_err.code == ErrorCode::DiskFull || sqlite_err.code == ErrorCode::TooBig {
            return format!("QUOTA_EXCEEDED: {err}");
        }
    }
    format!("BACKEND_ERROR: {err}")
}

fn validate_namespace(namespace: &str) -> Result<(), String> {
    if namespace.trim().is_empty() || namespace.len() > MAX_NAMESPACE_LEN || namespace.contains('\0') {
        return Err("VALIDATION_FAILED: Invalid storage namespace".to_string());
    }
    Ok(())
}

fn validate_record_id(id: &str) -> Result<(), String> {
    if id.trim().is_empty() || id.len() > MAX_ID_LEN || id.contains('\0') {
        return Err("INVALID_ID: Record id must be a non-empty string without NUL bytes".to_string());
    }
    Ok(())
}

fn validate_timestamp(ts: &str) -> Result<(), String> {
    if ts.trim().is_empty() || ts.len() > MAX_TIMESTAMP_LEN || ts.contains('\0') || !ts.contains('T') {
        return Err("VALIDATION_FAILED: Invalid ISO-8601 timestamp".to_string());
    }
    Ok(())
}

fn validate_payload(payload: &str, max_bytes: usize) -> Result<(), String> {
    if payload.len() > max_bytes {
        return Err("QUOTA_EXCEEDED: Record payload exceeds maximum size".to_string());
    }
    serde_json::from_str::<serde_json::Value>(payload)
        .map_err(|e| format!("VALIDATION_FAILED: Payload is not valid JSON: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn storage_init(
    app: AppHandle,
    state: State<'_, StorageState>,
    namespace: String,
) -> Result<(), String> {
    validate_namespace(&namespace)?;
    state.with_engine(&app, |_| Ok(()))
}

#[tauri::command]
pub fn storage_list(
    app: AppHandle,
    state: State<'_, StorageState>,
    namespace: String,
) -> Result<Vec<RawSqliteRecord>, String> {
    state.with_engine(&app, |engine| engine.list(&namespace))
}

#[tauri::command]
pub fn storage_get(
    app: AppHandle,
    state: State<'_, StorageState>,
    namespace: String,
    id: String,
) -> Result<Option<RawSqliteRecord>, String> {
    state.with_engine(&app, |engine| engine.get(&namespace, &id))
}

#[tauri::command]
pub fn storage_upsert(
    app: AppHandle,
    state: State<'_, StorageState>,
    namespace: String,
    id: String,
    updated_at: String,
    payload: String,
) -> Result<RawSqliteRecord, String> {
    state.with_engine(&app, |engine| engine.upsert(&namespace, &id, &updated_at, &payload))
}

#[tauri::command]
pub fn storage_remove(
    app: AppHandle,
    state: State<'_, StorageState>,
    namespace: String,
    id: String,
) -> Result<bool, String> {
    state.with_engine(&app, |engine| engine.remove(&namespace, &id))
}

#[tauri::command]
pub fn storage_import_bundle(
    app: AppHandle,
    state: State<'_, StorageState>,
    namespace: String,
    mode: String,
    records: Vec<RawSqliteRecord>,
) -> Result<usize, String> {
    state.with_engine(&app, |engine| engine.import_bundle(&namespace, &mode, &records))
}

pub fn database_path_in_dir(dir: &Path) -> PathBuf {
    dir.join("tcr_storage.sqlite3")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crud_and_migrations_work() {
        let mut engine = StorageEngine::open_in_memory(StorageQuotaConfig::default()).unwrap();
        engine
            .upsert("scenarios", "s1", "2026-12-27T01:00:00.000Z", r#"{"topic":"Raise"}"#)
            .unwrap();
        let fetched = engine.get("scenarios", "s1").unwrap().unwrap();
        assert_eq!(fetched.id, "s1");
        assert_eq!(engine.list("scenarios").unwrap().len(), 1);
        assert!(engine.remove("scenarios", "s1").unwrap());
        assert!(engine.get("scenarios", "s1").unwrap().is_none());
    }

    #[test]
    fn binds_adversarial_sql_parameters_safely() {
        let mut engine = StorageEngine::open_in_memory(StorageQuotaConfig::default()).unwrap();
        let adversarial_id = "id'; DROP TABLE records; -- \" \\ \n";
        let adversarial_payload = r#"{"text":"Robert'); DROP TABLE records;-- \u0000 ' \" \\"}"#;
        engine
            .upsert("scenarios", adversarial_id, "2026-12-27T01:00:00.000Z", adversarial_payload)
            .unwrap();
        let rec = engine.get("scenarios", adversarial_id).unwrap().unwrap();
        assert_eq!(rec.id, adversarial_id);
        assert_eq!(rec.payload, adversarial_payload);
    }

    #[test]
    fn rejects_invalid_bundle_and_quota_without_partial_writes() {
        let mut engine = StorageEngine::open_in_memory(StorageQuotaConfig {
            max_payload_bytes: 1024,
            max_total_bytes: 120,
        })
        .unwrap();
        engine
            .upsert("scenarios", "keep", "2026-12-27T01:00:00.000Z", r#"{"ok":true}"#)
            .unwrap();

        let oversized = vec![
            RawSqliteRecord {
                id: "r1".to_string(),
                updated_at: "2026-12-27T02:00:00.000Z".to_string(),
                payload: format!(r#"{{"pad":"{}"}}"#, "x".repeat(200)),
            },
        ];
        let err = engine.import_bundle("scenarios", "replace", &oversized).unwrap_err();
        assert!(err.starts_with("QUOTA_EXCEEDED:"));
        // Original record must still be intact after rollback.
        assert!(engine.get("scenarios", "keep").unwrap().is_some());
    }
}
