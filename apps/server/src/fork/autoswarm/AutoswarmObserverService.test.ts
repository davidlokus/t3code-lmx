// oxlint-disable effecttsgo/node-builtin-import -- integration tests populate realistic isolated AutoSwarm directories on disk.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  ServerSettingsError,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../../config.ts";
import * as ServerSettingsModule from "../../serverSettings.ts";
import * as AutoswarmObserverService from "./AutoswarmObserverService.ts";

const makeTempDir = () =>
  Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-autoswarm-svc-"))),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );

function makeSettingsHarness(initial: ServerSettings["autoswarmObserver"]) {
  return Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make<ServerSettings>({
      ...DEFAULT_SERVER_SETTINGS,
      autoswarmObserver: initial,
    });
    const settingsLayer = Layer.mock(ServerSettingsModule.ServerSettingsService)({
      getSettings: SubscriptionRef.get(ref),
      streamChanges: SubscriptionRef.changes(ref),
    });
    const updateObserver = (next: ServerSettings["autoswarmObserver"]) =>
      SubscriptionRef.update(ref, (prev) => ({ ...prev, autoswarmObserver: next }));
    return { settingsLayer, updateObserver };
  });
}

function makeObserverLayer(input: {
  readonly home: string;
  readonly stateDir: string;
  readonly settingsLayer: Layer.Layer<ServerSettingsModule.ServerSettingsService>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fileSystemLayer?: Layer.Layer<FileSystem.FileSystem>;
}) {
  const base = Layer.mergeAll(
    ServerConfig.layerTest(input.home, { prefix: "t3-autoswarm-cfg-" }),
    Layer.succeed(HostProcess.HomeDirectory, input.home),
    Layer.succeed(HostProcess.Environment, input.env ?? {}),
    Layer.succeed(HostProcess.Platform, HostProcess.Platform.defaultValue()),
    input.settingsLayer,
  ).pipe(Layer.provideMerge(NodeServices.layer));
  const withFs =
    input.fileSystemLayer === undefined ? base : Layer.provideMerge(input.fileSystemLayer, base);
  return AutoswarmObserverService.layer.pipe(Layer.provide(withFs));
}

