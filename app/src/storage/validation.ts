import type { Run, Scenario } from "../contracts";
import { StorageError, type MigrationStep, type StoredRecord } from "./types";

const MAX_ID_LENGTH = 256;
const MAX_NAMESPACE_LENGTH = 128;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validateAppId(appId: string): string {
  if (typeof appId !== "string" || appId.trim().length === 0 || appId.includes("\0")) {
    throw new StorageError("VALIDATION_FAILED", "appId must be a non-empty string without NUL bytes");
  }
  return appId;
}

export function validateNamespace(namespace: string): string {
  if (
    typeof namespace !== "string" ||
    namespace.trim().length === 0 ||
    namespace.length > MAX_NAMESPACE_LENGTH ||
    namespace.includes("\0")
  ) {
    throw new StorageError("VALIDATION_FAILED", "namespace must be a valid non-empty string");
  }
  return namespace;
}

export function validateRecordId(id: string): string {
  if (typeof id !== "string" || id.length === 0 || id.trim().length === 0) {
    throw new StorageError("INVALID_ID", "Record id must be a non-empty string");
  }
  if (id.length > MAX_ID_LENGTH) {
    throw new StorageError("INVALID_ID", `Record id exceeds maximum length of ${MAX_ID_LENGTH}`);
  }
  if (id.includes("\0")) {
    throw new StorageError("INVALID_ID", "Record id must not contain NUL bytes");
  }
  return id;
}

export function validateIsoTimestamp(timestamp: unknown, fieldName = "updatedAt"): string {
  if (typeof timestamp !== "string" || timestamp.trim().length === 0) {
    throw new StorageError("VALIDATION_FAILED", `${fieldName} must be an ISO-8601 timestamp string`);
  }
  const parsed = Date.parse(timestamp);
  if (Number.isNaN(parsed)) {
    throw new StorageError("VALIDATION_FAILED", `${fieldName} is not a valid ISO-8601 timestamp`);
  }
  return timestamp;
}

export function assertJsonSerializable<T>(value: T): T {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") {
    throw new StorageError("VALIDATION_FAILED", "Record data must be JSON-serializable");
  }
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      throw new StorageError("VALIDATION_FAILED", "Record data must be JSON-serializable");
    }
    return JSON.parse(serialized) as T;
  } catch (err) {
    if (err instanceof StorageError) throw err;
    throw new StorageError("VALIDATION_FAILED", "Record data is not JSON-serializable", { cause: err });
  }
}

export function sortStoredRecords<T>(records: Iterable<StoredRecord<T>>): StoredRecord<T>[] {
  return Array.from(records).sort((a, b) => {
    const byDate = b.updatedAt.localeCompare(a.updatedAt);
    if (byDate !== 0) return byDate;
    return a.id.localeCompare(b.id);
  });
}

export function migrateRecord<T>(
  record: StoredRecord<unknown>,
  fromVersion: number,
  targetVersion: number,
  migrations: ReadonlyArray<MigrationStep<unknown>> = [],
): StoredRecord<T> {
  if (fromVersion === targetVersion) {
    return record as StoredRecord<T>;
  }
  if (fromVersion > targetVersion) {
    throw new StorageError(
      "INCOMPATIBLE_VERSION",
      `Cannot downgrade record from schemaVersion ${fromVersion} to ${targetVersion}`,
    );
  }
  let currentVersion = fromVersion;
  let currentRecord: StoredRecord<unknown> = record;
  while (currentVersion < targetVersion) {
    const step = migrations.find((m) => m.fromVersion === currentVersion);
    if (!step || step.toVersion <= currentVersion || step.toVersion > targetVersion) {
      throw new StorageError(
        "INCOMPATIBLE_VERSION",
        `Missing migration step from schemaVersion ${currentVersion} toward ${targetVersion}`,
      );
    }
    currentRecord = step.migrate(currentRecord);
    currentVersion = step.toVersion;
  }
  return currentRecord as StoredRecord<T>;
}

export interface BundleValidationOptions<T> {
  appId: string;
  schemaVersion: number;
  minSupportedSchemaVersion?: number;
  validateData?: (data: unknown, id: string) => T;
  migrations?: ReadonlyArray<MigrationStep<unknown>>;
}

export function validatePortableBundle<T>(
  bundle: unknown,
  options: BundleValidationOptions<T>,
): StoredRecord<T>[] {
  if (!isPlainObject(bundle)) {
    throw new StorageError("INVALID_BUNDLE", "Portable bundle must be an object");
  }

  const version = bundle["schemaVersion"];
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new StorageError("INVALID_BUNDLE", "Bundle schemaVersion must be a positive integer");
  }

  const minVersion = options.minSupportedSchemaVersion ?? 1;
  if (version > options.schemaVersion || version < minVersion) {
    throw new StorageError(
      "INCOMPATIBLE_VERSION",
      `Bundle schemaVersion ${version} is incompatible with supported range [${minVersion}, ${options.schemaVersion}]`,
    );
  }

  const bundleAppId = bundle["appId"];
  if (typeof bundleAppId !== "string" || bundleAppId !== options.appId) {
    throw new StorageError(
      "INVALID_BUNDLE",
      `Bundle appId mismatch: expected "${options.appId}"`,
    );
  }

  validateIsoTimestamp(bundle["exportedAt"], "exportedAt");

  const rawRecords = bundle["records"];
  if (!Array.isArray(rawRecords)) {
    throw new StorageError("INVALID_BUNDLE", "Bundle records must be an array");
  }

  const deduped = new Map<string, StoredRecord<T>>();
  for (let i = 0; i < rawRecords.length; i += 1) {
    const entry = rawRecords[i];
    if (!isPlainObject(entry)) {
      throw new StorageError("INVALID_BUNDLE", `Record at index ${i} must be an object`);
    }
    const id = validateRecordId(entry["id"] as string);
    const updatedAt = validateIsoTimestamp(entry["updatedAt"], `records[${i}].updatedAt`);
    if (!("data" in entry)) {
      throw new StorageError("INVALID_BUNDLE", `Record "${id}" is missing data`);
    }
    const baseRecord: StoredRecord<unknown> = {
      id,
      updatedAt,
      data: assertJsonSerializable(entry["data"]),
    };
    const migrated = migrateRecord<T>(
      baseRecord,
      version,
      options.schemaVersion,
      options.migrations,
    );
    const validatedData = options.validateData
      ? options.validateData(migrated.data, id)
      : migrated.data;
    const finalRecord: StoredRecord<T> = {
      id: validateRecordId(migrated.id),
      updatedAt: validateIsoTimestamp(migrated.updatedAt, `records[${i}].updatedAt`),
      data: assertJsonSerializable(validatedData),
    };
    const existing = deduped.get(finalRecord.id);
    if (!existing || finalRecord.updatedAt >= existing.updatedAt) {
      deduped.set(finalRecord.id, finalRecord);
    }
  }

  return sortStoredRecords(deduped.values());
}

