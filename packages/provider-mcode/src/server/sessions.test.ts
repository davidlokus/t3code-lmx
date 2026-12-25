import { assert, describe, it } from "@effect/vitest";
import { ACP_REGISTRY_LEGACY_SESSION_CURSOR_MAX_LENGTH } from "@t3tools/contracts/acpRegistry";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { McodeSettings } from "../settings.ts";
import { listMcodeSessions, makeMcodeSessionManagement } from "./sessions.ts";

const decodeSettings = Schema.decodeSync(McodeSettings);
const testLayer = Layer.mergeAll(AdapterHarness.testLayer());

const writeFakeMcodeAcp = Effect.fn("writeFakeMcodeSessionScript")(function* (
  dir: string,
  body: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scriptPath = path.join(dir, "fake-mcode-sessions.mjs");
  yield* fs.writeFileString(scriptPath, `#!${process.execPath}\n${body}\n`);
  yield* fs.chmod(scriptPath, 0o755);
  return scriptPath;
});

describe("mcode native sessions", () => {
  it.live(
    "lists sessions via mcode acp session/list with cwd/cursor, negotiates load/resume flags, and separates longNextCursor",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-sessions-list-" });
        const longCursor = "c".repeat(ACP_REGISTRY_LEGACY_SESSION_CURSOR_MAX_LENGTH + 16);

        const fakeBin = yield* writeFakeMcodeAcp(
          root,
          `
import * as readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { list: {}, fork: {}, resume: {}, close: {} },
        },
      },
    }) + "\\n");
  } else if (msg.method === "session/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessions: [
          {
            sessionId: "mvs_abc123",
            cwd: msg.params.cwd,
            title: "Fix authentication race",
            updatedAt: "2026-12-18T12:00:00.000Z",
          },
          {
            sessionId: "",
            cwd: msg.params.cwd,
          },
        ],
        nextCursor: msg.params.cursor === "page-1" ? ${JSON.stringify(longCursor)} : "page-1",
      },
    }) + "\\n");
  }
});
rl.on("close", () => process.exit(0));
`,
        );

        const settings = decodeSettings({ enabled: true, binaryPath: fakeBin });
        const page1 = yield* listMcodeSessions({
          settings,
          environment: { HOME: root, PATH: "" },
          cwd: root,
        });
        assert.equal(page1.canLoad, true);
        assert.equal(page1.canResume, true);
        assert.equal(page1.canDelete, false);
        assert.equal(page1.nextCursor, "page-1");
        assert.isUndefined(page1.longNextCursor);
        assert.deepEqual(page1.sessions, [
          {
            sessionId: "mvs_abc123",
            cwd: root,
            additionalDirectories: [],
            title: "Fix authentication race",
            updatedAt: "2026-12-18T12:00:00.000Z",
            importedThreadId: null,
          },
        ]);

        const page2 = yield* listMcodeSessions({
          settings,
          environment: { HOME: root, PATH: "" },
          cwd: root,
          cursor: "page-1",
        });
        assert.isNull(page2.nextCursor);
        assert.equal(page2.longNextCursor, longCursor);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live(
    "classifies -32000 as authentication_failed and reports unsupported operations honestly",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const crypto = yield* SecureRandom.SecureRandom;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-sessions-err-" });

        const fakeBin = yield* writeFakeMcodeAcp(
          root,
          `
import * as readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
      },
    }) + "\\n");
  } else if (msg.method === "session/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32000, message: "Authentication required" },
    }) + "\\n");
  }
});
rl.on("close", () => process.exit(0));
`,
        );

        let rejectedMessage: string | null = null;
        const management = yield* makeMcodeSessionManagement({
          settings: decodeSettings({ enabled: true, binaryPath: fakeBin }),
          processEnv: { HOME: root, PATH: "" },
          spawner,
          crypto,
          fileSystem: fs,
          pathService: path,
          onChanged: () => Effect.void,
          onAuthRejection: (message) =>
            Effect.sync(() => {
              rejectedMessage = message;
            }),
        });

        const authErr = yield* management.listSessions({ cwd: root }).pipe(Effect.flip);
        assert.equal(authErr._tag, "AcpRegistryOperationError");
        assert.equal(authErr.reason, "authentication_failed");
        assert.equal(rejectedMessage, "Authentication required");

        const deleteErr = yield* management
          .deleteSession({ cwd: root, sessionId: "mvs_1" })
          .pipe(Effect.flip);
        assert.equal(deleteErr.reason, "session_delete_unsupported");

        const providersErr = yield* management.listProviders(root).pipe(Effect.flip);
        assert.equal(providersErr.reason, "providers_unsupported");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live(
    "preserves sessions beyond the 256 wire limit via bounded continuation cursors without dropping agent nextCursor",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const crypto = yield* SecureRandom.SecureRandom;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-sessions-260-" });

        const fakeBin = yield* writeFakeMcodeAcp(
          root,
          `
import * as readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {} } },
      },
    }) + "\\n");
  } else if (msg.method === "session/list") {
    const sessions = Array.from({ length: 260 }, (_, idx) => ({
      sessionId: "mvs_bulk_" + idx,
      cwd: msg.params.cwd,
      title: "Session " + idx,
      updatedAt: "2026-12-18T12:00:00.000Z",
    }));
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessions, nextCursor: "agent-cursor-2" },
    }) + "\\n");
  }
});
rl.on("close", () => process.exit(0));
`,
        );

        let generation = 1;
        const management = yield* makeMcodeSessionManagement({
          settings: decodeSettings({ enabled: true, binaryPath: fakeBin }),
          processEnv: { HOME: root, PATH: "" },
          spawner,
          crypto,
          fileSystem: fs,
          pathService: path,
          onChanged: () => Effect.void,
          getAuthGeneration: () => Effect.sync(() => generation),
        });

        const page1 = yield* management.listSessions({ cwd: root });
        assert.equal(page1.sessions.length, 256);
        assert.equal(page1.sessions[0]?.sessionId, "mvs_bulk_0");
        assert.isNotNull(page1.nextCursor);
        assert.notEqual(page1.nextCursor, "agent-cursor-2");

        const page2 = yield* management.listSessions({ cwd: root, cursor: page1.nextCursor! });
        assert.equal(page2.sessions.length, 4);
        assert.equal(page2.sessions[0]?.sessionId, "mvs_bulk_256");
        assert.equal(page2.sessions[3]?.sessionId, "mvs_bulk_259");
        // Agent nextCursor is wrapped in a generation-bound continuation token, never exposed raw.
        assert.isNotNull(page2.nextCursor);
        assert.notEqual(page2.nextCursor, "agent-cursor-2");

        // Advancing auth generation (sign-out/sign-in) retires both overflow and agent-cursor continuations.
        generation += 1;
        const staleOverflowErr = yield* management
          .listSessions({ cwd: root, cursor: page1.nextCursor! })
          .pipe(Effect.flip);
        assert.equal(staleOverflowErr.reason, "probe_failed");
        assert.include(staleOverflowErr.message, "expired");

        const staleAgentCursorErr = yield* management
          .listSessions({ cwd: root, cursor: page2.nextCursor! })
          .pipe(Effect.flip);
        assert.equal(staleAgentCursorErr.reason, "probe_failed");
        assert.include(staleAgentCursorErr.message, "expired");

        // An unknown/pruned T3 continuation token is also rejected before spawning ACP.
        const unknownLocalErr = yield* management
          .listSessions({ cwd: root, cursor: "t3-mcode-sessions-pruned-token" })
          .pipe(Effect.flip);
        assert.equal(unknownLocalErr.reason, "probe_failed");
        assert.include(unknownLocalErr.message, "expired");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
