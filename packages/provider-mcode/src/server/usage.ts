// oxlint-disable-next-line effecttsgo/node-builtin-import -- Type-only BigIntStats for nanosecond SQLite stat timestamps.
import type * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Uses nanosecond stat timestamps and symlink-following/lstat checks for reliable SQLite snapshot caching.
import * as NodeFSP from "node:fs/promises";
import {
  tokenCount,
  totalTokens,
  type ProviderUsageReader,
  type ProviderUsageScan,
  type UsageRecord,
} from "@t3tools/provider-core/server/usage";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as HostProcess from "@t3tools/shared/HostProcess";

import type { McodeSettings } from "../settings.ts";
import {
  buildMcodeAcpArgs,
  MCODE_PROFILE_OVERRIDE_ENV_KEYS,
  resolveCanonicalMcodePath,
  resolveMcodeDataDir,
} from "./paths.ts";

const MCODE_CACHE_FILE_NAME = "usage-mcode-cache-v1.json";
const MCODE_CACHE_VERSION = 1 as const;
const PERSIST_DEBOUNCE_MS = 2_000;
const MCODE_MODEL_PREFIX = "minimax/";

interface McodeUsageReadResult {
  readonly files: NonNullable<ProviderUsageScan["files"]>;
  readonly missing: boolean;
  readonly error: boolean;
}

interface CachedMcodeDbSnapshot {
  readonly fullStamp: string;
  readonly coveredSinceMs: number;
  readonly missingTables: boolean;
  readonly records: readonly UsageRecord[];
  readonly sessionTitles: ReadonlyMap<string, string>;
}

type ScannedMcodeFile = NonNullable<ProviderUsageScan["files"]>[number];

interface CachedMcodeRootScan {
  readonly scannedAtMs: number;
  readonly coveredSinceMs: number;
  readonly files: readonly ScannedMcodeFile[];
  readonly missing: boolean;
  readonly error: boolean;
}

type SerializedMcodeRecord = readonly [
  timestampMs: number,
  model: string,
  sessionId: string,
  uncachedInputTokens: number,
  cachedInputTokens: number,
  cacheCreationTokens: number,
  outputTokens: number,
  reasoningTokens: number,
  reportedCostUsd: number | null,
  dedupeKey: string | null,
  cwd: string,
];

interface PersistedMcodeDbEntry {
  readonly fullStamp: string;
  readonly coveredSinceMs: number;
  readonly missingTables: boolean;
  readonly records: readonly SerializedMcodeRecord[];
  readonly sessionTitles?: Readonly<Record<string, string>>;
}

interface PersistedMcodeCache {
  readonly v: typeof MCODE_CACHE_VERSION;
  readonly databases: Readonly<Record<string, PersistedMcodeDbEntry>>;
}

const JsonUnknownCodec = Schema.fromJsonString(Schema.Unknown as unknown as Schema.Codec<unknown>);
const decodeCacheJson = Schema.decodeUnknownEffect(JsonUnknownCodec);
const encodeCacheJson = Schema.encodeUnknownEffect(JsonUnknownCodec);

// Whole-DB snapshot cache keyed by database file path; skips reopening SQLite when main+WAL are untouched.
const dbSnapshotCache = new Map<string, CachedMcodeDbSnapshot>();
// Recent root scans keyed by canonical data dir, reused within `maxStaleMs` or `fromMemory`.
const rootScanCache = new Map<string, CachedMcodeRootScan>();
const loadedStateDirs = new Set<string>();
const persistStateByDir = new Map<
  string,
  {
    dirty: boolean;
    lock: Semaphore.Semaphore;
    debounceFiber: Fiber.Fiber<void> | undefined;
    pendingPersists: Set<Fiber.Fiber<void>>;
    write: Effect.Effect<void> | undefined;
  }
>();
// Prevents duplicate concurrent SQLite scans of the same runtime database.
const scanLock = Semaphore.makeUnsafe(1);

function nonEmptyText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function mcodeRateModel(model: string): string | undefined {
  if (!model.toLowerCase().startsWith(MCODE_MODEL_PREFIX)) return undefined;
  const bare = model.slice(MCODE_MODEL_PREFIX.length).trim();
  return bare.length > 0 ? bare : undefined;
}

