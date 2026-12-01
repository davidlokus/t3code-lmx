// @effect-diagnostics nodeBuiltinImport:off - integration tests populate realistic isolated AutoSwarm directories on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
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
});