const VALID_PRESETS = new Set(["friendly", "neutral", "skeptical", "stubborn", "aggressive"]);
const VALID_RUN_STATUSES = new Set(["draft", "active", "completed", "abandoned"]);

function assertFiniteRange(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new StorageError("VALIDATION_FAILED", `${field} must be a number in [${min}, ${max}]`);
  }
  return value;
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new StorageError("VALIDATION_FAILED", `${field} must be a non-empty string`);
  }
  return value;
}

export function validateScenarioData(data: unknown, expectedId?: string): Scenario {
  if (!isPlainObject(data)) {
    throw new StorageError("VALIDATION_FAILED", "Scenario must be an object");
  }
  const id = validateRecordId(data["id"] as string);
  if (expectedId !== undefined && id !== expectedId) {
    throw new StorageError("VALIDATION_FAILED", `Scenario id "${id}" does not match record id "${expectedId}"`);
  }
  const revision = data["revision"];
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) {
    throw new StorageError("VALIDATION_FAILED", "Scenario revision must be a positive integer");
  }
  const persona = data["persona"];
  if (!isPlainObject(persona)) {
    throw new StorageError("VALIDATION_FAILED", "Scenario persona must be an object");
  }
  if (typeof persona["preset"] !== "string" || !VALID_PRESETS.has(persona["preset"])) {
    throw new StorageError("VALIDATION_FAILED", "Invalid scenario persona preset");
  }
  assertFiniteRange(persona["tone"], "persona.tone", 0, 100);
  assertFiniteRange(persona["stubbornness"], "persona.stubbornness", 0, 100);
  assertFiniteRange(persona["compromise"], "persona.compromise", 0, 100);
  assertFiniteRange(persona["chattiness"], "persona.chattiness", 0, 100);

  if (!Array.isArray(data["constraints"]) || !data["constraints"].every((c) => typeof c === "string")) {
    throw new StorageError("VALIDATION_FAILED", "Scenario constraints must be an array of strings");
  }

  assertNonEmptyString(data["topic"], "topic");
  assertNonEmptyString(data["counterpart"], "counterpart");
  assertNonEmptyString(data["role"], "role");
  assertNonEmptyString(data["goal"], "goal");
  validateIsoTimestamp(data["createdAt"], "createdAt");
  validateIsoTimestamp(data["updatedAt"], "updatedAt");

  return data as unknown as Scenario;
}

export function validateRunData(data: unknown, expectedId?: string): Run {
  if (!isPlainObject(data)) {
    throw new StorageError("VALIDATION_FAILED", "Run must be an object");
  }
  const id = validateRecordId(data["id"] as string);
  if (expectedId !== undefined && id !== expectedId) {
    throw new StorageError("VALIDATION_FAILED", `Run id "${id}" does not match record id "${expectedId}"`);
  }
  validateScenarioData(data["scenario"]);
  if (typeof data["seed"] !== "number" || !Number.isFinite(data["seed"])) {
    throw new StorageError("VALIDATION_FAILED", "Run seed must be a finite number");
  }
  assertNonEmptyString(data["engineVersion"], "engineVersion");
  if (typeof data["status"] !== "string" || !VALID_RUN_STATUSES.has(data["status"])) {
    throw new StorageError("VALIDATION_FAILED", "Invalid run status");
  }
  validateIsoTimestamp(data["createdAt"], "createdAt");
  validateIsoTimestamp(data["updatedAt"], "updatedAt");
  if (!Array.isArray(data["exchanges"])) {
    throw new StorageError("VALIDATION_FAILED", "Run exchanges must be an array");
  }
  return data as unknown as Run;
}

export function isQuotaError(err: unknown): boolean {
  if (err instanceof StorageError && err.code === "QUOTA_EXCEEDED") {
    return true;
  }
  if (typeof err === "object" && err !== null) {
    const maybeErr = err as { name?: unknown; code?: unknown; message?: unknown };
    if (
      maybeErr.name === "QuotaExceededError" ||
      maybeErr.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      maybeErr.code === 22 ||
      maybeErr.code === 1014
    ) {
      return true;
    }
    if (typeof maybeErr.message === "string" && /quota|disk full|sqlite_full|sqlite_toobig/i.test(maybeErr.message)) {
      return true;
    }
  }
  if (typeof err === "string" && /quota|disk full|sqlite_full|sqlite_toobig/i.test(err)) {
    return true;
  }
  return false;
}