function parseMcodeTokenUsageRow(
  row: {
    readonly id: unknown;
    readonly session_id: unknown;
    readonly model: unknown;
    readonly ts: unknown;
    readonly input_tokens: unknown;
    readonly output_tokens: unknown;
    readonly reasoning_tokens: unknown;
    readonly cache_read_tokens: unknown;
    readonly cache_write_tokens: unknown;
    readonly cost_usd: unknown;
  },
  dbIdentity: string,
  session?: { readonly cwd: string; readonly title: string },
): UsageRecord | null {
  const timestampMs =
    typeof row.ts === "number" && Number.isFinite(row.ts) && row.ts > 0 ? Math.trunc(row.ts) : null;
  const sessionId = nonEmptyText(row.session_id);
  if (timestampMs === null || sessionId.length === 0) return null;

  const reasoningTokens = tokenCount(row.reasoning_tokens);
  const outputTokens = Math.max(tokenCount(row.output_tokens), reasoningTokens);
  // In MiniMax Code `local_runtime_token_usage`, `input_tokens` already excludes cache read/write.
  const totals = {
    uncachedInputTokens: tokenCount(row.input_tokens),
    cachedInputTokens: tokenCount(row.cache_read_tokens),
    cacheCreationTokens: tokenCount(row.cache_write_tokens),
    outputTokens,
    reasoningTokens,
  };
  if (totalTokens(totals) === 0) return null;

  const model = nonEmptyText(row.model) || "unknown";
  const rateModel = mcodeRateModel(model);
  const rowId =
    typeof row.id === "number" && Number.isInteger(row.id) && row.id > 0 ? String(row.id) : null;
  // MiniMax Code writes 0.0 for managed OAuth subscription usage; fall back to rate-table pricing.
  const reportedCostUsd =
    typeof row.cost_usd === "number" && Number.isFinite(row.cost_usd) && row.cost_usd > 0
      ? row.cost_usd
      : null;
  const cwd = session?.cwd ?? "";

  return {
    provider: "mcode",
    timestampMs,
    model,
    ...(rateModel === undefined ? {} : { rateModel }),
    sessionId,
    ...(cwd.length > 0 ? { cwd } : {}),
    totals,
    reportedCostUsd,
    speed: "standard",
    // Scope autoincrement row IDs to the physical database identity so two independent profile DBs
    // with overlapping row IDs never collapse, while symlink aliases of the same DB still dedupe.
    dedupeKey: rowId === null ? null : `mcode:${dbIdentity}:${rowId}`,
  };
}

function serializeRecord(record: UsageRecord): SerializedMcodeRecord {
  return [
    record.timestampMs,
    record.model,
    record.sessionId,
    record.totals.uncachedInputTokens,
    record.totals.cachedInputTokens,
    record.totals.cacheCreationTokens,
    record.totals.outputTokens,
    record.totals.reasoningTokens,
    record.reportedCostUsd,
    record.dedupeKey,
    record.cwd ?? "",
  ];
}

function deserializeRecord(entry: unknown): UsageRecord | null {
  if (!Array.isArray(entry) || entry.length < 11) return null;
  const [
    timestampMs,
    model,
    sessionId,
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
    reportedCostUsd,
    dedupeKey,
    cwd,
  ] = entry;
  if (
    typeof timestampMs !== "number" ||
    !Number.isFinite(timestampMs) ||
    typeof model !== "string" ||
    model.length === 0 ||
    typeof sessionId !== "string" ||
    sessionId.length === 0 ||
    typeof uncachedInputTokens !== "number" ||
    typeof cachedInputTokens !== "number" ||
    typeof cacheCreationTokens !== "number" ||
    typeof outputTokens !== "number" ||
    typeof reasoningTokens !== "number" ||
    (reportedCostUsd !== null && typeof reportedCostUsd !== "number") ||
    (dedupeKey !== null && typeof dedupeKey !== "string") ||
    typeof cwd !== "string"
  ) {
    return null;
  }
  const rateModel = mcodeRateModel(model);
  return {
    provider: "mcode",
    timestampMs,
    model,
    ...(rateModel === undefined ? {} : { rateModel }),
    sessionId,
    ...(cwd.length > 0 ? { cwd } : {}),
    totals: {
      uncachedInputTokens,
      cachedInputTokens,
      cacheCreationTokens,
      outputTokens,
      reasoningTokens,
    },
    reportedCostUsd,
    speed: "standard",
    dedupeKey,
  };
}

function deserializeSessionTitles(value: unknown): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  if (typeof value !== "object" || value === null || Array.isArray(value)) return titles;
  for (const [sessionId, title] of Object.entries(value as Record<string, unknown>)) {
    if (sessionId.length > 0 && typeof title === "string" && title.trim().length > 0) {
      titles.set(sessionId, title.trim());
    }
  }
  return titles;
}

