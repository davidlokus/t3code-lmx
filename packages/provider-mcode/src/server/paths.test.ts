import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  buildMcodeAcpArgs,
  buildMcodeProfileCliArgs,
  DEFAULT_MCODE_BINARY,
  isValidMcodeProfileName,
  MCODE_API_KEY_ENV,
  resolveMcodeAuthMethodId,
  resolveMcodeDataDir,
  resolveMcodeExecutable,
  sanitizeMcodeEnvironment,
} from "./paths.ts";

describe("MiniMax Code paths and launch args", () => {
  it("validates profile names using mcode 0.8.9 rules and rejects traversal or Windows device names", () => {
    assert.isTrue(isValidMcodeProfileName("default"));
    assert.isTrue(isValidMcodeProfileName("work"));
    assert.isTrue(isValidMcodeProfileName("Team_A.1-prod"));
    assert.isTrue(isValidMcodeProfileName("a".repeat(64)));

    assert.isFalse(isValidMcodeProfileName(""));
    assert.isFalse(isValidMcodeProfileName("a".repeat(65)));
    assert.isFalse(isValidMcodeProfileName("../escape"));
    assert.isFalse(isValidMcodeProfileName("foo..bar"));
    assert.isFalse(isValidMcodeProfileName("trailing."));
    assert.isFalse(isValidMcodeProfileName(".leading"));
    assert.isFalse(isValidMcodeProfileName("-leading"));
    assert.isFalse(isValidMcodeProfileName("has space"));
    assert.isFalse(isValidMcodeProfileName("CON"));
    assert.isFalse(isValidMcodeProfileName("nul.txt"));
    assert.isFalse(isValidMcodeProfileName("com1"));
    assert.isFalse(isValidMcodeProfileName("LPT9.log"));
  });

  it("builds ACP args cleanly for default, named profile, PTC modes, and extra flags", () => {
    assert.deepEqual(buildMcodeAcpArgs({}), {
      ok: true,
      args: ["acp"],
      profile: undefined,
      hasExplicitProfile: false,
    });
    assert.deepEqual(buildMcodeAcpArgs({ profile: "default", ptcMode: "" }), {
      ok: true,
      args: ["acp"],
      profile: "default",
      hasExplicitProfile: true,
    });
    assert.deepEqual(
      buildMcodeAcpArgs({ profile: "default", ptcMode: "" }, { MINIMAX_PROFILE: "work" }),
      {
        ok: true,
        args: ["acp", "--profile", "default"],
        profile: "default",
        hasExplicitProfile: true,
      },
    );
    assert.deepEqual(buildMcodeAcpArgs({ profile: "work", ptcMode: "disabled" }), {
      ok: true,
      args: ["acp", "--profile", "work", "--no-ptc"],
      profile: "work",
      hasExplicitProfile: true,
    });
    assert.deepEqual(
      buildMcodeAcpArgs({ profile: "cn-pro", ptcMode: "enabled", launchArgs: "--debug" }),
      {
        ok: true,
        args: ["acp", "--profile", "cn-pro", "--ptc", "--debug"],
        profile: "cn-pro",
        hasExplicitProfile: true,
      },
    );
    assert.deepEqual(buildMcodeAcpArgs({ launchArgs: "--profile=staging --no-ptc" }), {
      ok: true,
      args: ["acp", "--profile=staging", "--no-ptc"],
      profile: "staging",
      hasExplicitProfile: true,
    });
    assert.deepEqual(buildMcodeProfileCliArgs(undefined), []);
    assert.deepEqual(buildMcodeProfileCliArgs("default"), []);
    assert.deepEqual(buildMcodeProfileCliArgs("default", { MINIMAX_PROFILE: "work" }), [
      "--profile",
      "default",
    ]);
    assert.deepEqual(buildMcodeProfileCliArgs("work"), ["--profile", "work"]);

    assert.equal(resolveMcodeAuthMethodId("", { [MCODE_API_KEY_ENV]: "secret" }), undefined);
    assert.equal(resolveMcodeAuthMethodId("cn", {}), undefined);
    assert.equal(
      resolveMcodeAuthMethodId("cn", { [MCODE_API_KEY_ENV]: "secret" }),
      "minimax-code-api-key",
    );
    assert.equal(
      resolveMcodeAuthMethodId("global", { [MCODE_API_KEY_ENV]: "secret" }),
      "minimax-code-api-key-global",
    );
  });

  it("fails fast on invalid profile names or conflicting launch arguments", () => {
    const traversal = buildMcodeAcpArgs({ profile: "../escape" });
    assert.isFalse(traversal.ok);

    const reserved = buildMcodeAcpArgs({ profile: "CON" });
    assert.isFalse(reserved.ok);

    const profileConflict = buildMcodeAcpArgs({
      profile: "work",
      launchArgs: "--profile other",
    });
    assert.isFalse(profileConflict.ok);
    if (!profileConflict.ok) {
      assert.include(profileConflict.message, "--profile");
    }

    const defaultProfileConflict = buildMcodeAcpArgs({
      profile: "default",
      launchArgs: "--profile=work",
    });
    assert.isFalse(defaultProfileConflict.ok);

    const ptcConflict = buildMcodeAcpArgs({
      ptcMode: "enabled",
      launchArgs: "--no-ptc",
    });
    assert.isFalse(ptcConflict.ok);
    if (!ptcConflict.ok) {
      assert.include(ptcConflict.message, "--ptc");
    }

    const missingLaunchProfile = buildMcodeAcpArgs({ launchArgs: "--profile" });
    assert.isFalse(missingLaunchProfile.ok);

    const invalidLaunchProfile = buildMcodeAcpArgs({ launchArgs: "--profile=bad..name" });
    assert.isFalse(invalidLaunchProfile.ok);
  });

  it.effect("resolves default and named profile data directories", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const home = "/tmp/mcode-home";
      assert.equal(
        yield* resolveMcodeDataDir(undefined, { homeDir: home }),
        path.join(home, ".minimax"),
      );
      assert.equal(yield* resolveMcodeDataDir("", { homeDir: home }), path.join(home, ".minimax"));
      assert.equal(
        yield* resolveMcodeDataDir("default", { homeDir: home }),
        path.join(home, ".minimax"),
      );
      assert.equal(
        yield* resolveMcodeDataDir("work", { homeDir: home }),
        path.join(home, ".minimax-work"),
      );
      assert.isNull(yield* resolveMcodeDataDir("../escape", { homeDir: home }));

      // Mirrors mcode 0.8.9 precedence: MINIMAX_DATA_DIR / MAVIS_DATA_DIR > explicit profile > MINIMAX_PROFILE.
      assert.equal(
        yield* resolveMcodeDataDir(undefined, {
          homeDir: home,
          environment: { MINIMAX_PROFILE: "staging" },
        }),
        path.join(home, ".minimax-staging"),
      );
      assert.equal(
        yield* resolveMcodeDataDir("default", {
          homeDir: home,
          environment: { MINIMAX_PROFILE: "staging" },
        }),
        path.join(home, ".minimax"),
      );
      assert.equal(
        yield* resolveMcodeDataDir("work", {
          homeDir: home,
          environment: { MINIMAX_DATA_DIR: "~/custom-minimax" },
        }),
        path.resolve(path.join(home, "custom-minimax")),
      );
      assert.equal(
        yield* resolveMcodeDataDir("work", {
          homeDir: home,
          environment: { MAVIS_DATA_DIR: "/var/tmp/mavis-dir" },
        }),
        path.resolve("/var/tmp/mavis-dir"),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "strips ambient MCODE_PROVIDER_API_KEY and inherited profile overrides when instance isolates profile",
    () =>
      Effect.gen(function* () {
        const hostEnv: NodeJS.ProcessEnv = {
          PATH: "/usr/bin",
          [MCODE_API_KEY_ENV]: "ambient-host-key",
          MINIMAX_PROFILE: "ambient-profile",
          MINIMAX_DATA_DIR: "/ambient/data",
          MAVIS_DATA_DIR: "/ambient/mavis",
        };

        const defaultProfileEnv = yield* sanitizeMcodeEnvironment([], hostEnv, {
          profile: "default",
        });
        assert.isUndefined(defaultProfileEnv[MCODE_API_KEY_ENV]);
        assert.isUndefined(defaultProfileEnv.MINIMAX_PROFILE);
        assert.isUndefined(defaultProfileEnv.MINIMAX_DATA_DIR);
        assert.isUndefined(defaultProfileEnv.MAVIS_DATA_DIR);

        const configuredKeyEnv = yield* sanitizeMcodeEnvironment(
          [{ name: MCODE_API_KEY_ENV, value: "instance-key", sensitive: true }],
          hostEnv,
          { profile: "work" },
        );
        assert.equal(configuredKeyEnv[MCODE_API_KEY_ENV], "instance-key");
        assert.isUndefined(configuredKeyEnv.MINIMAX_PROFILE);

        // Unset profile inherits host MINIMAX_PROFILE while still stripping ambient API key.
        const unsetProfileEnv = yield* sanitizeMcodeEnvironment([], hostEnv, {});
        assert.isUndefined(unsetProfileEnv[MCODE_API_KEY_ENV]);
        assert.equal(unsetProfileEnv.MINIMAX_PROFILE, "ambient-profile");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "resolves explicit binaryPath, PATH hits, and symlinked POSIX shim without guessing release directories",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcode-paths-" });

        // 1. Explicit binary path expands ~ and takes precedence over PATH and shim.
        assert.equal(
          yield* resolveMcodeExecutable("~/custom/mcode", {
            environment: { PATH: "", HOME: home },
            homeDir: home,
          }),
          path.join(home, "custom", "mcode"),
        );

        // 2. When absent from PATH and shim, returns literal "mcode".
        assert.equal(
          yield* resolveMcodeExecutable("mcode", {
            environment: { PATH: "", HOME: home },
            homeDir: home,
          }),
          DEFAULT_MCODE_BINARY,
        );

        // 3. Symlinked ~/.minimax-code/bin/mcode shim is followed and resolved when PATH lacks mcode.
        const targetDir = path.join(home, "dotfiles");
        const targetBin = path.join(targetDir, "mcode-real");
        const shimDir = path.join(home, ".minimax-code", "bin");
        const shimPath = path.join(shimDir, "mcode");
        yield* fs.makeDirectory(targetDir, { recursive: true });
        yield* fs.makeDirectory(shimDir, { recursive: true });
        yield* fs.writeFileString(targetBin, "#!/bin/sh\nexit 0\n");
        yield* fs.chmod(targetBin, 0o755);
        yield* fs.symlink(targetBin, shimPath);

        assert.equal(
          yield* resolveMcodeExecutable("mcode", {
            environment: { PATH: "", HOME: home },
            homeDir: home,
          }),
          shimPath,
        );

        // 4. PATH hit takes precedence over the home shim.
        const pathBinDir = path.join(home, "bin");
        const pathBin = path.join(pathBinDir, "mcode");
        yield* fs.makeDirectory(pathBinDir, { recursive: true });
        yield* fs.writeFileString(pathBin, "#!/bin/sh\nexit 0\n");
        yield* fs.chmod(pathBin, 0o755);

        assert.equal(
          yield* resolveMcodeExecutable("mcode", {
            environment: { PATH: pathBinDir, HOME: home },
            homeDir: home,
          }),
          pathBin,
        );

        // 5. Broken symlink shim fails closed back to literal "mcode".
        yield* fs.remove(targetBin);
        assert.equal(
          yield* resolveMcodeExecutable("mcode", {
            environment: { PATH: "", HOME: home },
            homeDir: home,
          }),
          DEFAULT_MCODE_BINARY,
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
