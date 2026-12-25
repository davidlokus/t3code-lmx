import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { McodeSettings } from "../settings.ts";
import { makeMcodeAuth } from "./auth.ts";

const decodeSettings = Schema.decodeSync(McodeSettings);
const testLayer = Layer.mergeAll(AdapterHarness.testLayer());

const writeFakeMcodeScript = Effect.fn("writeFakeMcodeAuthScript")(function* (
  dir: string,
  body: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scriptPath = path.join(dir, "fake-mcode-auth.mjs");
  yield* fs.writeFileString(scriptPath, `#!${process.execPath}\n${body}\n`);
  yield* fs.chmod(scriptPath, 0o755);
  return scriptPath;
});

describe("makeMcodeAuth", () => {
  it.live(
    "streams China and Global device-code OAuth interactions, passes --profile, and calls onChanged on completion",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-auth-oauth-" });
        const argvLog = path.join(root, "argv.log");
        const gateFile = path.join(root, "approve.gate");

        const fakeBin = yield* writeFakeMcodeScript(
          root,
          `
import * as fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(args) + "\\n");
if (args[0] === "login") {
  const isGlobal = args.includes("global");
  const host = isGlobal ? "account.minimax.io" : "account.minimax.cn";
  const code = isGlobal ? "GLOB-9999" : "38D5-CUU9";
  process.stdout.write("\\x1b[36mOpen:\\x1b[0m https://" + host + "/oauth-authorize?user_code=" + code + "\\n");
  process.stdout.write("Code: " + code + "\\nWaiting for authorization…\\n");
  const poll = setInterval(() => {
    if (fs.existsSync(${JSON.stringify(gateFile)})) {
      clearInterval(poll);
      process.exit(0);
    }
  }, 20);
} else if (args[0] === "logout") {
  process.stdout.write("Signed out.\\n");
  process.exit(0);
}
`,
        );

        const changedCount = yield* Ref.make(0);
        const controller = yield* makeMcodeAuth({
          instanceId: ProviderInstanceId.make("mcode-work"),
          enabled: true,
          settings: decodeSettings({ enabled: true, binaryPath: fakeBin, profile: "work" }),
          processEnv: { HOME: root, PATH: "" },
          onChanged: () => Ref.update(changedCount, (n) => n + 1),
        });

        assert.equal(controller.credentialBinding?.owner, "provider");
        assert.include(controller.credentialBinding?.key ?? "", ".minimax-work");

        const owner = "client-1";
        yield* controller.start(owner, Effect.void, "minimax-oauth-global");

        const awaiting = yield* controller.subscribe(owner).pipe(
          Stream.filter((state) => state.interaction?.type === "deviceCode"),
          Stream.runHead,
        );
        assert.equal(awaiting._tag, "Some");
        if (awaiting._tag === "Some") {
          assert.equal(awaiting.value.interaction?.type, "deviceCode");
          if (awaiting.value.interaction?.type === "deviceCode") {
            assert.equal(
              awaiting.value.interaction.url,
              "https://account.minimax.io/oauth-authorize?user_code=GLOB-9999",
            );
            assert.equal(awaiting.value.interaction.userCode, "GLOB-9999");
          }
        }

        yield* fs.writeFileString(gateFile, "ok");

        const authenticated = yield* controller.subscribe(owner).pipe(
          Stream.filter((state) => state.phase === "succeeded"),
          Stream.runHead,
        );
        assert.equal(authenticated._tag, "Some");
        assert.equal(yield* Ref.get(changedCount), 1);

        const logoutState = yield* controller.logout(Effect.void);
        assert.equal(logoutState.phase, "idle");
        assert.equal(yield* Ref.get(changedCount), 2);

        const recordedCalls = (yield* fs.readFileString(argvLog))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as ReadonlyArray<string>);
        assert.deepEqual(recordedCalls, [
          ["login", "--no-browser", "--region", "global", "--profile", "work"],
          ["logout", "--profile", "work"],
        ]);
      }).pipe(Effect.provide(testLayer), Effect.scoped),
  );

  it.live(
    "passes MiniMax API key only via child env (never argv) and rejects non-https device code URLs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-auth-apikey-" });
        const recordedFile = path.join(root, "apikey-check.json");

        const fakeBin = yield* writeFakeMcodeScript(
          root,
          `
import * as fs from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "provider" && args[1] === "set-minimax-key") {
  const envFlagIdx = args.indexOf("--api-key-env");
  const envName = envFlagIdx >= 0 ? args[envFlagIdx + 1] : "";
  fs.writeFileSync(${JSON.stringify(recordedFile)}, JSON.stringify({
    args,
    envName,
    receivedKey: process.env[envName] ?? null,
  }));
  process.exit(0);
}
if (args[0] === "login") {
  process.stdout.write("Open: javascript:alert(1)\\nCode: BAD-1234\\n");
  process.exit(1);
}
`,
        );

        const changedCount = yield* Ref.make(0);
        const controller = yield* makeMcodeAuth({
          instanceId: ProviderInstanceId.make("mcode"),
          enabled: true,
          settings: decodeSettings({ enabled: true, binaryPath: fakeBin }),
          processEnv: { HOME: root, PATH: "" },
          onChanged: () => Ref.update(changedCount, (n) => n + 1),
        });

        const owner = "client-2";
        yield* controller.start(owner, Effect.void, "minimax-api-key");

        const credState = yield* controller.subscribe(owner).pipe(
          Stream.filter((state) => state.interaction?.type === "credentials"),
          Stream.runHead,
        );
        assert.equal(credState._tag, "Some");
        if (credState._tag === "Some") {
          const flowId = credState.value.flowId!;
          const interactionId = credState.value.interaction!.id;
          assert.isDefined(controller.respond);
          yield* controller.respond!(owner, {
            instanceId: ProviderInstanceId.make("mcode"),
            flowId,
            interactionId,
            response: { type: "credentials", values: { apiKey: "sk-secret-value-123" } },
          });
        }

        const done = yield* controller.subscribe(owner).pipe(
          Stream.filter((state) => state.phase === "succeeded"),
          Stream.runHead,
        );
        assert.equal(done._tag, "Some");
        assert.equal(yield* Ref.get(changedCount), 1);

        const captured = JSON.parse(yield* fs.readFileString(recordedFile)) as {
          args: string[];
          envName: string;
          receivedKey: string | null;
        };
        assert.equal(captured.receivedKey, "sk-secret-value-123");
        assert.isFalse(captured.args.some((arg) => arg.includes("sk-secret-value-123")));

        // Verify non-https Open: URL is never published as a deviceCode interaction and fails cleanly.
        let sawDeviceCode = false;
        yield* controller.start(owner, Effect.void, "minimax-oauth-cn");
        const failed = yield* controller.subscribe(owner).pipe(
          Stream.tap((state) =>
            Effect.sync(() => {
              if (state.interaction?.type === "deviceCode") sawDeviceCode = true;
            }),
          ),
          Stream.filter((state) => state.phase === "failed"),
          Stream.runHead,
        );
        assert.equal(failed._tag, "Some");
        assert.isFalse(sawDeviceCode);
      }).pipe(Effect.provide(testLayer), Effect.scoped),
  );

  it.live("terminates the spawned mcode login child process when the user cancels sign-in", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-auth-cancel-" });
      const terminatedFile = path.join(root, "terminated.flag");

      const fakeBin = yield* writeFakeMcodeScript(
        root,
        `
import * as fs from "node:fs";
const onStop = () => {
  fs.writeFileSync(${JSON.stringify(terminatedFile)}, "stopped");
  process.exit(0);
};
process.on("SIGTERM", onStop);
process.on("SIGINT", onStop);
process.stdout.write("Open: https://account.minimax.cn/oauth-authorize?user_code=CANC-0001\\nCode: CANC-0001\\n");
setInterval(() => {}, 1000);
`,
      );

      const controller = yield* makeMcodeAuth({
        instanceId: ProviderInstanceId.make("mcode"),
        enabled: true,
        settings: decodeSettings({ enabled: true, binaryPath: fakeBin }),
        processEnv: { HOME: root, PATH: "" },
        onChanged: () => Effect.void,
      });

      const owner = "client-cancel";
      yield* controller.start(owner, Effect.void, "minimax-oauth-cn");
      const awaitingCancel = yield* controller.subscribe(owner).pipe(
        Stream.filter((state) => state.interaction?.type === "deviceCode"),
        Stream.runHead,
      );
      assert.equal(awaitingCancel._tag, "Some");

      const stoppedWaiter = yield* Effect.forkChild(
        fs.watch(root).pipe(
          Stream.filterEffect(() => fs.exists(terminatedFile)),
          Stream.runHead,
        ),
      );
      yield* Effect.yieldNow;
      const cancelState = yield* controller.cancel(
        owner,
        awaitingCancel._tag === "Some" ? awaitingCancel.value.flowId! : "",
      );
      assert.equal(cancelState.phase, "cancelled");

      if (!(yield* fs.exists(terminatedFile))) {
        yield* Fiber.join(stoppedWaiter);
      }
      assert.isTrue(yield* fs.exists(terminatedFile));
    }).pipe(Effect.provide(testLayer), Effect.scoped),
  );

  it.live(
    "reassembles chunk-split device codes across interleaved stderr, canonicalizes uncreated symlink ancestors, and blocks interactive sign-in when API key override is active",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-auth-edges-" });
        const realParent = path.join(root, "real-home");
        const linkParent = path.join(root, "link-home");
        yield* fs.makeDirectory(realParent, { recursive: true });
        yield* fs.symlink(realParent, linkParent);

        const fakeBin = yield* writeFakeMcodeScript(
          root,
          `
process.stdout.write("Open: https://account.minimax.cn/oauth-authorize?user_code=SPLT-5678\\n");
process.stdout.write("Code: SPLT");
process.stderr.write("debug stderr noise\\n");
setTimeout(() => {
  process.stdout.write("-5678\\nWaiting...\\n");
  setTimeout(() => process.exit(0), 20);
}, 20);
`,
        );

        // Two instances pointing through real parent and symlinked parent before ~/.minimax-fresh exists
        // must resolve to the exact same canonical credentialBinding.key.
        const controllerReal = yield* makeMcodeAuth({
          instanceId: ProviderInstanceId.make("mcode-real"),
          enabled: true,
          settings: decodeSettings({ enabled: true, binaryPath: fakeBin, profile: "fresh" }),
          processEnv: { HOME: realParent, PATH: "" },
          onChanged: () => Effect.void,
        });
        const controllerLink = yield* makeMcodeAuth({
          instanceId: ProviderInstanceId.make("mcode-link"),
          enabled: true,
          settings: decodeSettings({ enabled: true, binaryPath: fakeBin, profile: "fresh" }),
          processEnv: { HOME: linkParent, PATH: "" },
          onChanged: () => Effect.void,
        });
        assert.equal(controllerReal.credentialBinding?.key, controllerLink.credentialBinding?.key);

        // Chunk-split device code must publish complete "SPLT-5678", never truncated "SPLT".
        const owner = "client-split";
        yield* controllerReal.start(owner, Effect.void, "minimax-oauth-cn");
        const deviceState = yield* controllerReal.subscribe(owner).pipe(
          Stream.filter((state) => state.interaction?.type === "deviceCode"),
          Stream.runHead,
        );
        assert.equal(deviceState._tag, "Some");
        if (deviceState._tag === "Some" && deviceState.value.interaction?.type === "deviceCode") {
          assert.equal(deviceState.value.interaction.userCode, "SPLT-5678");
        }
        yield* controllerReal.subscribe(owner).pipe(
          Stream.filter((state) => state.phase === "succeeded"),
          Stream.runHead,
        );

        // Instance with explicit apiKeyRegion + MCODE_PROVIDER_API_KEY must refuse interactive sign-in
        // and logout BEFORE invoking stopSessions.
        let stopSessionsCalls = 0;
        const trackStopSessions = Effect.sync(() => {
          stopSessionsCalls += 1;
        });
        const overridden = yield* makeMcodeAuth({
          instanceId: ProviderInstanceId.make("mcode-override"),
          enabled: true,
          settings: decodeSettings({ enabled: true, binaryPath: fakeBin, apiKeyRegion: "cn" }),
          processEnv: { HOME: realParent, PATH: "", MCODE_PROVIDER_API_KEY: "sk-configured" },
          onChanged: () => Effect.void,
        });
        const startErr = yield* overridden
          .start("client-override", trackStopSessions, "minimax-oauth-cn")
          .pipe(Effect.flip);
        assert.include(startErr.detail, "MCODE_PROVIDER_API_KEY");
        assert.equal(stopSessionsCalls, 0);

        // Controller with canLogout() === false must reject logout BEFORE invoking stopSessions.
        const nonOAuth = yield* makeMcodeAuth({
          instanceId: ProviderInstanceId.make("mcode-non-oauth"),
          enabled: true,
          settings: decodeSettings({ enabled: true, binaryPath: fakeBin }),
          processEnv: { HOME: realParent, PATH: "" },
          canLogout: () => Effect.succeed(false),
          onChanged: () => Effect.void,
        });
        const logoutErr = yield* nonOAuth.logout(trackStopSessions).pipe(Effect.flip);
        assert.include(logoutErr.detail, "MiniMax OAuth");
        assert.equal(stopSessionsCalls, 0);
      }).pipe(Effect.provide(testLayer), Effect.scoped),
  );
});