function getPersistState(stateDir: string) {
  let state = persistStateByDir.get(stateDir);
  if (state === undefined) {
    state = {
      dirty: false,
      lock: Semaphore.makeUnsafe(1),
      debounceFiber: undefined,
      pendingPersists: new Set(),
      write: undefined,
    };
    persistStateByDir.set(stateDir, state);
  }
  return state;
}

const loadDiskCacheForStateDir = Effect.fn("mcodeUsage.loadDiskCache")(function* (
  stateDir: string,
) {
  if (loadedStateDirs.has(stateDir)) return;
  loadedStateDirs.add(stateDir);
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, MCODE_CACHE_FILE_NAME);
  const raw = yield* fileSystem.readFileString(filePath).pipe(Effect.orElseSucceed(() => null));
  if (raw === null) return;
  const decoded = yield* decodeCacheJson(raw).pipe(Effect.option);
  if (Option.isNone(decoded)) return;
  const parsed = decoded.value;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
  const root = parsed as Record<string, unknown>;
  if (root.v !== MCODE_CACHE_VERSION) return;
  const databases = root.databases;
  if (typeof databases !== "object" || databases === null || Array.isArray(databases)) return;
  for (const [dbPath, rawEntry] of Object.entries(databases as Record<string, unknown>)) {
    if (dbSnapshotCache.has(dbPath)) continue;
    if (typeof rawEntry !== "object" || rawEntry === null || Array.isArray(rawEntry)) continue;
    const entry = rawEntry as Record<string, unknown>;
    if (
      typeof entry.fullStamp !== "string" ||
      typeof entry.coveredSinceMs !== "number" ||
      !Number.isFinite(entry.coveredSinceMs) ||
      typeof entry.missingTables !== "boolean" ||
      !Array.isArray(entry.records)
    ) {
      continue;
    }
    const records: UsageRecord[] = [];
    for (const item of entry.records) {
      const record = deserializeRecord(item);
      if (record !== null) records.push(record);
    }
    dbSnapshotCache.set(dbPath, {
      fullStamp: entry.fullStamp,
      coveredSinceMs: entry.coveredSinceMs,
      missingTables: entry.missingTables,
      records,
      sessionTitles: deserializeSessionTitles(entry.sessionTitles),
    });
  }
});

const writeDiskCacheForStateDir = Effect.fn("mcodeUsage.writeDiskCache")(function* (
  stateDir: string,
  retentionCutoffMs: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const databases: Record<string, PersistedMcodeDbEntry> = {};
  for (const [dbPath, snapshot] of dbSnapshotCache) {
    const keptRecords = snapshot.records.filter(
      (record) => record.timestampMs >= retentionCutoffMs,
    );
    const keptSessions = new Set(keptRecords.map((record) => record.sessionId));
    const sessionTitles: Record<string, string> = {};
    for (const [sessionId, title] of snapshot.sessionTitles) {
      if (keptSessions.has(sessionId)) sessionTitles[sessionId] = title;
    }
    databases[dbPath] = {
      fullStamp: snapshot.fullStamp,
      coveredSinceMs: Math.max(snapshot.coveredSinceMs, retentionCutoffMs),
      missingTables: snapshot.missingTables,
      records: keptRecords.map(serializeRecord),
      ...(Object.keys(sessionTitles).length > 0 ? { sessionTitles } : {}),
    };
  }
  const payload: PersistedMcodeCache = {
    v: MCODE_CACHE_VERSION,
    databases,
  };
  const encoded = yield* encodeCacheJson(payload).pipe(Effect.option);
  if (Option.isNone(encoded)) return;
  yield* writeFileStringAtomically({
    filePath: path.join(stateDir, MCODE_CACHE_FILE_NAME),
    contents: encoded.value,
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
    Effect.ignore,
  );
});

const schedulePersistForStateDir = Effect.fn("mcodeUsage.schedulePersist")(function* (
  stateDir: string,
  retentionCutoffMs: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const state = getPersistState(stateDir);
  state.dirty = true;
  const flush = state.lock.withPermits(1)(
    Effect.gen(function* () {
      if (!state.dirty) return;
      state.dirty = false;
      yield* writeDiskCacheForStateDir(stateDir, retentionCutoffMs).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
    }),
  );
  state.write = flush;
  if (state.debounceFiber !== undefined) return;
  const fiber = yield* Effect.forkDetach(
    Effect.sleep(Duration.millis(PERSIST_DEBOUNCE_MS)).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          state.debounceFiber = undefined;
          return state.write ?? Effect.void;
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (state.debounceFiber === fiber) state.debounceFiber = undefined;
          state.pendingPersists.delete(fiber);
        }),
      ),
    ),
  );
  state.debounceFiber = fiber;
  state.pendingPersists.add(fiber);
});

