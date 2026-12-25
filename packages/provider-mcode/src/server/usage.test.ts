import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageSummaryInput } from "@t3tools/contracts/usage";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { McodeSettings } from "../settings.ts";
import { awaitMcodeUsageCachePersisted, mcodeUsageReader } from "./usage.ts";

const decodeSettings = Schema.decodeSync(McodeSettings);
const encodeUsageInput = Schema.encodeSync(UsageSummaryInput);
const decodeUsageInput = Schema.decodeSync(UsageSummaryInput);

const testLayer = Layer.mergeAll(NodeServices.layer);

const createRuntimeStateDb = Effect.fn("createRuntimeStateDb")(function* (
  dbPath: string,
  seed: (sql: SqlClient.SqlClient) => Effect.Effect<void, SqlError.SqlError>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe(`
      CREATE TABLE local_runtime_sessions (
        session_id TEXT PRIMARY KEY,
        workspace_dir TEXT,
        project_workspace_dir TEXT,
        title TEXT,
        created_at_ms INTEGER,
        updated_at_ms INTEGER
      )
    `);
    yield* sql.unsafe(`
      CREATE TABLE local_runtime_token_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        agent_name TEXT NOT NULL DEFAULT 'mavis',
        framework_type TEXT NOT NULL DEFAULT 'pi-agent',
        turn_id TEXT,
        model TEXT,
        ts INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL,
        raw TEXT
      )
    `);
    yield* seed(sql);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
});

// Frozen Wave 1 UsageSummaryInput schema (only accepts kimi/zai in localHistoryProviders).
const Wave1LegacyUsageSummaryInput = Schema.Struct({
  sinceDay: Schema.String,
  untilDay: Schema.String,
  timeZone: Schema.String,
  providers: Schema.optional(
    Schema.Array(
      Schema.Literals([
        "claude",
        "codex",
        "grok",
        "cursor",
        "opencode",
        "antigravity",
        "pi",
        "omp",
        "muse",
      ]),
    ),
  ),
  localHistoryProviders: Schema.optional(Schema.Array(Schema.Literals(["kimi", "zai"]))),
});
const decodeWave1LegacyUsageInput = Schema.decodeUnknownSync(Wave1LegacyUsageSummaryInput);