describe("AutoswarmObserverService", () => {
  it.effect("performs zero FS I/O when disabled and fails getCallDetail with reason=disabled", () =>
    Effect.gen(function* () {
      const root = yield* makeTempDir();
      const { settingsLayer } = yield* makeSettingsHarness({ enabled: false, homePath: root });
      let fsTouched = false;
      const baseFs = yield* FileSystem.FileSystem;
      const spyFsLayer = Layer.succeed(FileSystem.FileSystem, {
        ...baseFs,
        readLink: (p) => {
          fsTouched = true;
          return baseFs.readLink(p);
        },
        exists: (p) => {
          fsTouched = true;
          return baseFs.exists(p);
        },
      });

      const layer = makeObserverLayer({
        home: root,
        stateDir: NodePath.join(root, "state"),
        settingsLayer,
        fileSystemLayer: spyFsLayer,
      });

      yield* Effect.gen(function* () {
        const svc = yield* AutoswarmObserverService.AutoswarmObserverService;
        const snapshot = yield* svc.listSessions;
        expect(snapshot.enabled).toBe(false);
        expect(snapshot.exists).toBe(false);
        expect(snapshot.homePath).toBe("");
        expect(snapshot.sessions).toEqual([]);
        expect(snapshot.warnings).toEqual([]);

        const err = yield* svc.getCallDetail({ callId: "call_025aa45c" }).pipe(Effect.flip);
        expect(err._tag).toBe("AutoswarmObserverError");
        expect(err.reason).toBe("disabled");
        expect(fsTouched).toBe(false);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "degrades cleanly on missing home without creating directories and rejects invalid callId",
    () =>
      Effect.gen(function* () {
        const root = yield* makeTempDir();
        const missingHome = NodePath.join(root, "does-not-exist-autoswarm");
        const { settingsLayer } = yield* makeSettingsHarness({
          enabled: true,
          homePath: missingHome,
        });
        const layer = makeObserverLayer({
          home: root,
          stateDir: NodePath.join(root, "state"),
          settingsLayer,
        });

        yield* Effect.gen(function* () {
          const svc = yield* AutoswarmObserverService.AutoswarmObserverService;
          const snapshot = yield* svc.listSessions;
          expect(snapshot.enabled).toBe(true);
          expect(snapshot.exists).toBe(false);
          expect(snapshot.sessions).toEqual([]);
          expect(snapshot.warnings).toEqual([]);

          const created = yield* Effect.promise(() =>
            NodeFSP.access(missingHome).then(
              () => true,
              () => false,
            ),
          );
          expect(created).toBe(false);

          const badId = yield* svc.getCallDetail({ callId: "../etc/passwd" }).pipe(Effect.flip);
          expect(badId.reason).toBe("invalid_id");
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "scans realistic AutoSwarm disk fixtures, preserves edge shapes, skips symlinks/corrupt JSON, and loads stream on demand",
    () =>
      Effect.gen(function* () {
        const root = yield* makeTempDir();
        const swarmHome = NodePath.join(root, "autoswarm");
        const callId = "call_64b1037f";
        const callDir = NodePath.join(swarmHome, "calls", callId);
        const approvalDir = NodePath.join(callDir, "approvals", "approval_00001111");
        const agentDir = NodePath.join(swarmHome, "agents", callId);
        const msgDir = NodePath.join(agentDir, "messages", "msg_00002222");
        const corruptCallDir = NodePath.join(swarmHome, "calls", "call_deadbeef");

        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(approvalDir, { recursive: true });
          await NodeFSP.mkdir(msgDir, { recursive: true });
          await NodeFSP.mkdir(corruptCallDir, { recursive: true });

          await NodeFSP.writeFile(
            NodePath.join(callDir, "task.json"),
            JSON.stringify({
              call_id: callId,
              agent_id: callId,
              controller_id: null,
              provider: "omp",
              prompt: "Audit AutoSwarm stream capture",
              workspace: "/repo/app",
              created_at: "2026-12-01T10:00:00Z",
              command: ["omp", "--rpc"],
              return_mode: "wait",
              parent: null,
              native_session_id: "omp-sess-1",
              model: "gpt-5.4",
              effort: "high",
              previous_call: null,
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(callDir, "handle.json"),
            JSON.stringify({
              pid: 999999,
              child_pid: 999998,
              identity: "Mon Nov 23 07:12:24 2026",
              runner_lock: "runner.lock",
              started_at: "2026-12-01T10:00:01Z",
              native_session_id: "omp-sess-1",
              phase: "execution",
              account: "default",
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(callDir, "result.json"),
            JSON.stringify({
              call_id: callId,
              agent_id: callId,
              controller_id: null,
              provider: "omp",
              native_session_id: "omp-sess-1",
              outcome: "cancelled",
              content: "Partial findings before SIGTERM",
              error: "Terminated by signal",
              exit_code: -15,
              finish_reason: "cancelled",
              finished_at: "2026-12-01T10:05:00Z",
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(approvalDir, "request.json"),
            JSON.stringify({
              kind: "approval_required",
              call_id: callId,
              request_id: "approval_00001111",
              provider: "omp",
              native_request_id: 19,
              native_turn: 2,
              native_request: { command: "rm -rf /tmp/foo" },
              workspace: "/repo/app",
              scopes: ["once", "session"],
              delegate_to_parent: false,
              created_at: "2026-12-01T10:02:00Z",
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(approvalDir, "decision.json"),
            JSON.stringify({
              call_id: callId,
              request_id: "approval_00001111",
              decision: "deny",
              actor: "parent",
              scope: "once",
              message: "Unsafe",
              at: "2026-12-01T10:02:05Z",
            }),
          );
          // Message without delivery.json -> defaults to deliveryState: "queued"
          await NodeFSP.writeFile(
            NodePath.join(msgDir, "message.json"),
            JSON.stringify({
              kind: "agent_message",
              message_id: "msg_00002222",
              from: "coordinator",
              to: callId,
              content: "Wrap up soon",
              interrupt: false,
              reply_to: null,
              created_at: "2026-12-01T10:03:00Z",
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(callDir, "events.jsonl"),
            [
              JSON.stringify({ type: "prompt_result", noisy: true }),
              JSON.stringify({
                type: "message_update",
                assistantMessageEvent: { type: "text_delta", delta: "Stream text" },
              }),
              JSON.stringify({ type: "agent_end", willContinue: false }),
            ].join("\n") + "\n",
          );
          // Corrupt task.json in a second call directory -> skipped with corrupt_json warning
          await NodeFSP.writeFile(NodePath.join(corruptCallDir, "task.json"), "{broken json");
          // Internal symlink inside calls/ -> skipped with symlink_skipped warning
          await NodeFSP.symlink(root, NodePath.join(swarmHome, "calls", "call_99999999"));
        });

        const { settingsLayer } = yield* makeSettingsHarness({
          enabled: true,
          homePath: swarmHome,
        });
        const layer = makeObserverLayer({
          home: root,
          stateDir: NodePath.join(root, "state"),
          settingsLayer,
        });

        yield* Effect.gen(function* () {
          const svc = yield* AutoswarmObserverService.AutoswarmObserverService;
          const snapshot = yield* svc.listSessions;
          expect(snapshot.enabled).toBe(true);
          expect(snapshot.exists).toBe(true);
          expect(snapshot.sessions).toHaveLength(1);
          expect(snapshot.warnings.some((w) => w.code === "corrupt_json")).toBe(true);
          expect(snapshot.warnings.some((w) => w.code === "symlink_skipped")).toBe(true);

          const session = snapshot.sessions[0]!;
          expect(session.root.calls[0]?.exitCode).toBe(-15);
          expect(session.root.calls[0]?.state).toBe("cancelled");
          expect(session.root.calls[0]?.hasEventsStream).toBe(true);
          expect(session.messages[0]?.deliveryState).toBe("queued");

          const detail = yield* svc.getCallDetail({ callId });
          expect(detail.call.exitCode).toBe(-15);
          expect(detail.result?.exitCode).toBe(-15);
          expect(detail.approvals[0]?.nativeRequestId).toBe(19);
          expect(detail.approvals[0]?.decision?.decision).toBe("deny");
          expect(detail.messages[0]?.deliveryState).toBe("queued");
          expect(detail.stream.available).toBe(true);
          expect(detail.stream.source).toBe("events");
          // Noisy prompt_result silenced; message_update + agent_end normalized.
          expect(detail.stream.events.map((e) => e.kind)).toEqual(["message", "turn"]);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(
    "emits updated snapshots on subscribeSessions when settings toggle or homePath changes",
    () =>
      Effect.gen(function* () {
        const root = yield* makeTempDir();
        const homeA = NodePath.join(root, "home-a");
        const homeB = NodePath.join(root, "home-b");
        yield* Effect.promise(() =>
          NodeFSP.mkdir(NodePath.join(homeB, "calls", "call_bbbb1111"), { recursive: true }),
        );
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(homeB, "calls", "call_bbbb1111", "task.json"),
            JSON.stringify({
              call_id: "call_bbbb1111",
              provider: "agy",
              prompt: "Run in home B",
              workspace: "/repo/b",
              created_at: "2026-12-01T11:00:00Z",
              command: ["agy"],
              return_mode: "wait",
              parent: null,
            }),
          ),
        );
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(homeB, "calls", "call_bbbb1111", "result.json"),
            JSON.stringify({
              call_id: "call_bbbb1111",
              outcome: "completed",
              content: "OK",
              error: null,
              finished_at: "2026-12-01T11:01:00Z",
            }),
          ),
        );

        const { settingsLayer, updateObserver } = yield* makeSettingsHarness({
          enabled: false,
          homePath: homeA,
        });
        const layer = makeObserverLayer({
          home: root,
          stateDir: NodePath.join(root, "state"),
          settingsLayer,
        });

        yield* Effect.gen(function* () {
          const svc = yield* AutoswarmObserverService.AutoswarmObserverService;
          const snapshots = yield* svc.subscribeSessions.pipe(
            Stream.toQueue({ capacity: "unbounded" }),
          );
          const first = yield* Queue.take(snapshots).pipe(Effect.timeout("5 seconds"));
          expect(first.enabled).toBe(false);

          yield* updateObserver({ enabled: true, homePath: homeB });

          const second = yield* Queue.take(snapshots).pipe(Effect.timeout("5 seconds"));
          expect(second.enabled).toBe(true);
          expect(second.exists).toBe(true);
          expect(second.sessions).toHaveLength(1);
          expect(second.revision).toBeGreaterThan(first.revision);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("debounces filesystem mutations inside AUTOSWARM_HOME and streams updated counts", () =>
    Effect.gen(function* () {
      const root = yield* makeTempDir();
      const swarmHome = NodePath.join(root, "watch-home");
      yield* Effect.promise(() =>
        NodeFSP.mkdir(NodePath.join(swarmHome, "calls"), { recursive: true }),
      );

      const { settingsLayer } = yield* makeSettingsHarness({
        enabled: true,
        homePath: swarmHome,
      });
      const layer = makeObserverLayer({
        home: root,
        stateDir: NodePath.join(root, "state"),
        settingsLayer,
      });

      yield* Effect.gen(function* () {
        const svc = yield* AutoswarmObserverService.AutoswarmObserverService;
        const counts = yield* svc.subscribeCounts.pipe(Stream.toQueue({ capacity: "unbounded" }));
        const first = yield* Queue.take(counts).pipe(Effect.timeout("5 seconds"));
        expect(first.total).toBe(0);

        const callDir = NodePath.join(swarmHome, "calls", "call_cccc1234");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(callDir, { recursive: true });
          await NodeFSP.writeFile(
            NodePath.join(callDir, "task.json"),
            JSON.stringify({
              call_id: "call_cccc1234",
              provider: "pi",
              prompt: "Watch test",
              workspace: "/repo/watch",
              created_at: "2026-12-01T12:00:00Z",
              command: ["pi"],
              return_mode: "wait",
              parent: null,
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(callDir, "result.json"),
            JSON.stringify({
              call_id: "call_cccc1234",
              outcome: "completed",
              content: "Done",
              error: null,
              finished_at: "2026-12-01T12:00:05Z",
            }),
          );
        });

        const second = yield* Queue.take(counts).pipe(Effect.timeout("5 seconds"));
        expect(second.total).toBe(1);
        expect(second.revision).toBeGreaterThan(first.revision);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rejects symlinked call directories in getCallDetail for both external and sibling targets",
    () =>
      Effect.gen(function* () {
        const root = yield* makeTempDir();
        const swarmHome = NodePath.join(root, "autoswarm");
        const outside = yield* makeTempDir();
        const realCall = NodePath.join(swarmHome, "calls", "call_aaaa1111");

        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(realCall, { recursive: true });
          await NodeFSP.writeFile(
            NodePath.join(realCall, "task.json"),
            JSON.stringify({
              call_id: "call_aaaa1111",
              provider: "omp",
              prompt: "Real call",
              workspace: "/repo",
              created_at: "2026-12-01T10:00:00Z",
              command: ["omp"],
              return_mode: "wait",
              parent: null,
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(outside, "task.json"),
            JSON.stringify({
              call_id: "call_bbbb2222",
              provider: "omp",
              prompt: "Escaped",
              workspace: "/repo",
              created_at: "2026-12-01T10:00:00Z",
              command: ["omp"],
              return_mode: "wait",
              parent: null,
            }),
          );
          await NodeFSP.symlink(outside, NodePath.join(swarmHome, "calls", "call_bbbb2222"));
          await NodeFSP.symlink(realCall, NodePath.join(swarmHome, "calls", "call_cccc3333"));
        });

        const { settingsLayer } = yield* makeSettingsHarness({
          enabled: true,
          homePath: swarmHome,
        });
        const layer = makeObserverLayer({
          home: root,
          stateDir: NodePath.join(root, "state"),
          settingsLayer,
        });

        yield* Effect.gen(function* () {
          const svc = yield* AutoswarmObserverService.AutoswarmObserverService;
          const extErr = yield* svc.getCallDetail({ callId: "call_bbbb2222" }).pipe(Effect.flip);
          expect(extErr.reason).toBe("home_rejected");

          const sibErr = yield* svc.getCallDetail({ callId: "call_cccc3333" }).pipe(Effect.flip);
          expect(sibErr.reason).toBe("home_rejected");
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(
    "matches listSessions needsUser parity in getCallDetail when parent agent continued to a newer running call",
    () =>
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        if (platform === "win32") return;

        const root = yield* makeTempDir();
        const swarmHome = NodePath.join(root, "autoswarm");

        // Spawn tiny scoped sleep child processes so real OS liveness checks see running parent & child.
        const spawnAliveProbe = () =>
          Effect.acquireRelease(
            Effect.promise(async () => {
              const child = NodeChildProcess.spawn("sleep", ["30"], { stdio: "ignore" });
              const pid = child.pid!;
              let identity: string | null = null;
              if (platform === "darwin") {
                identity = await new Promise<string | null>((resolve) => {
                  NodeChildProcess.execFile(
                    "ps",
                    ["-p", String(pid), "-o", "lstart="],
                    { encoding: "utf8", timeout: 1000 },
                    (err, stdout) => resolve(err ? null : stdout.trim()),
                  );
                });
              }
              return { child, pid, identity };
            }),
            ({ child }) =>
              Effect.sync(() => {
                child.kill("SIGKILL");
              }),
          );

        const parentProc = yield* spawnAliveProbe();
        const childProc = yield* spawnAliveProbe();

        yield* Effect.promise(async () => {
          const parentOldDir = NodePath.join(swarmHome, "calls", "call_aaaa0001");
          const parentNewDir = NodePath.join(swarmHome, "calls", "call_aaaa0002");
          const childCallDir = NodePath.join(swarmHome, "calls", "call_bbbb0001");
          const approvalDir = NodePath.join(childCallDir, "approvals", "approval_11112222");
          const parentAgentDir = NodePath.join(swarmHome, "agents", "call_aaaa0001");
          const childAgentDir = NodePath.join(swarmHome, "agents", "call_bbbb0001");
          await Promise.all([
            NodeFSP.mkdir(parentOldDir, { recursive: true }),
            NodeFSP.mkdir(parentNewDir, { recursive: true }),
            NodeFSP.mkdir(approvalDir, { recursive: true }),
            NodeFSP.mkdir(parentAgentDir, { recursive: true }),
            NodeFSP.mkdir(childAgentDir, { recursive: true }),
          ]);

          // Parent agent call_aaaa0001 continued onto call_aaaa0002 (call_aaaa0001 completed, call_aaaa0002 running)
          await NodeFSP.writeFile(
            NodePath.join(parentAgentDir, "agent.json"),
            JSON.stringify({
              agent_id: "call_aaaa0001",
              call_id: "call_aaaa0002",
              owner_id: null,
              name: "parent-worker",
              parent: null,
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(parentOldDir, "task.json"),
            JSON.stringify({
              call_id: "call_aaaa0001",
              agent_id: "call_aaaa0001",
              provider: "omp",
              prompt: "Turn 1",
              workspace: "/repo",
              created_at: "2026-12-01T10:00:00Z",
              command: ["omp"],
              return_mode: "wait",
              parent: null,
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(parentOldDir, "result.json"),
            JSON.stringify({
              call_id: "call_aaaa0001",
              outcome: "completed",
              content: "Turn 1 done",
              error: null,
              finished_at: "2026-12-01T10:01:00Z",
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(parentNewDir, "task.json"),
            JSON.stringify({
              call_id: "call_aaaa0002",
              agent_id: "call_aaaa0001",
              provider: "omp",
              prompt: "Turn 2",
              workspace: "/repo",
              created_at: "2026-12-01T10:02:00Z",
              command: ["omp"],
              return_mode: "wait",
              parent: null,
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(parentNewDir, "handle.json"),
            JSON.stringify({
              pid: parentProc.pid,
              identity: parentProc.identity,
              runner_lock: "runner.lock",
              started_at: "2026-12-01T10:02:01Z",
              native_session_id: null,
              phase: "execution",
              account: "default",
            }),
          );

          // Child agent owned by call_aaaa0001 with pending delegated approval
          await NodeFSP.writeFile(
            NodePath.join(childAgentDir, "agent.json"),
            JSON.stringify({
              agent_id: "call_bbbb0001",
              call_id: "call_bbbb0001",
              owner_id: "call_aaaa0001",
              name: "child-worker",
              parent: null,
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(childCallDir, "task.json"),
            JSON.stringify({
              call_id: "call_bbbb0001",
              agent_id: "call_bbbb0001",
              controller_id: "call_aaaa0001",
              provider: "agy",
              prompt: "Child work",
              workspace: "/repo",
              created_at: "2026-12-01T10:03:00Z",
              command: ["agy"],
              return_mode: "wait",
              parent: null,
              delegate_approvals: true,
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(childCallDir, "handle.json"),
            JSON.stringify({
              pid: childProc.pid,
              identity: childProc.identity,
              runner_lock: "runner.lock",
              started_at: "2026-12-01T10:03:01Z",
              native_session_id: null,
              phase: "execution",
              account: "default",
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(approvalDir, "request.json"),
            JSON.stringify({
              kind: "approval_required",
              call_id: "call_bbbb0001",
              request_id: "approval_11112222",
              provider: "agy",
              native_request_id: 5,
              native_turn: 1,
              native_request: { command: "ls" },
              workspace: "/repo",
              scopes: ["once"],
              delegate_to_parent: true,
              created_at: "2026-12-01T10:03:05Z",
            }),
          );
        });

        const { settingsLayer } = yield* makeSettingsHarness({
          enabled: true,
          homePath: swarmHome,
        });
        const layer = makeObserverLayer({
          home: root,
          stateDir: NodePath.join(root, "state"),
          settingsLayer,
        });

        yield* Effect.gen(function* () {
          const svc = yield* AutoswarmObserverService.AutoswarmObserverService;
          const snapshot = yield* svc.listSessions;
          const detail = yield* svc.getCallDetail({ callId: "call_bbbb0001" });

          // Parent's continued call_aaaa0002 is running -> approval is delegated (needsUser: false) in BOTH views!
          expect(snapshot.sessions[0]?.pendingApprovals[0]?.pending).toBe(true);
          expect(snapshot.sessions[0]?.pendingApprovals[0]?.needsUser).toBe(false);
          expect(detail.approvals[0]?.pending).toBe(true);
          expect(detail.approvals[0]?.needsUser).toBe(false);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(
    "serializes concurrent subscribers and rolls back cleanly on subscribe error and unsubscribe",
    () =>
      Effect.gen(function* () {
        const root = yield* makeTempDir();
        const swarmHome = NodePath.join(root, "concurrent-home");
        yield* Effect.promise(() =>
          NodeFSP.mkdir(NodePath.join(swarmHome, "calls"), { recursive: true }),
        );

        let failNextSettingsRead = true;
        const ref = yield* SubscriptionRef.make<ServerSettings>({
          ...DEFAULT_SERVER_SETTINGS,
          autoswarmObserver: { enabled: true, homePath: swarmHome },
        });
        const settingsLayer = Layer.mock(ServerSettingsModule.ServerSettingsService)({
          getSettings: Effect.suspend(() => {
            if (failNextSettingsRead) {
              return Effect.fail(
                new ServerSettingsError({
                  settingsPath: "<memory>",
                  operation: "read-file",
                }),
              );
            }
            return SubscriptionRef.get(ref);
          }),
          streamChanges: SubscriptionRef.changes(ref),
        });

        const layer = makeObserverLayer({
          home: root,
          stateDir: NodePath.join(root, "state"),
          settingsLayer,
        });

        yield* Effect.gen(function* () {
          const svc = yield* AutoswarmObserverService.AutoswarmObserverService;

          // First subscribe fails during acquire -> must roll back subscriber count without leaking.
          const failed = yield* svc.subscribeSessions.pipe(Stream.runHead, Effect.flip);
          expect(failed._tag).toBe("AutoswarmObserverError");
          expect(failed.reason).toBe("read_failed");

          // Recover settings and attach overlapping subscribeSessions + subscribeCounts in parallel.
          failNextSettingsRead = false;
          const subScope = yield* Scope.make();
          const [sessQueue, countsQueue] = yield* Effect.all(
            [
              svc.subscribeSessions.pipe(
                Stream.toQueue({ capacity: "unbounded" }),
                Scope.provide(subScope),
              ),
              svc.subscribeCounts.pipe(
                Stream.toQueue({ capacity: "unbounded" }),
                Scope.provide(subScope),
              ),
            ],
            { concurrency: "unbounded" },
          );
          const initialSess = yield* Queue.take(sessQueue).pipe(Effect.timeout("5 seconds"));
          const initialCounts = yield* Queue.take(countsQueue).pipe(Effect.timeout("5 seconds"));
          expect(initialSess.exists).toBe(true);
          expect(initialCounts.exists).toBe(true);

          // Close both subscribers cleanly and verify disabling emits cleanly on a fresh subscribe.
          yield* Scope.close(subScope, Exit.void);
          yield* SubscriptionRef.update(ref, (prev) => ({
            ...prev,
            autoswarmObserver: { enabled: false, homePath: swarmHome },
          }));
          const afterDisable = yield* svc.listSessions;
          expect(afterDisable.enabled).toBe(false);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
