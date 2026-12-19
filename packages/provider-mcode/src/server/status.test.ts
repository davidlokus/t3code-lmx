import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { McodeSettings } from "../settings.ts";
import {
  checkMcodeProviderStatus,
  refreshMcodeProviderCatalog,
  resolveMcodePassiveAuth,
} from "./status.ts";

const testLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const decodeMcodeSettings = Schema.decodeSync(McodeSettings);

const writeFakeMcodeScript = Effect.fn("writeFakeMcodeScript")(function* (
  dir: string,
  body: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scriptPath = path.join(dir, "fake-mcode.mjs");
  yield* fs.writeFileString(scriptPath, `#!${process.execPath}\n${body}\n`);
  yield* fs.chmod(scriptPath, 0o755);
  return scriptPath;
});

describe("MiniMax Code passive status probe and on-demand refresh", () => {
  it("never treats minimax_oauth.active alone as authenticated in an empty HOME", () => {
    const emptyHomeList = {
      minimaxModelSource: "oauth",
      providers: [
        {
          providerId: "minimax_oauth",
          name: "MiniMax OAuth",
          kind: "minimax-oauth",
          active: true,
          enabled: true,
          hasApiKey: false,
          models: [],
        },
      ],
      passiveModels: [],
      contextLimitsBySlug: new Map<string, number>(),
    };

    assert.deepEqual(
      resolveMcodePassiveAuth({
        environment: {},
        parsedList: emptyHomeList,
        oauthFingerprint: null,
      }),
      { auth: { status: "unauthenticated", canLogout: false }, pendingApiKeySignIn: false },
    );
    assert.deepEqual(
      resolveMcodePassiveAuth({
        environment: {},
        parsedList: emptyHomeList,
        oauthFingerprint: "/tmp/auth.json:100:20",
      }),
      {
        auth: { status: "authenticated", type: "oauth", label: "MiniMax account", canLogout: true },
        pendingApiKeySignIn: false,
      },
    );
    // Bare MCODE_PROVIDER_API_KEY without apiKeyRegion never claims authenticated.
    assert.deepEqual(
      resolveMcodePassiveAuth({
        environment: { MCODE_PROVIDER_API_KEY: "test-key" },
        apiKeyRegion: "",
        parsedList: emptyHomeList,
        oauthFingerprint: null,
      }),
      { auth: { status: "unauthenticated", canLogout: false }, pendingApiKeySignIn: false },
    );
    // With apiKeyRegion configured on a fresh profile, reports pending sign-in (status: unknown), never authenticated.
    assert.deepEqual(
      resolveMcodePassiveAuth({
        environment: { MCODE_PROVIDER_API_KEY: "test-key" },
        apiKeyRegion: "cn",
        parsedList: emptyHomeList,
        oauthFingerprint: null,
      }),
      {
        auth: { status: "unknown", type: "api_key", label: "MiniMax API key", canLogout: false },
        pendingApiKeySignIn: true,
      },
    );
  });

  it.live(
    "passive status runs only --version and provider list --json (never acp), follows symlinked OAuth files, and discovers custom models",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-status-" });
        const home = path.join(root, "home");
        const callsLog = path.join(root, "calls.log");
        yield* fs.makeDirectory(home, { recursive: true });

        const fakeBin = yield* writeFakeMcodeScript(
          root,
          `
import * as fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify(args) + "\\n");
if (args[0] === "--version") {
  console.log("0.8.9");
  process.exit(0);
}
if (args[0] === "provider" && args[1] === "list") {
  console.log(JSON.stringify({
    minimaxModelSource: "oauth",
    providers: [
      { providerId: "minimax_oauth", name: "MiniMax OAuth", kind: "minimax-oauth", active: true, enabled: true, hasApiKey: false, models: [] },
      { providerId: "custom_provider:deepseek", name: "DeepSeek", kind: "custom", active: false, enabled: true, hasApiKey: true, models: [{ modelId: "deepseek-v4-pro", displayName: "DeepSeek V4 Pro", contextLimit: 1000000 }] },
    ],
  }));
  process.exit(0);
}
if (args[0] === "acp") {
  console.error("ACP must never be invoked by passive status probes");
  process.exit(99);
}
process.exit(1);
`,
        );

        const settings = decodeMcodeSettings({
          enabled: true,
          binaryPath: fakeBin,
          profile: "work",
        });

        // Without OAuth file in ~/.minimax-work, passive probe reports unauthenticated (never trusts active: true).
        const unauthSnapshot = yield* checkMcodeProviderStatus(settings, { HOME: home, PATH: "" });
        assert.isTrue(unauthSnapshot.installed);
        assert.equal(unauthSnapshot.version, "0.8.9");
        assert.equal(unauthSnapshot.status, "error");
        assert.equal(unauthSnapshot.auth.status, "unauthenticated");
        assert.equal(unauthSnapshot.setup?.canAuthenticate, true);
        assert.isUndefined(unauthSnapshot.nativeSessions);
        assert.deepEqual(
          unauthSnapshot.models.map((m) => m.slug),
          ["default", "custom_provider:deepseek/deepseek-v4-pro"],
        );

        // Symlinked non-empty auth.json in ~/.minimax-work/auth/prod/cn/mcode-public/auth.json authenticates passively.
        const dotfilesDir = path.join(root, "dotfiles");
        const realAuth = path.join(dotfilesDir, "auth.json");
        const oauthDir = path.join(home, ".minimax-work", "auth", "prod", "cn", "mcode-public");
        yield* fs.makeDirectory(dotfilesDir, { recursive: true });
        yield* fs.makeDirectory(oauthDir, { recursive: true });
        yield* fs.writeFileString(realAuth, '{"present":true}');
        yield* fs.symlink(realAuth, path.join(oauthDir, "auth.json"));

        const readySnapshot = yield* checkMcodeProviderStatus(settings, { HOME: home, PATH: "" });
        assert.equal(readySnapshot.status, "ready");
        assert.equal(readySnapshot.auth.status, "authenticated");
        assert.equal(readySnapshot.auth.type, "oauth");
        assert.equal(readySnapshot.auth.canLogout, true);
        assert.equal(readySnapshot.setup?.canAuthenticate, true);
        assert.deepEqual(readySnapshot.nativeSessions, {
          canList: true,
          canLoad: true,
          canResume: true,
        });

        // Explicit apiKeyRegion + MCODE_PROVIDER_API_KEY override disables interactive sign-in and logout.
        const overriddenSnapshot = yield* checkMcodeProviderStatus(
          decodeMcodeSettings({
            enabled: true,
            binaryPath: fakeBin,
            profile: "work",
            apiKeyRegion: "cn",
          }),
          { HOME: home, PATH: "", MCODE_PROVIDER_API_KEY: "sk-configured" },
        );
        assert.equal(overriddenSnapshot.setup?.canAuthenticate, false);
        assert.equal(overriddenSnapshot.auth.canLogout, false);
        assert.equal(readySnapshot.showInteractionModeToggle, true);
        assert.equal(readySnapshot.supportsConversationRollback, false);
        assert.equal(readySnapshot.reportsContextWindow, true);

        const loggedCalls = (yield* fs.readFileString(callsLog))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as ReadonlyArray<string>);
        assert.isFalse(loggedCalls.some((args) => args[0] === "acp"));
        assert.isTrue(
          loggedCalls.some(
            (args) =>
              args[0] === "provider" &&
              args[1] === "list" &&
              args.includes("--profile") &&
              args.includes("work"),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live(
    "refreshMcodeProviderCatalog runs isolated initialize -> session/new(mcpServers: []) -> session/close and exits on stdin EOF",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-refresh-test-" });
        const eventsLog = path.join(root, "acp-events.log");

        const fakeBin = yield* writeFakeMcodeScript(
          root,
          `
import * as fs from "node:fs";
import * as readline from "node:readline";
const log = (entry) => fs.appendFileSync(${JSON.stringify(eventsLog)}, JSON.stringify(entry) + "\\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  log({ method: msg.method, params: msg.params });
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "minimax-code", title: "MiniMax Code", version: "0.8.9" },
        agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } },
      },
    }) + "\\n");
  } else if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "mvs_refresh_1",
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
                _meta: {
                  "minimax-code/model": {
                    providerId: "minimax",
                    modelId: "MiniMax-M4",
                    providerName: "MiniMax",
                    contextLimit: 400000,
                    contextWindowOptions: [400000, 1000000],
                    contextWindowOptionHints: { "1000000": "higher_usage" },
                    thinking: { mode: "forced_on", defaultEffort: "default", effortOptions: ["default", "high", "max"] },
                  },
                },
              },
            ],
          },
        ],
      },
    }) + "\\n");
  } else if (msg.method === "session/close") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
  }
});
let closedLogged = false;
const finish = (reason) => {
  if (!closedLogged) {
    closedLogged = true;
    log({ event: "child_closed", reason });
  }
  process.exit(0);
};
rl.on("close", () => finish("stdin_eof"));
process.on("SIGTERM", () => finish("sigterm"));
`,
        );

        const settings = decodeMcodeSettings({
          enabled: true,
          binaryPath: fakeBin,
        });

        // Subscribe before spawning so a fast child exiting on stdin EOF or SIGTERM never races fs.watch.
        const hasChildClosed = fs.readFileString(eventsLog).pipe(
          Effect.map((content) =>
            content
              .trim()
              .split("\n")
              .filter(Boolean)
              .some((line) => {
                try {
                  const parsed: unknown = JSON.parse(line);
                  return (
                    typeof parsed === "object" &&
                    parsed !== null &&
                    "event" in parsed &&
                    parsed.event === "child_closed"
                  );
                } catch {
                  return false;
                }
              }),
          ),
          Effect.orElseSucceed(() => false),
        );
        const childClosedWaiter = yield* Effect.forkChild(
          fs.watch(root).pipe(
            Stream.filterEffect(() => hasChildClosed),
            Stream.runHead,
          ),
        );
        yield* Effect.yieldNow;

        const outcome = yield* refreshMcodeProviderCatalog(settings, { HOME: root, PATH: "" });
        assert.isTrue(outcome.ok);
        if (outcome.ok) {
          assert.equal(outcome.currentModelId, "minimax/MiniMax-M4");
          assert.equal(outcome.models.length, 1);
          assert.equal(outcome.models[0]?.slug, "minimax/MiniMax-M4");
          assert.equal(outcome.models[0]?.subProvider, "MiniMax");
        }

        if (!(yield* hasChildClosed)) {
          yield* Fiber.join(childClosedWaiter);
        } else {
          yield* Fiber.interrupt(childClosedWaiter);
        }
        assert.isTrue(yield* hasChildClosed);

        const recorded = (yield* fs.readFileString(eventsLog))
          .trim()
          .split("\n")
          .map(
            (line) =>
              JSON.parse(line) as {
                method?: string;
                params?: { mcpServers?: unknown[] };
                event?: string;
              },
          );
        assert.deepEqual(
          recorded.filter((entry) => entry.method !== undefined).map((entry) => entry.method),
          ["initialize", "session/new", "session/close"],
        );
        const sessionNew = recorded.find((entry) => entry.method === "session/new");
        assert.deepEqual(sessionNew?.params?.mcpServers, []);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live(
    "eagerly authenticates via ACP authenticate even on an already signed-in profile when apiKeyRegion and MCODE_PROVIDER_API_KEY are set",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-apikey-auth-" });
        const eventsLog = path.join(root, "acp-auth.log");

        // Simulates a profile that already had OAuth credentials (session/new would succeed even
        // without authenticate), proving authenticate still runs eagerly to apply the new key/region.
        const fakeBin = yield* writeFakeMcodeScript(
          root,
          `
import * as fs from "node:fs";
import * as readline from "node:readline";
let appliedApiKey = false;
const log = (entry) => fs.appendFileSync(${JSON.stringify(eventsLog)}, JSON.stringify(entry) + "\\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  log({ method: msg.method, params: msg.params, hasEnvKey: Boolean(process.env.MCODE_PROVIDER_API_KEY) });
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "minimax-code", title: "MiniMax Code", version: "0.8.9" },
        authMethods: [
          { type: "env_var", id: "minimax-code-api-key", name: "Use a MiniMax API key (Mainland China)" },
        ],
        agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } },
      },
    }) + "\\n");
  } else if (msg.method === "authenticate") {
    if (msg.params?.methodId === "minimax-code-api-key" && process.env.MCODE_PROVIDER_API_KEY === "test-minimax-key") {
      appliedApiKey = true;
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
    } else {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Bad auth" } }) + "\\n");
    }
  } else if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "mvs_key_1",
        configOptions: [
          {
            id: "model",
            type: "select",
            name: "Model",
            category: "model",
            currentValue: appliedApiKey ? "minimax/MiniMax-M4" : "stale-oauth-model",
            options: [{ value: appliedApiKey ? "minimax/MiniMax-M4" : "stale-oauth-model", name: "M4" }],
          },
        ],
      },
    }) + "\\n");
  } else if (msg.method === "session/close") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
  }
});
rl.on("close", () => process.exit(0));
`,
        );

        const settings = decodeMcodeSettings({
          enabled: true,
          binaryPath: fakeBin,
          apiKeyRegion: "cn",
        });

        const outcome = yield* refreshMcodeProviderCatalog(settings, {
          HOME: root,
          PATH: "",
          MCODE_PROVIDER_API_KEY: "test-minimax-key",
        });
        assert.isTrue(outcome.ok);
        if (outcome.ok) {
          assert.equal(outcome.currentModelId, "minimax/MiniMax-M4");
          assert.equal(outcome.models.length, 1);
        }

        const recorded = (yield* fs.readFileString(eventsLog))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { method?: string; params?: { methodId?: string } });
        assert.deepEqual(
          recorded.map((entry) => entry.method),
          ["initialize", "authenticate", "session/new", "session/close"],
        );
        assert.equal(
          recorded.find((entry) => entry.method === "authenticate")?.params?.methodId,
          "minimax-code-api-key",
        );
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