describe("mcodeUsageReader", () => {
  it("encodes mcode in additive extraUsageProviders so frozen Wave 1 servers decode filtered requests cleanly", () => {
    const encoded = encodeUsageInput({
      sinceDay: "2026-12-01" as never,
      untilDay: "2026-12-18" as never,
      timeZone: "UTC",
      providers: ["codex", "kimi", "mcode", "omp"],
    });
    assert.deepEqual(encoded.providers, ["codex", "omp"]);
    assert.deepEqual(encoded.localHistoryProviders, ["kimi"]);
    assert.deepEqual(encoded.extraUsageProviders, ["mcode"]);

    // Frozen Wave 1 server decoder ignores unknown `extraUsageProviders` and decodes cleanly.
    const wave1Decoded = decodeWave1LegacyUsageInput(encoded);
    assert.deepEqual(wave1Decoded.providers, ["codex", "omp"]);
    assert.deepEqual(wave1Decoded.localHistoryProviders, ["kimi"]);

    const decoded = decodeUsageInput(encoded);
    assert.deepEqual(decoded.providers, ["codex", "omp", "kimi", "mcode"]);
  });

  it.live(
    "scans local_runtime_token_usage read-only, preserves multi-call turns, normalizes zero cost & missing models, and attributes cwd and titles",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-usage-scan-" });
        const dataDir = path.join(root, ".minimax");
        const dbPath = path.join(dataDir, "v2", "sqlite", "runtime-state.sqlite");
        const stateDir = path.join(root, "state");
        yield* fs.makeDirectory(stateDir, { recursive: true });

        const t1 = Date.parse("2026-12-18T10:00:00.000Z");
        const t2 = Date.parse("2026-12-18T10:01:00.000Z");
        const t3 = Date.parse("2026-12-18T10:02:00.000Z");
        const t4 = Date.parse("2026-12-18T10:03:00.000Z");

        yield* createRuntimeStateDb(dbPath, (sql) =>
          Effect.gen(function* () {
            yield* sql.unsafe(
              `INSERT INTO local_runtime_sessions (session_id, workspace_dir, project_workspace_dir, title)
               VALUES (?, ?, ?, ?), (?, ?, ?, ?)`,
              [
                "mvs_sess_1",
                "/work/fallback",
                "/work/project-a",
                "Refactor parser",
                "mvs_sess_2",
                "/work/project-b",
                "",
                "Legacy run",
              ],
            );
            // Two rows sharing the same turn_id must both be retained (deduped by row id, not turn_id).
            yield* sql.unsafe(
              `INSERT INTO local_runtime_token_usage
               (session_id, turn_id, model, ts, input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
               VALUES
                 (?, ?, ?, ?, ?, ?, ?, ?, ?, ?),
                 (?, ?, ?, ?, ?, ?, ?, ?, ?, ?),
                 (?, ?, ?, ?, ?, ?, ?, ?, ?, ?),
                 (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                "mvs_sess_1",
                "turn_shared",
                "minimax/DeepSeek-Flash",
                t1,
                1908,
                1873,
                0,
                53632,
                250,
                0.0,
                "mvs_sess_1",
                "turn_shared",
                "minimax/MiniMax-M4",
                t2,
                2625,
                1087,
                400,
                49920,
                0,
                0.125,
                "mvs_sess_2",
                "turn_null_model",
                null,
                t3,
                1200,
                300,
                0,
                0,
                0,
                0.0,
                // Zero-token row must be skipped.
                "mvs_sess_2",
                "turn_zero",
                "minimax/MiniMax-M4",
                t4,
                0,
                0,
                0,
                0,
                0,
                0.0,
              ],
            );
          }),
        );

        const scans = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode"),
              config: decodeSettings({ enabled: true }),
              environment: { HOME: root },
              configured: true,
            },
            // Duplicate instance pointing at the same canonical data directory must be scanned once.
            {
              instanceId: ProviderInstanceId.make("mcode-dup"),
              config: decodeSettings({ enabled: true, profile: "default" }),
              environment: { HOME: root },
              configured: true,
            },
          ],
          settings: {} as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
          stateDir,
        });

        assert.equal(scans.length, 1);
        const [scan] = scans;
        assert.isDefined(scan);
        assert.equal(scan.status, "ok");
        assert.equal(scan.files?.length, 1);

        const file = scan.files![0]!;
        assert.equal(file.records.length, 3);
        assert.equal(file.sessionTitles?.get("mvs_sess_1"), "Refactor parser");
        assert.equal(file.sessionTitles?.get("mvs_sess_2"), "Legacy run");

        const [first, second, third] = file.records;
        assert.isDefined(first);
        assert.equal(first?.provider, "mcode");
        assert.equal(first?.timestampMs, t1);
        assert.equal(first?.model, "minimax/DeepSeek-Flash");
        assert.equal(first?.rateModel, "DeepSeek-Flash");
        assert.equal(first?.sessionId, "mvs_sess_1");
        assert.equal(first?.cwd, "/work/project-a");
        assert.deepEqual(first?.totals, {
          uncachedInputTokens: 1908,
          cachedInputTokens: 53632,
          cacheCreationTokens: 250,
          outputTokens: 1873,
          reasoningTokens: 0,
        });
        assert.isNull(first?.reportedCostUsd);
        assert.equal(first?.speed, "standard");
        assert.isTrue(first?.dedupeKey?.startsWith("mcode:") && first.dedupeKey.endsWith(":1"));

        assert.isTrue(second?.dedupeKey?.startsWith("mcode:") && second.dedupeKey.endsWith(":2"));
        assert.notEqual(first?.dedupeKey, second?.dedupeKey);
        assert.equal(second?.rateModel, "MiniMax-M4");
        assert.equal(second?.reportedCostUsd, 0.125);
        assert.equal(second?.totals.reasoningTokens, 400);
        assert.equal(second?.totals.outputTokens, 1087);

        assert.equal(third?.model, "unknown");
        assert.isUndefined(third?.rateModel);
        assert.equal(third?.cwd, "/work/project-b");
        assert.isNull(third?.reportedCostUsd);

        // Flush cache to disk and verify usage-mcode-cache-v1.json is written.
        yield* awaitMcodeUsageCachePersisted(stateDir);
        const cacheRaw = yield* fs.readFileString(path.join(stateDir, "usage-mcode-cache-v1.json"));
        const cacheParsed = JSON.parse(cacheRaw) as {
          v: number;
          databases: Record<string, unknown>;
        };
        assert.equal(cacheParsed.v, 1);
        assert.isAbove(Object.keys(cacheParsed.databases).length, 0);

        // Append a new row to the database and confirm snapshot invalidation picks it up.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql.unsafe(
            `INSERT INTO local_runtime_token_usage
             (session_id, turn_id, model, ts, input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            ["mvs_sess_1", "turn_after", "minimax/MiniMax-M4", t4, 500, 100, 0, 0, 0, 0.0],
          );
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

        const afterUpdate = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode"),
              config: decodeSettings({ enabled: true }),
              environment: { HOME: root },
              configured: true,
            },
          ],
          settings: {} as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
          stateDir,
        });
        assert.equal(afterUpdate[0]?.files?.[0]?.records.length, 4);
      }).pipe(Effect.provide(testLayer), Effect.scoped),
  );

  it.live(
    "isolates distinct profiles, follows valid symlinks, fails closed on broken symlinks, and handles missing or corrupt databases cleanly",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-usage-edge-" });
        const t1 = Date.parse("2026-12-18T11:00:00.000Z");

        // Profile A: valid symlinked runtime-state.sqlite
        const realDb = path.join(root, "real-store", "runtime-state.sqlite");
        yield* createRuntimeStateDb(realDb, (sql) =>
          sql
            .unsafe(
              `INSERT INTO local_runtime_token_usage (session_id, model, ts, input_tokens, output_tokens)
               VALUES (?, ?, ?, ?, ?)`,
              ["mvs_sym", "minimax/MiniMax-M4", t1, 300, 50],
            )
            .pipe(Effect.asVoid),
        );
        const profileASqliteDir = path.join(root, ".minimax-work", "v2", "sqlite");
        yield* fs.makeDirectory(profileASqliteDir, { recursive: true });
        yield* fs.symlink(realDb, path.join(profileASqliteDir, "runtime-state.sqlite"));

        // Profile B: broken symlink -> must fail closed as status: "partial"
        const profileBSqliteDir = path.join(root, ".minimax-broken", "v2", "sqlite");
        yield* fs.makeDirectory(profileBSqliteDir, { recursive: true });
        yield* fs.symlink(
          path.join(root, "does-not-exist.sqlite"),
          path.join(profileBSqliteDir, "runtime-state.sqlite"),
        );

        // Profile C: missing DB -> files: null, status: "ok"
        // Profile D: corrupt non-SQLite file -> status: "partial"
        const profileDSqliteDir = path.join(root, ".minimax-corrupt", "v2", "sqlite");
        yield* fs.makeDirectory(profileDSqliteDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(profileDSqliteDir, "runtime-state.sqlite"),
          "not a sqlite file",
        );

        const scans = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode-work"),
              config: decodeSettings({ enabled: true, profile: "work" }),
              environment: { HOME: root },
              configured: true,
            },
            {
              instanceId: ProviderInstanceId.make("mcode-broken"),
              config: decodeSettings({ enabled: true, profile: "broken" }),
              environment: { HOME: root },
              configured: true,
            },
            {
              instanceId: ProviderInstanceId.make("mcode-missing"),
              config: decodeSettings({ enabled: true, profile: "missing" }),
              environment: { HOME: root },
              configured: true,
            },
            {
              instanceId: ProviderInstanceId.make("mcode-corrupt"),
              config: decodeSettings({ enabled: true, profile: "corrupt" }),
              environment: { HOME: root },
              configured: true,
            },
          ],
          settings: {} as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
        });

        assert.equal(scans.length, 4);
        const bySuffix = (suffix: string) => scans.find((scan) => scan.dir.endsWith(suffix));

        const work = bySuffix(".minimax-work");
        assert.equal(work?.status, "ok");
        assert.equal(work?.files?.[0]?.records.length, 1);
        assert.equal(work?.files?.[0]?.records[0]?.totals.uncachedInputTokens, 300);

        const broken = bySuffix(".minimax-broken");
        assert.equal(broken?.status, "partial");

        const missing = bySuffix(".minimax-missing");
        assert.equal(missing?.status, "ok");
        assert.isNull(missing?.files);

        const corrupt = bySuffix(".minimax-corrupt");
        assert.equal(corrupt?.status, "partial");
      }).pipe(Effect.provide(testLayer), Effect.scoped),
  );

  it.live(
    "scopes dedupe keys per physical DB, honors explicit profile over ambient MINIMAX_DATA_DIR, and retains last-good records across transient DB failure",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-usage-isolation-" });
        const t1 = Date.parse("2026-12-18T12:00:00.000Z");

        const dbA = path.join(root, ".minimax-alpha", "v2", "sqlite", "runtime-state.sqlite");
        const dbB = path.join(root, ".minimax-beta", "v2", "sqlite", "runtime-state.sqlite");
        const ambientDir = path.join(root, "ambient-other");
        const dbAmbient = path.join(ambientDir, "v2", "sqlite", "runtime-state.sqlite");

        // All three DBs have autoincrement row id = 1.
        for (const [db, session, tokens] of [
          [dbA, "mvs_a", 111],
          [dbB, "mvs_b", 222],
          [dbAmbient, "mvs_ambient", 999],
        ] as const) {
          yield* createRuntimeStateDb(db, (sql) =>
            sql
              .unsafe(
                `INSERT INTO local_runtime_token_usage (session_id, model, ts, input_tokens, output_tokens)
                 VALUES (?, ?, ?, ?, ?)`,
                [session, "minimax/MiniMax-M4", t1, tokens, 10],
              )
              .pipe(Effect.asVoid),
          );
        }

        // Instance A explicitly sets profile: "alpha" with no instance-level MINIMAX_DATA_DIR, so
        // ambient host MINIMAX_DATA_DIR must be stripped just like sanitizeMcodeEnvironment.
        const scans = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode-alpha"),
              config: decodeSettings({ enabled: true, profile: "alpha" }),
              environment: { HOME: root, MINIMAX_DATA_DIR: ambientDir },
              configured: true,
            },
            {
              instanceId: ProviderInstanceId.make("mcode-beta"),
              config: decodeSettings({ enabled: true, profile: "beta" }),
              environment: { HOME: root, MINIMAX_DATA_DIR: ambientDir },
              configured: true,
            },
          ],
          settings: {
            providerInstances: {
              "mcode-alpha": { driver: "mcode", environment: [] },
              "mcode-beta": { driver: "mcode", environment: [] },
            },
          } as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
        });

        assert.equal(scans.length, 2);
        const recA = scans.find((s) => s.dir.endsWith(".minimax-alpha"))?.files?.[0]?.records[0];
        const recB = scans.find((s) => s.dir.endsWith(".minimax-beta"))?.files?.[0]?.records[0];
        assert.equal(recA?.totals.uncachedInputTokens, 111);
        assert.equal(recB?.totals.uncachedInputTokens, 222);
        assert.isDefined(recA?.dedupeKey);
        assert.isDefined(recB?.dedupeKey);
        assert.notEqual(recA?.dedupeKey, recB?.dedupeKey);

        // Corrupt dbA transiently: last-good record must stay visible with status: "partial",
        // and maxStaleMs must NOT treat the errored scan as a fresh non-error hit.
        yield* fs.writeFileString(dbA, "corrupted-bytes");
        const degraded = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode-alpha"),
              config: decodeSettings({ enabled: true, profile: "alpha" }),
              environment: { HOME: root },
              configured: true,
            },
          ],
          settings: {
            providerInstances: { "mcode-alpha": { driver: "mcode", environment: [] } },
          } as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
        });
        assert.equal(degraded[0]?.status, "partial");
        assert.equal(degraded[0]?.files?.[0]?.records[0]?.totals.uncachedInputTokens, 111);

        // Repair dbA and verify maxStaleMs does not suppress recovery behind the previous error.
        yield* fs.remove(dbA);
        yield* createRuntimeStateDb(dbA, (sql) =>
          sql
            .unsafe(
              `INSERT INTO local_runtime_token_usage (session_id, model, ts, input_tokens, output_tokens)
               VALUES (?, ?, ?, ?, ?)`,
              ["mvs_a_recovered", "minimax/MiniMax-M4", t1 + 1000, 333, 20],
            )
            .pipe(Effect.asVoid),
        );
        const recovered = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode-alpha"),
              config: decodeSettings({ enabled: true, profile: "alpha" }),
              environment: { HOME: root },
              configured: true,
            },
          ],
          settings: {
            providerInstances: { "mcode-alpha": { driver: "mcode", environment: [] } },
          } as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
          maxStaleMs: 60_000,
        });
        assert.equal(recovered[0]?.status, "ok");
        assert.equal(recovered[0]?.files?.[0]?.records[0]?.totals.uncachedInputTokens, 333);

        // Replace dbA with a readable SQLite DB missing `local_runtime_token_usage`:
        // last-good records (333) must stay visible with status: "partial" rather than being wiped.
        yield* fs.remove(dbA);
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql.unsafe("CREATE TABLE unrelated_only (id INTEGER PRIMARY KEY)");
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbA })));
        const schemaIncomplete = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode-alpha"),
              config: decodeSettings({ enabled: true, profile: "alpha" }),
              environment: { HOME: root },
              configured: true,
            },
          ],
          settings: {
            providerInstances: { "mcode-alpha": { driver: "mcode", environment: [] } },
          } as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
        });
        assert.equal(schemaIncomplete[0]?.status, "partial");
        assert.equal(schemaIncomplete[0]?.files?.[0]?.records[0]?.totals.uncachedInputTokens, 333);

        // Vault-backed secret reference for MINIMAX_DATA_DIR must fail closed (0 dirs scanned)
        // instead of falling back to another profile directory.
        const vaultScans = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode-vault"),
              config: decodeSettings({ enabled: true }),
              environment: { HOME: root },
              configured: true,
            },
          ],
          settings: {
            providerInstances: {
              "mcode-vault": {
                driver: "mcode",
                environment: [
                  {
                    name: "MINIMAX_DATA_DIR",
                    value: { provider: "op", reference: "op://vault/mcode/dir" },
                  },
                ],
              },
            },
          } as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
        });
        assert.equal(vaultScans.length, 0);

        // Symlinked DB in WAL mode must track `-wal` beside the physical DB, so WAL-only writes
        // invalidate the snapshot even when the symlink directory has no `-wal` file.
        const walRealDb = path.join(root, "wal-target", "runtime-state.sqlite");
        yield* createRuntimeStateDb(walRealDb, (sql) =>
          Effect.gen(function* () {
            yield* sql.unsafe("PRAGMA journal_mode = WAL");
            yield* sql.unsafe(
              `INSERT INTO local_runtime_token_usage (session_id, model, ts, input_tokens, output_tokens)
               VALUES (?, ?, ?, ?, ?)`,
              ["mvs_wal_1", "minimax/MiniMax-M4", t1, 444, 10],
            );
          }),
        );
        const walLinkDir = path.join(root, ".minimax-waltest", "v2", "sqlite");
        yield* fs.makeDirectory(walLinkDir, { recursive: true });
        yield* fs.symlink(walRealDb, path.join(walLinkDir, "runtime-state.sqlite"));

        const walInitial = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode-wal"),
              config: decodeSettings({ enabled: true, profile: "waltest" }),
              environment: { HOME: root },
              configured: true,
            },
          ],
          settings: {
            providerInstances: { "mcode-wal": { driver: "mcode", environment: [] } },
          } as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
        });
        assert.equal(walInitial[0]?.files?.[0]?.records.length, 1);

        // Hold an open WAL-mode writer and insert a second row with autocheckpoint disabled so
        // only the target `-wal` file changes while the main `.sqlite` file stays untouched.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql.unsafe("PRAGMA wal_autocheckpoint = 0");
          yield* sql.unsafe(
            `INSERT INTO local_runtime_token_usage (session_id, model, ts, input_tokens, output_tokens)
             VALUES (?, ?, ?, ?, ?)`,
            ["mvs_wal_2", "minimax/MiniMax-M4", t1 + 500, 555, 20],
          );
          const walAfterWrite = yield* mcodeUsageReader.scan({
            instances: [
              {
                instanceId: ProviderInstanceId.make("mcode-wal"),
                config: decodeSettings({ enabled: true, profile: "waltest" }),
                environment: { HOME: root },
                configured: true,
              },
            ],
            settings: {
              providerInstances: { "mcode-wal": { driver: "mcode", environment: [] } },
            } as never,
            windowStartMs: t1 - 1_000,
            retentionCutoffMs: t1 - 10_000,
            awaitRefresh: true,
          });
          assert.equal(walAfterWrite[0]?.files?.[0]?.records.length, 2);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: walRealDb })));

        // Invalid launch arguments (e.g. dangling `--profile`) must fail closed with 0 dirs scanned.
        const invalidArgsScans = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode-bad-args"),
              config: decodeSettings({ enabled: true, launchArgs: "--profile" }),
              environment: { HOME: root },
              configured: true,
            },
          ],
          settings: {
            providerInstances: { "mcode-bad-args": { driver: "mcode", environment: [] } },
          } as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
        });
        assert.equal(invalidArgsScans.length, 0);

        // Undecodable/undefined stored config must also fail closed with 0 dirs scanned.
        const undefinedConfigScans = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode-corrupt-cfg"),
              config: undefined,
              environment: { HOME: root },
              configured: true,
            },
          ],
          settings: {
            providerInstances: { "mcode-corrupt-cfg": { driver: "mcode", environment: [] } },
          } as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
        });
        assert.equal(undefinedConfigScans.length, 0);

        // Scanning a closed WAL-mode database without `-wal` must NOT create `-wal`/`-shm` sidecars.
        const closedWalDir = path.join(root, ".minimax-closedwal", "v2", "sqlite");
        const closedWalDb = path.join(closedWalDir, "runtime-state.sqlite");
        yield* createRuntimeStateDb(closedWalDb, (sql) =>
          Effect.gen(function* () {
            yield* sql.unsafe("PRAGMA journal_mode = WAL");
            yield* sql.unsafe(
              `INSERT INTO local_runtime_token_usage (session_id, model, ts, input_tokens, output_tokens)
               VALUES (?, ?, ?, ?, ?)`,
              ["mvs_closed_wal", "minimax/MiniMax-M4", t1, 777, 10],
            );
          }),
        );
        const beforeEntries = (yield* fs.readDirectory(closedWalDir)).toSorted();
        assert.deepEqual(beforeEntries, ["runtime-state.sqlite"]);
        const closedScan = yield* mcodeUsageReader.scan({
          instances: [
            {
              instanceId: ProviderInstanceId.make("mcode-closed-wal"),
              config: decodeSettings({ enabled: true, profile: "closedwal" }),
              environment: { HOME: root },
              configured: true,
            },
          ],
          settings: {
            providerInstances: { "mcode-closed-wal": { driver: "mcode", environment: [] } },
          } as never,
          windowStartMs: t1 - 1_000,
          retentionCutoffMs: t1 - 10_000,
          awaitRefresh: true,
        });
        assert.equal(closedScan[0]?.status, "ok");
        assert.equal(closedScan[0]?.files?.[0]?.records[0]?.totals.uncachedInputTokens, 777);
        const afterEntries = (yield* fs.readDirectory(closedWalDir)).toSorted();
        assert.deepEqual(afterEntries, ["runtime-state.sqlite"]);
      }).pipe(Effect.provide(testLayer), Effect.scoped),
  );
});