export const awaitMcodeUsageCachePersisted = Effect.fn("mcodeUsage.awaitPersisted")(function* (
  stateDir: string,
) {
  const state = persistStateByDir.get(stateDir);
  if (state === undefined) return;
  const debounce = state.debounceFiber;
  state.debounceFiber = undefined;
  if (debounce !== undefined) {
    yield* Fiber.interrupt(debounce);
    state.pendingPersists.delete(debounce);
  }
  const pending = [...state.pendingPersists];
  if (pending.length > 0) {
    yield* Effect.forEach(pending, (fiber) => Fiber.await(fiber), { discard: true });
  }
  if (state.dirty && state.write !== undefined) {
    yield* state.write;
  }
});

type StatFileResult =
  | { readonly kind: "file"; readonly stat: NodeFS.BigIntStats }
  | { readonly kind: "missing" }
  | { readonly kind: "error" };

const statFollowingSymlink = Effect.fn("mcodeUsage.statFollowingSymlink")(function* (
  filePath: string,
): Effect.fn.Return<StatFileResult> {
  return yield* Effect.promise(async (): Promise<StatFileResult> => {
    try {
      const stat = await NodeFSP.stat(filePath, { bigint: true });
      return stat.isFile() ? { kind: "file", stat } : { kind: "error" };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") {
        // Distinguish broken symlinks from truly absent files so dangling links fail closed.
        try {
          await NodeFSP.lstat(filePath);
          return { kind: "error" };
        } catch (lstatError) {
          return (lstatError as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
            ? { kind: "missing" }
            : { kind: "error" };
        }
      }
      if (code === "ENOTDIR") return { kind: "missing" };
      return { kind: "error" };
    }
  });
});

function formatBigIntStamp(stat: NodeFS.BigIntStats | null): string {
  return stat === null ? "none" : `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

function toImmutableSqliteUri(filePath: string, platform: NodeJS.Platform): string {
  const normalized = platform === "win32" ? filePath.replaceAll("\\", "/") : filePath;
  const prefixed = normalized.startsWith("/") ? normalized : `/${normalized}`;
  const encoded = prefixed
    .split("/")
    .map((segment, index) =>
      platform === "win32" && index === 1 && /^[A-Za-z]:$/.test(segment)
        ? segment
        : encodeURIComponent(segment),
    )
    .join("/");
  return `file://${encoded}?mode=ro&immutable=1`;
}

