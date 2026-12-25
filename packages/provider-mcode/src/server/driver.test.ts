import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { McodeDriver } from "./driver.ts";

const testLayer = Layer.mergeAll(
  AdapterHarness.testLayer(),
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
);

const writeFakeMcodeScript = Effect.fn("writeFakeMcodeDriverScript")(function* (
  dir: string,
  body: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scriptPath = path.join(dir, "fake-mcode-driver.mjs");
  yield* fs.writeFileString(scriptPath, `#!${process.execPath}\n${body}\n`);
  yield* fs.chmod(scriptPath, 0o755);
  return scriptPath;
});

describe("McodeDriver", () => {
  it.effect(
    "defaults to opt-in disabled, advertises manual-only mcode update maintenance, and rejects text generation",
    () =>
      Effect.gen(function* () {
        const defaults = McodeDriver.defaultConfig();
        assert.equal(defaults.enabled, false);
        assert.equal(defaults.binaryPath, "mcode");
        assert.equal(defaults.profile, "");
        assert.equal(defaults.ptcMode, "");
        assert.equal(defaults.apiKeyRegion, "");
        assert.equal(defaults.launchArgs, "");

        const instanceId = ProviderInstanceId.make("mcode");
        const instance = yield* McodeDriver.create({
          instanceId,
          displayName: "MiniMax Code",
          accentColor: undefined,
          environment: [],
          enabled: false,
          config: defaults,
        });

        assert.equal(instance.driverKind, "mcode");
        assert.equal(McodeDriver.usage?.provider, "mcode");
        assert.isDefined(instance.auth);
        assert.isDefined(instance.acpSessionManagement);
        assert.isUndefined(instance.refreshModels);

        const maintenance = yield* instance.snapshot.resolveMaintenance();
        assert.isNull(maintenance.update);
        assert.equal(maintenance.manualCommand, "mcode update");

        const initial = yield* instance.snapshot.getSnapshot;
        assert.equal(initial.enabled, false);
        assert.equal(initial.showInteractionModeToggle, true);
        assert.equal(initial.supportsConversationRollback, false);
        assert.equal(initial.reportsContextWindow, true);

        const textGenError = yield* instance.textGeneration
          .generateThreadTitle({
            cwd: "/tmp",
            message: "hello",
            modelSelection: { instanceId, model: "default" },
          })
          .pipe(Effect.flip);
        assert.equal(textGenError._tag, "TextGenerationError");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("exposes refreshModels when enabled and fails fast on invalid profile settings", () =>
    Effect.gen(function* () {
      const instance = yield* McodeDriver.create({
        instanceId: ProviderInstanceId.make("mcode-bad-profile"),
        displayName: "MiniMax Code (Bad)",
        accentColor: undefined,
        environment: [],
        enabled: true,
        config: {
          ...McodeDriver.defaultConfig(),
          enabled: true,
          profile: "../escape",
        },
      });

      assert.isDefined(instance.refreshModels);
      const refreshError = yield* instance.refreshModels!().pipe(Effect.flip);
      assert.equal(refreshError._tag, "ProviderDriverError");
      assert.include(refreshError.detail, "Invalid MiniMax Code profile name");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live(
    "publishes ACP auth rejection immediately and recovers after fresh OAuth credentials appear on disk",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-driver-auth-" });
        const home = path.join(root, "home");
        const oauthDir = path.join(home, ".minimax", "auth", "prod", "cn", "mcode-public");
        const oauthFile = path.join(oauthDir, "auth.json");
        yield* fs.makeDirectory(oauthDir, { recursive: true });
        yield* fs.writeFileString(oauthFile, '{"token":"expired"}');

        const fakeBin = yield* writeFakeMcodeScript(
          root,
          `
import * as readline from "node:readline";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("0.8.9");
  process.exit(0);
}
if (args[0] === "provider" && args[1] === "list") {
  console.log(JSON.stringify({
    minimaxModelSource: "oauth",
    providers: [
      { providerId: "minimax_oauth", name: "MiniMax OAuth", kind: "minimax-oauth", active: true, enabled: true, hasApiKey: false, models: [] },
    ],
  }));
  process.exit(0);
}
if (args[0] === "acp") {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
      }) + "\\n");
    } else if (msg.method === "session/new") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32000, message: "Authentication required: Run mcode login." },
      }) + "\\n");
    }
  });
  rl.on("close", () => process.exit(0));
}
`,
        );

        const instance = yield* McodeDriver.create({
          instanceId: ProviderInstanceId.make("mcode-auth-recovery"),
          displayName: "MiniMax Code",
          accentColor: undefined,
          environment: [{ name: "HOME", value: home, sensitive: false }],
          enabled: true,
          config: {
            ...McodeDriver.defaultConfig(),
            enabled: true,
            binaryPath: fakeBin,
          },
        });

        const initialReady = yield* instance.snapshot.refresh;
        assert.equal(initialReady.status, "ready");
        assert.equal(initialReady.auth.status, "authenticated");

        // Explicit refresh hits -32000 and must publish unauthenticated immediately.
        const rejectedWaiter = yield* Effect.forkChild(
          instance.snapshot.streamChanges.pipe(
            Stream.filter((snapshot) => snapshot.auth.status === "unauthenticated"),
            Stream.runHead,
          ),
        );
        yield* Effect.yieldNow;
        const refreshError = yield* instance.refreshModels!().pipe(Effect.flip);
        assert.equal(refreshError._tag, "ProviderDriverError");

        yield* Fiber.join(rejectedWaiter);
        const rejected = yield* instance.snapshot.getSnapshot;
        assert.equal(rejected.status, "error");
        assert.equal(rejected.auth.status, "unauthenticated");

        // Another passive probe with the SAME expired OAuth file keeps rejection.
        const stillRejected = yield* instance.snapshot.refresh;
        assert.equal(stillRejected.auth.status, "unauthenticated");

        // User runs `mcode login`, writing a fresh OAuth file with a new size/mtime -> passive probe recovers
        // AND the published snapshot stays recovered (stale rejection is retired before enrichment runs).
        yield* fs.writeFileString(oauthFile, '{"token":"fresh-valid-token-after-login"}');
        const recovered = yield* instance.snapshot.refresh;
        assert.equal(recovered.status, "ready");
        assert.equal(recovered.auth.status, "authenticated");
        assert.isDefined(recovered.nativeSessions);
        yield* Effect.yieldNow;
        const publishedAfterRecovery = yield* instance.snapshot.getSnapshot;
        assert.equal(publishedAfterRecovery.status, "ready");
        assert.equal(publishedAfterRecovery.auth.status, "authenticated");
        assert.deepEqual(publishedAfterRecovery.nativeSessions, {
          canList: true,
          canLoad: true,
          canResume: true,
        });
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live(
    "preserves live session catalog and skill updates that arrive while a passive probe is in flight",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-driver-race-" });
        const home = path.join(root, "home");
        const probeStartedFile = path.join(root, "probe-started");
        const probeReleaseFile = path.join(root, "probe-release");
        const oauthDir = path.join(home, ".minimax", "auth", "prod", "cn", "mcode-public");
        yield* fs.makeDirectory(oauthDir, { recursive: true });
        yield* fs.writeFileString(path.join(oauthDir, "auth.json"), '{"present":true}');

        const fakeBin = yield* writeFakeMcodeScript(
          root,
          `
import * as fs from "node:fs";
import * as readline from "node:readline";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("0.8.9");
  process.exit(0);
}
if (args[0] === "provider" && args[1] === "list") {
  const finish = () => {
    console.log(JSON.stringify({
      minimaxModelSource: "oauth",
      providers: [
        { providerId: "minimax_oauth", name: "MiniMax OAuth", kind: "minimax-oauth", active: true, enabled: true, hasApiKey: false, models: [] },
      ],
    }));
    process.exit(0);
  };
  fs.writeFileSync(${JSON.stringify(probeStartedFile)}, "1");
  if (fs.existsSync(${JSON.stringify(probeReleaseFile)})) finish();
  const watcher = fs.watch(${JSON.stringify(root)}, () => {
    if (fs.existsSync(${JSON.stringify(probeReleaseFile)})) {
      watcher.close();
      finish();
    }
  });
}
if (args[0] === "acp") {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } } },
      }) + "\\n");
    } else if (msg.method === "session/new") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          sessionId: "mvs_race_1",
          configOptions: [
            {
              id: "model",
              type: "select",
              name: "Model",
              category: "model",
              currentValue: "minimax/MiniMax-M4",
              options: [
                {
                  value: "minimax/MiniMax-M4",
                  name: "M4",
                  _meta: { "minimax-code/model": { providerName: "MiniMax", contextLimit: 400000 } },
                },
              ],
            },
          ],
        },
      }) + "\\n");
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "mvs_race_1",
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands: [
              { name: "compact", description: "Compact conversation" },
              { name: "t3lab-dev", description: "[Skill] Fork router", input: { hint: "[instructions]" } },
            ],
          },
        },
      }) + "\\n");
    } else if (msg.method === "session/close") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
    }
  });
  rl.on("close", () => process.exit(0));
}
`,
        );

        const instance = yield* McodeDriver.create({
          instanceId: ProviderInstanceId.make("mcode-race"),
          displayName: "MiniMax Code",
          accentColor: undefined,
          environment: [{ name: "HOME", value: home, sensitive: false }],
          enabled: true,
          config: {
            ...McodeDriver.defaultConfig(),
            enabled: true,
            binaryPath: fakeBin,
          },
        });

        // Start a passive probe and wait via fs.watch until `provider list` is mid-flight.
        const probeStartedWaiter = yield* Effect.forkChild(
          fs.watch(root).pipe(
            Stream.filterEffect(() => fs.exists(probeStartedFile)),
            Stream.runHead,
          ),
        );
        yield* Effect.yieldNow;
        const slowProbeFiber = yield* Effect.forkChild(instance.snapshot.refresh);
        if (!(yield* fs.exists(probeStartedFile))) {
          yield* Fiber.join(probeStartedWaiter);
        }
        assert.isTrue(yield* fs.exists(probeStartedFile));

        // While the passive probe is suspended, open a real ACP session that advertises M4 + skill.
        const liveSkillWaiter = yield* Effect.forkChild(
          instance.snapshot.streamChanges.pipe(
            Stream.filter(
              (snapshot) =>
                snapshot.models.some((model) => model.slug === "minimax/MiniMax-M4") &&
                snapshot.skills.some((skill) => skill.name === "t3lab-dev"),
            ),
            Stream.runHead,
          ),
        );
        yield* Effect.yieldNow;
        yield* Effect.gen(function* () {
          const harness = yield* AdapterHarness.open(instance.orchestrationAdapter, {
            cwd: root,
            runtimeMode: "approval-required",
            modelSelection: { instanceId: instance.instanceId, model: "default" },
          });
          yield* harness.ensureThread();
          yield* Fiber.join(liveSkillWaiter);
        }).pipe(Effect.scoped);

        // Now release the older passive probe and confirm live models + skills survive intact,
        // and that authoritative catalog clears `modelsIncomplete`.
        yield* fs.writeFileString(probeReleaseFile, "1");
        const finalSnapshot = yield* Fiber.join(slowProbeFiber);
        assert.isTrue(finalSnapshot.models.some((model) => model.slug === "minimax/MiniMax-M4"));
        assert.isTrue(finalSnapshot.skills.some((skill) => skill.name === "t3lab-dev"));
        assert.isUndefined(finalSnapshot.modelsIncomplete);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live(
    "publishes negotiated nativeSessions capabilities and -32000 auth rejection from listSessions into the instance snapshot",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-driver-sessions-" });
        const home = path.join(root, "home");
        const oauthDir = path.join(home, ".minimax", "auth", "prod", "cn", "mcode-public");
        const rejectFlag = path.join(root, "reject.flag");
        yield* fs.makeDirectory(oauthDir, { recursive: true });
        yield* fs.writeFileString(path.join(oauthDir, "auth.json"), '{"present":true}');

        const fakeBin = yield* writeFakeMcodeScript(
          root,
          `
import * as fs from "node:fs";
import * as readline from "node:readline";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("0.8.9");
  process.exit(0);
}
if (args[0] === "provider" && args[1] === "list") {
  console.log(JSON.stringify({
    minimaxModelSource: "oauth",
    providers: [
      { providerId: "minimax_oauth", name: "MiniMax OAuth", kind: "minimax-oauth", active: true, enabled: true, hasApiKey: false, models: [] },
    ],
  }));
  process.exit(0);
}
if (args[0] === "acp") {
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
          agentCapabilities: { loadSession: false, sessionCapabilities: { list: {} } },
        },
      }) + "\\n");
    } else if (msg.method === "session/list") {
      if (fs.existsSync(${JSON.stringify(rejectFlag)})) {
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32000, message: "Session list auth expired" },
        }) + "\\n");
      } else {
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { sessions: [] },
        }) + "\\n");
      }
    }
  });
  rl.on("close", () => process.exit(0));
}
`,
        );

        const instance = yield* McodeDriver.create({
          instanceId: ProviderInstanceId.make("mcode-sessions"),
          displayName: "MiniMax Code",
          accentColor: undefined,
          environment: [{ name: "HOME", value: home, sensitive: false }],
          enabled: true,
          config: { ...McodeDriver.defaultConfig(), enabled: true, binaryPath: fakeBin },
        });

        const initial = yield* instance.snapshot.refresh;
        assert.deepEqual(initial.nativeSessions, { canList: true, canLoad: true, canResume: true });

        // Listing negotiates loadSession=false and resume=undefined and publishes them into snapshot.
        const downgradedWaiter = yield* Effect.forkChild(
          instance.snapshot.streamChanges.pipe(
            Stream.filter((snapshot) => snapshot.nativeSessions?.canLoad === false),
            Stream.runHead,
          ),
        );
        yield* Effect.yieldNow;
        yield* instance.acpSessionManagement!.listSessions({ cwd: root });
        const downgraded = yield* Fiber.join(downgradedWaiter);
        assert.equal(downgraded._tag, "Some");
        if (downgraded._tag === "Some") {
          assert.deepEqual(downgraded.value.nativeSessions, {
            canList: true,
            canLoad: false,
            canResume: false,
          });
        }

        // Routine authenticated passive refresh must NOT discard listSessions updates or rejections.
        yield* instance.snapshot.refresh;

        // Subsequent -32000 on session/list flips snapshot to unauthenticated and drops nativeSessions.
        yield* fs.writeFileString(rejectFlag, "1");
        const unauthWaiter = yield* Effect.forkChild(
          instance.snapshot.streamChanges.pipe(
            Stream.filter((snapshot) => snapshot.auth.status === "unauthenticated"),
            Stream.runHead,
          ),
        );
        yield* Effect.yieldNow;
        const err = yield* instance
          .acpSessionManagement!.listSessions({ cwd: root })
          .pipe(Effect.flip);
        assert.equal(err.reason, "authentication_failed");
        const unauth = yield* Fiber.join(unauthWaiter);
        assert.equal(unauth._tag, "Some");
        if (unauth._tag === "Some") {
          assert.isUndefined(unauth.value.nativeSessions);
          assert.equal(unauth.value.auth.canLogout, false);
        }
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live(
    "refreshes sibling instances sharing one canonical profile when one instance logs out",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-driver-siblings-" });
        const home = path.join(root, "home");
        const oauthDir = path.join(home, ".minimax", "auth", "prod", "cn", "mcode-public");
        const oauthFile = path.join(oauthDir, "auth.json");
        yield* fs.makeDirectory(oauthDir, { recursive: true });
        yield* fs.writeFileString(oauthFile, '{"present":true}');

        const fakeBin = yield* writeFakeMcodeScript(
          root,
          `
import * as fs from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("0.8.9");
  process.exit(0);
}
if (args[0] === "provider" && args[1] === "list") {
  console.log(JSON.stringify({
    minimaxModelSource: "oauth",
    providers: [
      { providerId: "minimax_oauth", name: "MiniMax OAuth", kind: "minimax-oauth", active: true, enabled: true, hasApiKey: false, models: [] },
    ],
  }));
  process.exit(0);
}
if (args[0] === "logout") {
  try { fs.unlinkSync(${JSON.stringify(oauthFile)}); } catch {}
  console.log("Signed out.");
  process.exit(0);
}
`,
        );

        const instanceA = yield* McodeDriver.create({
          instanceId: ProviderInstanceId.make("mcode-sib-a"),
          displayName: "MiniMax A",
          accentColor: undefined,
          environment: [{ name: "HOME", value: home, sensitive: false }],
          enabled: true,
          config: { ...McodeDriver.defaultConfig(), enabled: true, binaryPath: fakeBin },
        });
        const instanceB = yield* McodeDriver.create({
          instanceId: ProviderInstanceId.make("mcode-sib-b"),
          displayName: "MiniMax B",
          accentColor: undefined,
          environment: [{ name: "HOME", value: home, sensitive: false }],
          enabled: true,
          config: { ...McodeDriver.defaultConfig(), enabled: true, binaryPath: fakeBin },
        });

        const readyA = yield* instanceA.snapshot.refresh;
        const readyB = yield* instanceB.snapshot.refresh;
        assert.equal(readyA.auth.status, "authenticated");
        assert.equal(readyB.auth.status, "authenticated");
        assert.isDefined(readyB.nativeSessions);

        yield* instanceA.auth!.logout(Effect.void);

        const afterA = yield* instanceA.snapshot.getSnapshot;
        const afterB = yield* instanceB.snapshot.getSnapshot;
        assert.equal(afterA.auth.status, "unauthenticated");
        assert.equal(afterB.auth.status, "unauthenticated");
        assert.isUndefined(afterB.nativeSessions);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
