// oxlint-disable effecttsgo/node-builtin-import -- tests create real temp directories and symlinks to verify path guards.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  checkRegularDirectorySafe,
  checkRegularFileSafe,
  isValidAgentId,
  isValidApprovalId,
  isValidCallId,
  isValidMessageId,
  listSubdirectoryNamesSafe,
  readJsonObjectSafe,
  resolveAndValidateAutoswarmHome,
} from "./paths.ts";

const makeTempDir = () =>
  Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-autoswarm-paths-"))),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );

describe("autoswarm paths & macOS TCC guard", () => {
  it("validates strict filesystem-safe IDs", () => {
    expect(isValidCallId("call_025aa45c")).toBe(true);
    expect(isValidCallId("call_ABCDEF")).toBe(false);
    expect(isValidCallId("../call_025aa45c")).toBe(false);
    expect(isValidAgentId("main_0123456789abcdef")).toBe(true);
    expect(isValidAgentId("call_0123456789abcdef")).toBe(true);
    expect(isValidApprovalId("approval_deadbeef")).toBe(true);
    expect(isValidMessageId("msg_deadbeef")).toBe(true);
  });

  it.effect(
    "resolves precedence configuredHomePath > AUTOSWARM_HOME > platform default without creating missing dirs",
    () =>
      Effect.gen(function* () {
        const root = yield* makeTempDir();
        const fileSystem = yield* FileSystem.FileSystem;
        const fakeHome = NodePath.join(root, "home");
        const stateDir = NodePath.join(root, "t3-state");

        const darwinDefault = yield* resolveAndValidateAutoswarmHome({
          configuredHomePath: "",
          env: {},
          home: fakeHome,
          platform: "darwin",
          stateDir,
          fileSystem,
        });
        expect(darwinDefault).toEqual({
          status: "missing",
          homePath: NodePath.join(fakeHome, "Library", "Application Support", "autoswarm"),
        });

        const linuxDefault = yield* resolveAndValidateAutoswarmHome({
          configuredHomePath: "",
          env: { XDG_STATE_HOME: NodePath.join(root, "xdg") },
          home: fakeHome,
          platform: "linux",
          stateDir,
          fileSystem,
        });
        expect(linuxDefault).toEqual({
          status: "missing",
          homePath: NodePath.join(root, "xdg", "autoswarm"),
        });

        const envOverride = yield* resolveAndValidateAutoswarmHome({
          configuredHomePath: "",
          env: { AUTOSWARM_HOME: "~/custom-env-swarm" },
          home: fakeHome,
          platform: "linux",
          stateDir,
          fileSystem,
        });
        expect(envOverride).toEqual({
          status: "missing",
          homePath: NodePath.join(fakeHome, "custom-env-swarm"),
        });

        const configuredWins = yield* resolveAndValidateAutoswarmHome({
          configuredHomePath: "~/explicit-swarm",
          env: { AUTOSWARM_HOME: "~/custom-env-swarm" },
          home: fakeHome,
          platform: "linux",
          stateDir,
          fileSystem,
        });
        expect(configuredWins).toEqual({
          status: "missing",
          homePath: NodePath.join(fakeHome, "explicit-swarm"),
        });

        // Confirm no directory was created on disk.
        const existsAfter = yield* Effect.promise(() =>
          NodeFSP.access(NodePath.join(fakeHome, "explicit-swarm")).then(
            () => true,
            () => false,
          ),
        );
        expect(existsAfter).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects ~/.t3/userdata, ServerConfig.stateDir, NUL bytes, and relative paths", () =>
    Effect.gen(function* () {
      const root = yield* makeTempDir();
      const fileSystem = yield* FileSystem.FileSystem;
      const fakeHome = NodePath.join(root, "home");
      const stateDir = NodePath.join(root, "t3-state");

      const userdataRes = yield* resolveAndValidateAutoswarmHome({
        configuredHomePath: "~/.t3/userdata/nested",
        env: {},
        home: fakeHome,
        platform: "linux",
        stateDir,
        fileSystem,
      });
      expect(userdataRes).toMatchObject({ status: "rejected", code: "home_rejected_forbidden" });

      const stateDirRes = yield* resolveAndValidateAutoswarmHome({
        configuredHomePath: NodePath.join(stateDir, "sub"),
        env: {},
        home: fakeHome,
        platform: "linux",
        stateDir,
        fileSystem,
      });
      expect(stateDirRes).toMatchObject({ status: "rejected", code: "home_rejected_forbidden" });

      const relativeRes = yield* resolveAndValidateAutoswarmHome({
        configuredHomePath: "relative/path",
        env: {},
        home: fakeHome,
        platform: "linux",
        stateDir,
        fileSystem,
      });
      expect(relativeRes).toMatchObject({ status: "rejected", code: "home_rejected_forbidden" });

      const nulRes = yield* resolveAndValidateAutoswarmHome({
        configuredHomePath: `${root}\0bad`,
        env: {},
        home: fakeHome,
        platform: "linux",
        stateDir,
        fileSystem,
      });
      expect(nulRes).toMatchObject({ status: "rejected", code: "home_rejected_forbidden" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces outermost-first macOS TCC readLink guard without probing protected targets",
    () =>
      Effect.gen(function* () {
        const root = yield* makeTempDir();
        const fileSystem = yield* FileSystem.FileSystem;
        const fakeHome = NodePath.join(root, "home");
        const docsDir = NodePath.join(fakeHome, "Documents", "swarm");
        const mailDir = NodePath.join(fakeHome, "Library", "Mail", "swarm");
        const symlinkPath = NodePath.join(root, "sneaky-link");
        yield* Effect.promise(() => NodeFSP.mkdir(docsDir, { recursive: true }));
        yield* Effect.promise(() => NodeFSP.symlink(docsDir, symlinkPath));

        const readLinkCalls: string[] = [];
        const spyFs: FileSystem.FileSystem = {
          ...fileSystem,
          readLink: (target) => {
            readLinkCalls.push(target);
            return fileSystem.readLink(target);
          },
        };

        const directTcc = yield* resolveAndValidateAutoswarmHome({
          configuredHomePath: docsDir,
          env: {},
          home: fakeHome,
          platform: "darwin",
          stateDir: NodePath.join(root, "t3-state"),
          fileSystem: spyFs,
        });
        expect(directTcc).toMatchObject({ status: "rejected", code: "home_rejected_tcc" });
        expect(readLinkCalls).toEqual([]);

        const mailTcc = yield* resolveAndValidateAutoswarmHome({
          configuredHomePath: mailDir,
          env: {},
          home: fakeHome,
          platform: "darwin",
          stateDir: NodePath.join(root, "t3-state"),
          fileSystem: spyFs,
        });
        expect(mailTcc).toMatchObject({ status: "rejected", code: "home_rejected_tcc" });

        const volumesTcc = yield* resolveAndValidateAutoswarmHome({
          configuredHomePath: "/Volumes/External/autoswarm",
          env: {},
          home: fakeHome,
          platform: "darwin",
          stateDir: NodePath.join(root, "t3-state"),
          fileSystem: spyFs,
        });
        expect(volumesTcc).toMatchObject({ status: "rejected", code: "home_rejected_tcc" });

        const symlinkTcc = yield* resolveAndValidateAutoswarmHome({
          configuredHomePath: NodePath.join(symlinkPath, "nested"),
          env: {},
          home: fakeHome,
          platform: "darwin",
          stateDir: NodePath.join(root, "t3-state"),
          fileSystem: spyFs,
        });
        expect(symlinkTcc).toMatchObject({ status: "rejected", code: "home_rejected_tcc" });
        // Outermost-first must stop at `symlinkPath` and never probe inside `nested` or `Documents`.
        expect(readLinkCalls.some((p) => p.endsWith("nested"))).toBe(false);
        expect(readLinkCalls.some((p) => p.includes("Documents"))).toBe(false);

        // Ancestor depth > 128 fails closed.
        const deepPath = `/${Array.from({ length: 135 }, (_, i) => `d${i}`).join("/")}`;
        const deepRes = yield* resolveAndValidateAutoswarmHome({
          configuredHomePath: deepPath,
          env: {},
          home: fakeHome,
          platform: "darwin",
          stateDir: NodePath.join(root, "t3-state"),
          fileSystem: spyFs,
        });
        expect(deepRes).toMatchObject({ status: "rejected", code: "home_rejected_tcc" });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("skips internal symlinks and handles corrupt or non-object JSON safely", () =>
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      const root = yield* makeTempDir();
      const canonicalHome = yield* Effect.promise(() => NodeFSP.realpath(root));
      const callsDir = NodePath.join(canonicalHome, "calls");
      const goodCall = NodePath.join(callsDir, "call_11111111");
      const outside = yield* makeTempDir();
      yield* Effect.promise(() => NodeFSP.mkdir(goodCall, { recursive: true }));
      yield* Effect.promise(() =>
        NodeFSP.symlink(outside, NodePath.join(callsDir, "call_22222222")),
      );
      yield* Effect.promise(() =>
        NodeFSP.writeFile(NodePath.join(goodCall, "valid.json"), '{"ok":true}'),
      );
      yield* Effect.promise(() =>
        NodeFSP.writeFile(NodePath.join(goodCall, "corrupt.json"), "{not json"),
      );
      yield* Effect.promise(() =>
        NodeFSP.writeFile(NodePath.join(goodCall, "array.json"), "[1,2,3]"),
      );
      yield* Effect.promise(() =>
        NodeFSP.symlink(
          NodePath.join(goodCall, "valid.json"),
          NodePath.join(goodCall, "link.json"),
        ),
      );

      const listed = yield* listSubdirectoryNamesSafe({
        dirPath: callsDir,
        canonicalHome,
        platform,
        matchName: isValidCallId,
      });
      expect(listed.names).toEqual(["call_11111111"]);
      expect(listed.skippedSymlinks).toHaveLength(1);

      expect(
        yield* readJsonObjectSafe(NodePath.join(goodCall, "valid.json"), canonicalHome, platform),
      ).toEqual({ status: "ok", value: { ok: true } });

      expect(
        yield* readJsonObjectSafe(NodePath.join(goodCall, "corrupt.json"), canonicalHome, platform),
      ).toMatchObject({ status: "corrupt" });

      expect(
        yield* readJsonObjectSafe(NodePath.join(goodCall, "array.json"), canonicalHome, platform),
      ).toMatchObject({ status: "corrupt" });

      expect(
        yield* readJsonObjectSafe(NodePath.join(goodCall, "link.json"), canonicalHome, platform),
      ).toEqual({ status: "symlink" });

      // Intermediate symlinked directory to external target AND to sibling inside canonicalHome are both rejected.
      const siblingLink = NodePath.join(callsDir, "call_33333333");
      yield* Effect.promise(() => NodeFSP.symlink(goodCall, siblingLink));

      expect(
        yield* checkRegularDirectorySafe(
          NodePath.join(callsDir, "call_22222222"),
          canonicalHome,
          platform,
        ),
      ).toEqual({ status: "symlink" });
      expect(
        yield* checkRegularFileSafe(
          NodePath.join(callsDir, "call_22222222", "task.json"),
          canonicalHome,
          platform,
        ),
      ).toEqual({ status: "symlink" });
      expect(yield* checkRegularDirectorySafe(siblingLink, canonicalHome, platform)).toEqual({
        status: "symlink",
      });
      expect(
        yield* checkRegularFileSafe(
          NodePath.join(siblingLink, "valid.json"),
          canonicalHome,
          platform,
        ),
      ).toEqual({ status: "symlink" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects canonicalized stateDir aliases such as macOS /private/var vs /var", () =>
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      const root = yield* makeTempDir();
      const fileSystem = yield* FileSystem.FileSystem;
      const stateDir = NodePath.join(root, "t3-state");
      yield* Effect.promise(() => NodeFSP.mkdir(stateDir, { recursive: true }));
      const canonicalStateDir = yield* Effect.promise(() => NodeFSP.realpath(stateDir));

      const res = yield* resolveAndValidateAutoswarmHome({
        configuredHomePath: canonicalStateDir,
        env: {},
        home: NodePath.join(root, "home"),
        platform,
        stateDir,
        fileSystem,
      });
      expect(res).toMatchObject({ status: "rejected", code: "home_rejected_forbidden" });

      // Explicit macOS /private/var <-> /var alias check even for non-existent stateDir paths.
      const darwinAliasRes = yield* resolveAndValidateAutoswarmHome({
        configuredHomePath: "/private/var/tmp/t3-alias-state",
        env: {},
        home: "/Users/example",
        platform: "darwin",
        stateDir: "/var/tmp/t3-alias-state",
        fileSystem,
      });
      expect(darwinAliasRes).toMatchObject({ status: "rejected", code: "home_rejected_forbidden" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