const readMcodeUsageUnlocked = Effect.fn("mcodeUsage.readUnlocked")(function* (
  root: string,
  sinceMs: number,
  retentionCutoffMs: number,
  options?: { readonly stateDir?: string },
): Effect.fn.Return<McodeUsageReadResult, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const dbPath = path.join(root, "v2", "sqlite", "runtime-state.sqlite");
  const mainStat = yield* statFollowingSymlink(dbPath);
  if (mainStat.kind === "missing") {
    const deleted = dbSnapshotCache.delete(dbPath);
    if (deleted && options?.stateDir !== undefined) {
      yield* schedulePersistForStateDir(options.stateDir, retentionCutoffMs);
    }
    const scannedAtMs = yield* Clock.currentTimeMillis;
    rootScanCache.set(root, {
      scannedAtMs,
      coveredSinceMs: sinceMs,
      files: [],
      missing: true,
      error: false,
    });
    return { files: [], missing: true, error: false };
  }
  const sliceSnapshot = (snapshot: CachedMcodeDbSnapshot): ScannedMcodeFile => {
    const records = snapshot.records.filter((record) => record.timestampMs >= sinceMs);
    const activeSessions = new Set(records.map((record) => record.sessionId));
    const sessionTitles = new Map<string, string>();
    for (const [sessionId, title] of snapshot.sessionTitles) {
      if (activeSessions.has(sessionId)) sessionTitles.set(sessionId, title);
    }
    return { path: dbPath, records, sessionTitles };
  };

  if (mainStat.kind === "error") {
    const previous = dbSnapshotCache.get(dbPath);
    const files =
      previous !== undefined && !previous.missingTables && previous.coveredSinceMs <= sinceMs
        ? [sliceSnapshot(previous)]
        : [];
    const scannedAtMs = yield* Clock.currentTimeMillis;
    rootScanCache.set(root, {
      scannedAtMs,
      coveredSinceMs: sinceMs,
      files,
      missing: false,
      error: true,
    });
    return { files, missing: false, error: true };
  }

  // Resolve the physical DB path before locating its `-wal` sidecar so symlinked DB files
  // track WAL-only commits beside the real database rather than the symlink directory.
  const fileSystem = yield* FileSystem.FileSystem;
  const hostPlatform = yield* HostProcess.Platform;
  const realDbPath = yield* fileSystem.realPath(dbPath).pipe(Effect.orElseSucceed(() => dbPath));
  const walStat = yield* statFollowingSymlink(`${realDbPath}-wal`);
  if (walStat.kind === "error") {
    const previous = dbSnapshotCache.get(dbPath);
    const files =
      previous !== undefined && !previous.missingTables && previous.coveredSinceMs <= sinceMs
        ? [sliceSnapshot(previous)]
        : [];
    const scannedAtMs = yield* Clock.currentTimeMillis;
    rootScanCache.set(root, {
      scannedAtMs,
      coveredSinceMs: sinceMs,
      files,
      missing: false,
      error: true,
    });
    return { files, missing: false, error: true };
  }
  const identity = `${mainStat.stat.dev}:${mainStat.stat.ino}:${mainStat.stat.birthtimeNs}`;
  const fullStamp = `${identity}/${formatBigIntStamp(mainStat.stat)}/${formatBigIntStamp(
    walStat.kind === "file" ? walStat.stat : null,
  )}`;

  const cachedSnapshot = dbSnapshotCache.get(dbPath);
  if (
    cachedSnapshot !== undefined &&
    cachedSnapshot.fullStamp === fullStamp &&
    cachedSnapshot.coveredSinceMs <= sinceMs
  ) {
    const files: ScannedMcodeFile[] = [sliceSnapshot(cachedSnapshot)];
    const scannedAtMs = yield* Clock.currentTimeMillis;
    rootScanCache.set(root, {
      scannedAtMs,
      coveredSinceMs: sinceMs,
      files,
      missing: false,
      error: cachedSnapshot.missingTables,
    });
    return { files, missing: false, error: cachedSnapshot.missingTables };
  }

  const readSinceMs = Math.min(sinceMs, retentionCutoffMs);
  const dbRecords: UsageRecord[] = [];
  const dbTitles = new Map<string, string>();
  let missingTables = false;
  let sqlFailed = false;

  const queryDatabase = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Fail promptly on live-writer locks instead of stalling the server.
    yield* sql.unsafe("PRAGMA busy_timeout = 100");
    const tables = new Set(
      (yield* sql.unsafe<{ readonly name: unknown }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      )).map((row) => row.name),
    );
    if (!tables.has("local_runtime_token_usage")) {
      missingTables = true;
      return;
    }

    const columnsOf = (table: string) =>
      sql
        .unsafe<{ readonly name: unknown }>(`PRAGMA table_info(${table})`)
        .pipe(Effect.map((rows) => new Set(rows.map((row) => row.name))));

    const sessions = new Map<string, { readonly cwd: string; readonly title: string }>();
    if (tables.has("local_runtime_sessions")) {
      const sessionColumns = yield* columnsOf("local_runtime_sessions");
      if (sessionColumns.has("session_id")) {
        const workspaceExpr = sessionColumns.has("workspace_dir") ? "workspace_dir" : "NULL";
        const projectWorkspaceExpr = sessionColumns.has("project_workspace_dir")
          ? "project_workspace_dir"
          : "NULL";
        const titleExpr = sessionColumns.has("title") ? "title" : "NULL";
        const sessionRows = yield* sql.unsafe<{
          readonly session_id: unknown;
          readonly workspace_dir: unknown;
          readonly project_workspace_dir: unknown;
          readonly title: unknown;
        }>(
          `SELECT session_id, ${workspaceExpr} AS workspace_dir, ${projectWorkspaceExpr} AS project_workspace_dir, ${titleExpr} AS title FROM local_runtime_sessions`,
        );
        for (const row of sessionRows) {
          const sessionId = nonEmptyText(row.session_id);
          if (sessionId.length === 0) continue;
          const cwd = nonEmptyText(row.project_workspace_dir) || nonEmptyText(row.workspace_dir);
          const title = nonEmptyText(row.title);
          sessions.set(sessionId, { cwd, title });
        }
      }
    }

    const usageColumns = yield* columnsOf("local_runtime_token_usage");
    if (!usageColumns.has("session_id") || !usageColumns.has("ts")) {
      missingTables = true;
      return;
    }
    const idExpr = usageColumns.has("id") ? "id" : "rowid";
    const modelExpr = usageColumns.has("model") ? "model" : "NULL";
    const inputExpr = usageColumns.has("input_tokens") ? "input_tokens" : "0";
    const outputExpr = usageColumns.has("output_tokens") ? "output_tokens" : "0";
    const reasoningExpr = usageColumns.has("reasoning_tokens") ? "reasoning_tokens" : "0";
    const cacheReadExpr = usageColumns.has("cache_read_tokens") ? "cache_read_tokens" : "0";
    const cacheWriteExpr = usageColumns.has("cache_write_tokens") ? "cache_write_tokens" : "0";
    const costExpr = usageColumns.has("cost_usd") ? "cost_usd" : "NULL";

    const usageRows = yield* sql.unsafe<{
      readonly id: unknown;
      readonly session_id: unknown;
      readonly model: unknown;
      readonly ts: unknown;
      readonly input_tokens: unknown;
      readonly output_tokens: unknown;
      readonly reasoning_tokens: unknown;
      readonly cache_read_tokens: unknown;
      readonly cache_write_tokens: unknown;
      readonly cost_usd: unknown;
    }>(
      `SELECT ${idExpr} AS id, session_id, ${modelExpr} AS model, ts, ${inputExpr} AS input_tokens, ${outputExpr} AS output_tokens, ${reasoningExpr} AS reasoning_tokens, ${cacheReadExpr} AS cache_read_tokens, ${cacheWriteExpr} AS cache_write_tokens, ${costExpr} AS cost_usd FROM local_runtime_token_usage WHERE ts >= ? ORDER BY ${idExpr} ASC`,
      [readSinceMs],
    );
    const seenKeys = new Set<string>();
    for (const row of usageRows) {
      const sessionId = nonEmptyText(row.session_id);
      const session = sessions.get(sessionId);
      const record = parseMcodeTokenUsageRow(row, identity, session);
      if (record === null) continue;
      if (record.dedupeKey !== null) {
        if (seenKeys.has(record.dedupeKey)) continue;
        seenKeys.add(record.dedupeKey);
      }
      dbRecords.push(record);
      if (session?.title) dbTitles.set(record.sessionId, session.title);
    }
  }).pipe(
    (read) => Effect.flatMap(SqlClient.SqlClient, (sql) => sql.withTransaction(read)),
    NodeSqliteClient.readOnly,
  );

  // Never let SQLite create `-wal`/`-shm` sidecars inside the provider directory:
  // - Absent `-wal`: open `realDbPath` directly with `immutable=1`.
  // - Present `-wal`: snapshot `realDbPath` + `-wal` into a private scoped temp dir and read
  //   that copy, so a concurrent MiniMax close/checkpoint can never leave new sidecars behind.
  yield* (
    walStat.kind === "missing"
      ? queryDatabase.pipe(
          Effect.provide(
            NodeSqliteClient.layer({
              filename: toImmutableSqliteUri(realDbPath, hostPlatform),
              readonly: true,
            }),
          ),
        )
      : Effect.scoped(
          Effect.gen(function* () {
            const snapshotDir = yield* fileSystem.makeTempDirectoryScoped({
              prefix: "t3-mcode-usage-ro-",
            });
            const snapshotDb = path.join(snapshotDir, "runtime-state.sqlite");
            yield* fileSystem.copyFile(realDbPath, snapshotDb);
            // Require `-wal` copy to succeed and revalidate both source stamps after copying so a
            // concurrent truncate checkpoint between copies never caches an incomplete snapshot.
            yield* fileSystem.copyFile(`${realDbPath}-wal`, `${snapshotDb}-wal`);
            const postMain = yield* statFollowingSymlink(realDbPath);
            const postWal = yield* statFollowingSymlink(`${realDbPath}-wal`);
            const postStamp =
              postMain.kind === "file" && postWal.kind === "file"
                ? `${postMain.stat.dev}:${postMain.stat.ino}:${postMain.stat.birthtimeNs}/${formatBigIntStamp(postMain.stat)}/${formatBigIntStamp(postWal.stat)}`
                : null;
            if (postStamp !== fullStamp) {
              sqlFailed = true;
              return;
            }
            yield* queryDatabase.pipe(
              Effect.provide(NodeSqliteClient.layer({ filename: snapshotDb, readonly: true })),
            );
          }),
        )
  ).pipe(
    Effect.catch(() => {
      sqlFailed = true;
      return Effect.void;
    }),
  );

  const hasError = sqlFailed || missingTables;
  if (!hasError) {
    dbSnapshotCache.set(dbPath, {
      fullStamp,
      coveredSinceMs: readSinceMs,
      missingTables: false,
      records: dbRecords,
      sessionTitles: dbTitles,
    });
    if (options?.stateDir !== undefined) {
      yield* schedulePersistForStateDir(options.stateDir, retentionCutoffMs);
    }
  }

  const fallbackFiles: ScannedMcodeFile[] =
    cachedSnapshot !== undefined &&
    !cachedSnapshot.missingTables &&
    cachedSnapshot.coveredSinceMs <= sinceMs
      ? [sliceSnapshot(cachedSnapshot)]
      : [];
  const windowRecords = dbRecords.filter((record) => record.timestampMs >= sinceMs);
  const windowSessions = new Set(windowRecords.map((record) => record.sessionId));
  const windowTitles = new Map<string, string>();
  for (const [sessionId, title] of dbTitles) {
    if (windowSessions.has(sessionId)) windowTitles.set(sessionId, title);
  }
  const files: ScannedMcodeFile[] = hasError
    ? fallbackFiles
    : [{ path: dbPath, records: windowRecords, sessionTitles: windowTitles }];
  const scannedAtMs = yield* Clock.currentTimeMillis;
  rootScanCache.set(root, {
    scannedAtMs,
    coveredSinceMs: sinceMs,
    files,
    missing: false,
    error: hasError,
  });
  return { files, missing: false, error: hasError };
});

const MCODE_DIR_RESOLUTION_ENV_KEYS = [
  ...MCODE_PROFILE_OVERRIDE_ENV_KEYS,
  "HOME",
  "USERPROFILE",
] as const;

const resolveInstanceDataDirs = Effect.fn("mcodeUsage.resolveInstanceDataDirs")(function* (
  instances: ReadonlyArray<{
    readonly instanceId: string;
    readonly config: McodeSettings | undefined;
    readonly environment: NodeJS.ProcessEnv;
  }>,
  configuredInstances:
    | Readonly<
        Record<
          string,
          | {
              readonly environment?:
                | ReadonlyArray<{ readonly name: string; readonly value?: unknown }>
                | undefined;
            }
          | undefined
        >
      >
    | undefined,
): Effect.fn.Return<readonly string[], never, FileSystem.FileSystem | Path.Path> {
  const platform = yield* HostProcess.Platform;
  const normalizeKey = (key: string) => (platform === "win32" ? key.toUpperCase() : key);
  const canonical = new Set<string>();
  for (const instance of instances) {
    const configuredEnv = configuredInstances?.[instance.instanceId]?.environment ?? [];
    // If an instance configures a secret-referenced directory/profile variable (non-string value),
    // UsageService cannot resolve vault references here: fail closed rather than scanning a fallback profile.
    const hasUnresolvedDirOverride = configuredEnv.some(
      (entry) =>
        entry.value !== undefined &&
        typeof entry.value !== "string" &&
        MCODE_DIR_RESOLUTION_ENV_KEYS.some((key) => normalizeKey(key) === normalizeKey(entry.name)),
    );
    if (hasUnresolvedDirOverride) continue;

    // Fail closed when stored McodeSettings failed schema decoding (config === undefined) or
    // launch arguments are invalid, rather than falling back to the default profile.
    if (instance.config === undefined) continue;
    const parsedArgs = buildMcodeAcpArgs(instance.config, instance.environment);
    if (!parsedArgs.ok) continue;
    const explicitProfile = parsedArgs.hasExplicitProfile;
    const profile = parsedArgs.profile;

    let effectiveEnv = instance.environment;
    if (explicitProfile) {
      // Match sanitizeMcodeEnvironment: strip inherited host MINIMAX_DATA_DIR / MAVIS_DATA_DIR /
      // MINIMAX_PROFILE overrides unless explicitly set on this instance's own environment entries.
      const configuredEnvNames = new Set(configuredEnv.map((entry) => normalizeKey(entry.name)));
      const filtered: NodeJS.ProcessEnv = { ...instance.environment };
      for (const key of Object.keys(filtered)) {
        const normalized = normalizeKey(key);
        if (
          MCODE_PROFILE_OVERRIDE_ENV_KEYS.some(
            (override) => normalizeKey(override) === normalized,
          ) &&
          !configuredEnvNames.has(normalized)
        ) {
          delete filtered[key];
        }
      }
      effectiveEnv = filtered;
    }

    const resolved = yield* resolveMcodeDataDir(profile, { environment: effectiveEnv });
    if (resolved === null) continue;
    canonical.add(yield* resolveCanonicalMcodePath(resolved));
  }
  return [...canonical];
});

export type McodeUsageReaderEnv = FileSystem.FileSystem | Path.Path;

export const mcodeUsageReader = {
  kind: "scan",
  provider: "mcode",
  rateModel: (model) => mcodeRateModel(model) ?? model,
  awaitPersisted: awaitMcodeUsageCachePersisted,
  scan: Effect.fn("mcodeUsageReader.scan")(function* ({
    instances,
    settings,
    windowStartMs,
    retentionCutoffMs,
    fromMemory,
    maxStaleMs,
    stateDir,
  }) {
    if (stateDir !== undefined) yield* loadDiskCacheForStateDir(stateDir);
    const path = yield* Path.Path;
    const roots = yield* resolveInstanceDataDirs(instances, settings?.providerInstances);
    const filterFiles = (files: readonly ScannedMcodeFile[]) =>
      files.map((file) => {
        const records = file.records.filter((record) => record.timestampMs >= windowStartMs);
        if (file.sessionTitles === undefined) return { path: file.path, records };
        const activeSessions = new Set(records.map((record) => record.sessionId));
        const sessionTitles = new Map<string, string>();
        for (const [sessionId, title] of file.sessionTitles) {
          if (activeSessions.has(sessionId)) sessionTitles.set(sessionId, title);
        }
        return { path: file.path, records, sessionTitles };
      });
    const nowMs = yield* Clock.currentTimeMillis;

    return yield* Effect.forEach(
      roots,
      (dir) =>
        Effect.gen(function* () {
          const cachedRoot = rootScanCache.get(dir);
          // Never treat a previous partial/failed read as a fresh maxStaleMs hit.
          if (
            maxStaleMs !== undefined &&
            maxStaleMs > 0 &&
            cachedRoot !== undefined &&
            !cachedRoot.error &&
            cachedRoot.coveredSinceMs <= windowStartMs &&
            nowMs - cachedRoot.scannedAtMs <= maxStaleMs
          ) {
            return {
              dir,
              files: cachedRoot.missing && !cachedRoot.error ? null : filterFiles(cachedRoot.files),
              status: cachedRoot.error ? ("partial" as const) : ("ok" as const),
              ...(cachedRoot.error
                ? { message: "Some MiniMax Code history could not be read." }
                : {}),
            };
          }
          if (fromMemory === true) {
            if (cachedRoot !== undefined && cachedRoot.coveredSinceMs <= windowStartMs) {
              return {
                dir,
                files:
                  cachedRoot.missing && !cachedRoot.error ? null : filterFiles(cachedRoot.files),
                status: cachedRoot.error ? ("partial" as const) : ("ok" as const),
                ...(cachedRoot.error
                  ? { message: "Some MiniMax Code history could not be read." }
                  : {}),
                refreshing: true as const,
              };
            }
            const dbPath = path.join(dir, "v2", "sqlite", "runtime-state.sqlite");
            const diskSnapshot = dbSnapshotCache.get(dbPath);
            if (diskSnapshot !== undefined && diskSnapshot.coveredSinceMs <= windowStartMs) {
              const records = diskSnapshot.records.filter(
                (record) => record.timestampMs >= windowStartMs,
              );
              const activeSessions = new Set(records.map((record) => record.sessionId));
              const sessionTitles = new Map<string, string>();
              for (const [sessionId, title] of diskSnapshot.sessionTitles) {
                if (activeSessions.has(sessionId)) sessionTitles.set(sessionId, title);
              }
              return {
                dir,
                files: [{ path: dbPath, records, sessionTitles }],
                status: diskSnapshot.missingTables ? ("partial" as const) : ("ok" as const),
                ...(diskSnapshot.missingTables
                  ? { message: "Some MiniMax Code history could not be read." }
                  : {}),
                refreshing: true as const,
              };
            }
          }

          const result = yield* scanLock.withPermits(1)(
            readMcodeUsageUnlocked(
              dir,
              windowStartMs,
              retentionCutoffMs,
              stateDir === undefined ? undefined : { stateDir },
            ),
          );
          return {
            dir,
            files: result.missing && !result.error ? null : result.files,
            status: result.error ? ("partial" as const) : ("ok" as const),
            ...(result.error ? { message: "Some MiniMax Code history could not be read." } : {}),
          };
        }),
      { concurrency: "unbounded" },
    );
  }),
} satisfies ProviderUsageReader<McodeSettings, McodeUsageReaderEnv>;
