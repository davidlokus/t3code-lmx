// oxlint-disable effecttsgo/node-builtin-import -- directory watch notifications and read-only lstat checks use node:fs.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  AutoswarmObserverError,
  type AutoswarmApprovalKind,
  type AutoswarmApprovalSummary,
  type AutoswarmCallDetail,
  type AutoswarmCallId,
  type AutoswarmCallState,
  type AutoswarmCounts,
  type AutoswarmGetCallDetailInput,
  type AutoswarmMessageDeliveryState,
  type AutoswarmMessageKind,
  type AutoswarmObserverWarning,
  type AutoswarmParentBinding,
  type AutoswarmSessionsSnapshot,
} from "@t3tools/contracts/autoswarm";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../../config.ts";
import * as ServerSettingsModule from "../../serverSettings.ts";
import { canonicalizeProvider } from "./lens.ts";
import { probeRunnerAlive, type RunnerLivenessHandle } from "./liveness.ts";
import {
  projectAutoswarmSnapshot,
  type RawAutoswarmAgent,
  type RawAutoswarmApproval,
  type RawAutoswarmCall,
  type RawAutoswarmMessage,
} from "./model.ts";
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
import { readAutoswarmStreamPage } from "./streams.ts";

const MAX_SCANNED_CALLS = 500;
const MAX_SCANNED_AGENTS = 500;
const MAX_APPROVALS_PER_CALL = 200;
const MAX_MESSAGES_PER_AGENT = 200;
const MAX_PROMPT_CHARS = 65_536;
const MAX_RESULT_CONTENT_CHARS = 131_072;
const MAX_MESSAGE_CONTENT_CHARS = 32_768;
const MAX_NATIVE_REQUEST_PREVIEW_CHARS = 4_096;
const MAX_RESPONSE_PREVIEW_CHARS = 1_024;
const WATCH_DEBOUNCE_MS = 150;
const ACTIVE_LIVENESS_POLL_MS = 3_000;

export class AutoswarmObserverService extends Context.Service<
  AutoswarmObserverService,
  {
    readonly listSessions: Effect.Effect<AutoswarmSessionsSnapshot, AutoswarmObserverError>;
    readonly subscribeSessions: Stream.Stream<AutoswarmSessionsSnapshot, AutoswarmObserverError>;
    readonly subscribeCounts: Stream.Stream<AutoswarmCounts, AutoswarmObserverError>;
    readonly getCallDetail: (
      input: AutoswarmGetCallDetailInput,
    ) => Effect.Effect<AutoswarmCallDetail, AutoswarmObserverError>;
  }
>()("t3/fork/autoswarm/AutoswarmObserverService") {}

interface SnapshotState {
  readonly snapshot: AutoswarmSessionsSnapshot;
  readonly fingerprint: string;
  readonly hasUnfinishedCalls: boolean;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asStringArray(value: unknown): ReadonlyArray<string> {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function capString(
  raw: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (raw.length <= maxChars) return { text: raw, truncated: false };
  return { text: raw.slice(0, maxChars), truncated: true };
}

function previewText(raw: string, maxChars = 200): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  return collapsed.length > maxChars ? `${collapsed.slice(0, maxChars)}…` : collapsed;
}

function safeJsonPreview(value: unknown, maxChars: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    return serialized.length > maxChars ? `${serialized.slice(0, maxChars)}…` : serialized;
  } catch {
    return undefined;
  }
}

function parseParentBinding(raw: unknown): AutoswarmParentBinding | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const host = asString(obj["host"]);
  const sessionId = asString(obj["session_id"]) ?? asString(obj["sessionId"]);
  if (!host || !sessionId) return null;
  const endpoint = obj["endpoint"] === null ? null : asString(obj["endpoint"]);
  const mode = asString(obj["mode"]);
  const hostInstance = asString(obj["host_instance"]) ?? asString(obj["hostInstance"]);
  const workspace = asString(obj["workspace"]);
  const title = asString(obj["title"]);
  return {
    host,
    sessionId,
    ...(endpoint === undefined ? {} : { endpoint }),
    ...(mode === undefined ? {} : { mode }),
    ...(hostInstance === undefined ? {} : { hostInstance }),
    ...(workspace === undefined ? {} : { workspace }),
    ...(title === undefined ? {} : { title }),
  };
}

function parseOutcome(raw: unknown): "completed" | "failed" | "cancelled" {
  if (raw === "completed" || raw === "failed" || raw === "cancelled") {
    return raw;
  }
  return "failed";
}

function parseApprovalSummaryText(
  reqObj: Record<string, unknown>,
  kind: AutoswarmApprovalKind,
): string {
  const direct = asString(reqObj["summary"]) ?? asString(reqObj["response_help"]);
  if (direct && direct.trim().length > 0) return previewText(direct, 240);
  const nativeReq = asRecord(reqObj["native_request"]);
  if (nativeReq) {
    const candidate =
      asString(nativeReq["title"]) ??
      asString(nativeReq["command"]) ??
      asString(nativeReq["description"]) ??
      asString(nativeReq["prompt"]) ??
      asString(nativeReq["tool_name"]) ??
      asString(nativeReq["toolName"]) ??
      asString(nativeReq["name"]);
    if (candidate && candidate.trim().length > 0) return previewText(candidate, 240);
  }
  return kind === "interaction_required" ? "Interaction required" : "Approval required";
}

function parseDeliveryState(raw: unknown): AutoswarmMessageDeliveryState {
  if (raw === "queued" || raw === "submitted" || raw === "delivered" || raw === "needs_attention") {
    return raw;
  }
  return "queued";
}

function parseMessageKind(raw: unknown): AutoswarmMessageKind {
  if (raw === "agent_message" || raw === "user_message" || raw === "communication_issue") {
    return raw;
  }
  return "agent_message";
}

function parseCommunicationError(
  raw: Record<string, unknown> | null,
): AutoswarmCallDetail["communicationError"] {
  if (!raw) return null;
  const at = asString(raw["at"]) ?? "";
  const code = asString(raw["code"]);
  const message =
    asString(raw["error"]) ??
    asString(raw["message"]) ??
    safeJsonPreview(raw["detail"], 1024) ??
    "Communication error";
  return {
    at,
    ...(code === undefined ? {} : { code }),
    message,
  };
}

function buildDisabledSnapshot(revision: number, scannedAt: string): AutoswarmSessionsSnapshot {
  return {
    enabled: false,
    homePath: "",
    exists: false,
    revision,
    scannedAt,
    truncated: false,
    counts: {
      enabled: false,
      exists: false,
      revision,
      needsYou: 0,
      running: 0,
      total: 0,
    },
    sessions: [],
    assistants: [],
    warnings: [],
  };
}

function snapshotFingerprint(snapshot: AutoswarmSessionsSnapshot): string {
  return JSON.stringify({
    enabled: snapshot.enabled,
    homePath: snapshot.homePath,
    exists: snapshot.exists,
    truncated: snapshot.truncated,
    counts: {
      enabled: snapshot.counts.enabled,
      exists: snapshot.counts.exists,
      needsYou: snapshot.counts.needsYou,
      running: snapshot.counts.running,
      total: snapshot.counts.total,
    },
    sessions: snapshot.sessions,
    assistants: snapshot.assistants,
    warnings: snapshot.warnings,
  });
}

function sameCounts(left: AutoswarmCounts, right: AutoswarmCounts): boolean {
  return (
    left.enabled === right.enabled &&
    left.exists === right.exists &&
    left.revision === right.revision &&
    left.needsYou === right.needsYou &&
    left.running === right.running &&
    left.total === right.total
  );
}

function openDirectoryWatchers(
  canonicalHome: string,
  platform: NodeJS.Platform,
  onChange: () => void,
): ReadonlyArray<NodeFS.FSWatcher> {
  const watchers: NodeFS.FSWatcher[] = [];
  const attach = (dir: string, recursive: boolean): boolean => {
    try {
      const info = NodeFS.lstatSync(dir);
      if (info.isSymbolicLink() || !info.isDirectory()) return false;
      const watcher = NodeFS.watch(dir, { recursive }, () => {
        onChange();
      });
      watcher.on("error", () => {
        // Ignore transient watch errors; subsequent rescans recover cleanly.
      });
      watchers.push(watcher);
      return true;
    } catch {
      return false;
    }
  };

  // macOS and Windows support native recursive watches; Linux falls back to key subdirectories.
  if ((platform === "darwin" || platform === "win32") && attach(canonicalHome, true)) {
    return watchers;
  }

  attach(canonicalHome, false);
  attach(NodePath.join(canonicalHome, "calls"), false);
  attach(NodePath.join(canonicalHome, "agents"), false);
  return watchers;
}

function openMissingHomeParentWatcher(
  homePath: string,
  onAppear: () => void,
): ReadonlyArray<NodeFS.FSWatcher> {
  const parentDir = NodePath.dirname(homePath);
  const targetName = NodePath.basename(homePath);
  try {
    const info = NodeFS.lstatSync(parentDir);
    if (info.isSymbolicLink() || !info.isDirectory()) return [];
    const watcher = NodeFS.watch(parentDir, (_, filename) => {
      if (filename === null || filename === targetName) onAppear();
    });
    watcher.on("error", () => {
      // Ignore transient parent watch errors.
    });
    return [watcher];
  } catch {
    return [];
  }
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const settingsService = yield* ServerSettingsModule.ServerSettingsService;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const serviceScope = yield* Effect.scope;

  const scanLock = Semaphore.makeUnsafe(1);
  const watchLock = Semaphore.makeUnsafe(1);
  const initialTimestamp = DateTime.formatIso(yield* DateTime.now);
  const initialSnapshot = buildDisabledSnapshot(0, initialTimestamp);
  const snapshotRef = yield* SubscriptionRef.make<SnapshotState>({
    snapshot: initialSnapshot,
    fingerprint: snapshotFingerprint(initialSnapshot),
    hasUnfinishedCalls: false,
  });
  const subscriberCountRef = yield* Ref.make(0);
  const closedRef = yield* Ref.make(false);
  const watchFiberRef = yield* Ref.make<Option.Option<Fiber.Fiber<void, never>>>(Option.none());
  const watchKeyRef = yield* Ref.make<string | null>(null);

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  const readCallApprovals = Effect.fn("AutoswarmObserver.readCallApprovals")(function* (input: {
    readonly callDir: string;
    readonly callId: AutoswarmCallId;
    readonly agentId: string;
    readonly canonicalHome: string;
    readonly callAlive: boolean;
    readonly hasCancel: boolean;
    readonly defaultDelegateToParent: boolean;
    readonly warnings: AutoswarmObserverWarning[];
  }): Effect.fn.Return<ReadonlyArray<RawAutoswarmApproval>> {
    const approvalsDir = NodePath.join(input.callDir, "approvals");
    const listed = yield* listSubdirectoryNamesSafe({
      dirPath: approvalsDir,
      canonicalHome: input.canonicalHome,
      platform,
      matchName: isValidApprovalId,
    });
    for (const skipped of listed.skippedSymlinks) {
      input.warnings.push({
        code: "symlink_skipped",
        message: "Skipped symbolic link in approvals directory.",
        target: skipped,
      });
    }

    const names = listed.names.slice(0, MAX_APPROVALS_PER_CALL);
    const approvals: RawAutoswarmApproval[] = [];

    for (const requestId of names) {
      const approvalDir = NodePath.join(approvalsDir, requestId);
      const reqRes = yield* readJsonObjectSafe(
        NodePath.join(approvalDir, "request.json"),
        input.canonicalHome,
        platform,
      );
      if (reqRes.status === "missing") continue;
      if (reqRes.status === "symlink") {
        input.warnings.push({
          code: "symlink_skipped",
          message: "Skipped symbolic link for approval request.json.",
          target: requestId,
        });
        continue;
      }
      if (reqRes.status === "corrupt") {
        input.warnings.push({
          code: "corrupt_json",
          message: reqRes.message,
          target: requestId,
        });
        continue;
      }

      const [decRes, resRes, errRes] = yield* Effect.all([
        readJsonObjectSafe(
          NodePath.join(approvalDir, "decision.json"),
          input.canonicalHome,
          platform,
        ),
        readJsonObjectSafe(
          NodePath.join(approvalDir, "resolution.json"),
          input.canonicalHome,
          platform,
        ),
        readJsonObjectSafe(
          NodePath.join(approvalDir, "reply-error.json"),
          input.canonicalHome,
          platform,
        ),
      ]);

      const reqObj = reqRes.value;
      const decObj = decRes.status === "ok" ? decRes.value : null;
      const resObj = resRes.status === "ok" ? resRes.value : null;
      const errObj = errRes.status === "ok" ? errRes.value : null;

      const kind: AutoswarmApprovalKind =
        reqObj["kind"] === "interaction_required" ? "interaction_required" : "approval_required";
      const rawNativeId = reqObj["native_request_id"];
      const nativeRequestId =
        typeof rawNativeId === "string" || typeof rawNativeId === "number" ? rawNativeId : "";
      const nativeTurn = asNumber(reqObj["native_turn"]) ?? 0;
      const delegateToParent =
        typeof reqObj["delegate_to_parent"] === "boolean"
          ? reqObj["delegate_to_parent"]
          : input.defaultDelegateToParent;
      const userRequired = reqObj["user_required"] === true;
      const pending = input.callAlive && decObj === null && resObj === null && !input.hasCancel;

      const decision: AutoswarmApprovalSummary["decision"] | undefined =
        decObj === null
          ? undefined
          : {
              actor: asString(decObj["actor"]) ?? "unknown",
              ...(asString(decObj["decision"]) === undefined
                ? {}
                : { decision: asString(decObj["decision"])! }),
              ...(asString(decObj["scope"]) === undefined
                ? {}
                : { scope: asString(decObj["scope"])! }),
              ...(asString(decObj["message"]) === undefined
                ? {}
                : { message: asString(decObj["message"])! }),
              ...(safeJsonPreview(decObj["response"], MAX_RESPONSE_PREVIEW_CHARS) === undefined
                ? {}
                : {
                    responsePreview: safeJsonPreview(
                      decObj["response"],
                      MAX_RESPONSE_PREVIEW_CHARS,
                    )!,
                  }),
              at: asString(decObj["at"]) ?? "",
            };

      const resolution: AutoswarmApprovalSummary["resolution"] | undefined =
        resObj === null
          ? undefined
          : {
              state: asString(resObj["state"]) ?? "resolved",
              at: asString(resObj["at"]) ?? "",
            };

      const replyError: AutoswarmApprovalSummary["replyError"] | undefined =
        errObj === null
          ? undefined
          : {
              error: asString(errObj["error"]) ?? "Reply failed",
              at: asString(errObj["at"]) ?? "",
              ...(asString(errObj["action"]) === undefined
                ? {}
                : { action: asString(errObj["action"])! }),
            };

      const responseFormat = asString(reqObj["response_format"]);
      const responseHelp = asString(reqObj["response_help"]);
      const nativeRequestPreview = safeJsonPreview(
        reqObj["native_request"],
        MAX_NATIVE_REQUEST_PREVIEW_CHARS,
      );

      approvals.push({
        requestId,
        callId: input.callId,
        agentId: input.agentId,
        kind,
        provider: asString(reqObj["provider"]) ?? "unknown",
        nativeRequestId,
        nativeTurn,
        workspace: asString(reqObj["workspace"]) ?? "",
        scopes: asStringArray(reqObj["scopes"]),
        delegateToParent,
        userRequired,
        pending,
        createdAt: asString(reqObj["created_at"]) ?? "",
        summary: parseApprovalSummaryText(reqObj, kind),
        ...(responseFormat === undefined ? {} : { responseFormat }),
        ...(responseHelp === undefined ? {} : { responseHelp }),
        ...(nativeRequestPreview === undefined ? {} : { nativeRequestPreview }),
        ...(decision === undefined ? {} : { decision }),
        ...(resolution === undefined ? {} : { resolution }),
        ...(replyError === undefined ? {} : { replyError }),
      });
    }

    return approvals;
  });

  const readAgentMessages = Effect.fn("AutoswarmObserver.readAgentMessages")(function* (input: {
    readonly agentDir: string;
    readonly agentId: string;
    readonly canonicalHome: string;
    readonly warnings: AutoswarmObserverWarning[];
  }): Effect.fn.Return<ReadonlyArray<RawAutoswarmMessage>> {
    const messagesDir = NodePath.join(input.agentDir, "messages");
    const listed = yield* listSubdirectoryNamesSafe({
      dirPath: messagesDir,
      canonicalHome: input.canonicalHome,
      platform,
      matchName: isValidMessageId,
    });
    for (const skipped of listed.skippedSymlinks) {
      input.warnings.push({
        code: "symlink_skipped",
        message: "Skipped symbolic link in messages directory.",
        target: skipped,
      });
    }

    const names = listed.names.slice(0, MAX_MESSAGES_PER_AGENT);
    const messages: RawAutoswarmMessage[] = [];

    for (const messageId of names) {
      const msgDir = NodePath.join(messagesDir, messageId);
      const msgRes = yield* readJsonObjectSafe(
        NodePath.join(msgDir, "message.json"),
        input.canonicalHome,
        platform,
      );
      if (msgRes.status === "missing") continue;
      if (msgRes.status === "symlink") {
        input.warnings.push({
          code: "symlink_skipped",
          message: "Skipped symbolic link for message.json.",
          target: messageId,
        });
        continue;
      }
      if (msgRes.status === "corrupt") {
        input.warnings.push({
          code: "corrupt_json",
          message: msgRes.message,
          target: messageId,
        });
        continue;
      }

      const delRes = yield* readJsonObjectSafe(
        NodePath.join(msgDir, "delivery.json"),
        input.canonicalHome,
        platform,
      );
      const msgObj = msgRes.value;
      const delObj = delRes.status === "ok" ? delRes.value : null;

      const rawContent = asString(msgObj["content"]) ?? "";
      const capped = capString(rawContent, MAX_MESSAGE_CONTENT_CHARS);
      const deliveryMode = asString(msgObj["delivery_mode"]);
      const deliveryAt = delObj ? asString(delObj["at"]) : undefined;
      const deliveryMechanism = delObj ? asString(delObj["mechanism"]) : undefined;
      const deliveryCallId = delObj ? asString(delObj["call_id"]) : undefined;
      const errorCode = delObj ? asString(delObj["error_code"]) : undefined;
      const error = delObj ? asString(delObj["error"]) : undefined;
      const reason = delObj ? asString(delObj["reason"]) : undefined;

      messages.push({
        messageId,
        agentId: input.agentId,
        kind: parseMessageKind(msgObj["kind"]),
        from: asString(msgObj["from"]) ?? "unknown",
        to: asString(msgObj["to"]) ?? input.agentId,
        content: capped.text,
        contentTruncated: capped.truncated,
        interrupt: msgObj["interrupt"] === true,
        replyTo: asNullableString(msgObj["reply_to"]),
        createdAt: asString(msgObj["created_at"]) ?? "",
        ...(deliveryMode === undefined ? {} : { deliveryMode }),
        deliveryState: delObj === null ? "queued" : parseDeliveryState(delObj["state"]),
        ...(deliveryAt === undefined ? {} : { deliveryAt }),
        ...(deliveryMechanism === undefined ? {} : { deliveryMechanism }),
        ...(deliveryCallId === undefined ? {} : { deliveryCallId }),
        ...(errorCode === undefined ? {} : { errorCode }),
        ...(error === undefined ? {} : { error }),
        ...(reason === undefined ? {} : { reason }),
      });
    }

    return messages;
  });

  const deriveCallStateAndResult = Effect.fn("AutoswarmObserver.deriveCallStateAndResult")(
    function* (input: {
      readonly callDir: string;
      readonly canonicalHome: string;
      readonly handleObj: Record<string, unknown> | null;
      readonly initialResultObj: Record<string, unknown> | null;
    }): Effect.fn.Return<{
      readonly state: AutoswarmCallState;
      readonly resultObj: Record<string, unknown> | null;
      readonly callAlive: boolean;
    }> {
      if (input.initialResultObj !== null) {
        return {
          state: parseOutcome(input.initialResultObj["outcome"]),
          resultObj: input.initialResultObj,
          callAlive: false,
        };
      }

      const pid = input.handleObj ? asNumber(input.handleObj["pid"]) : undefined;
      const livenessHandle: RunnerLivenessHandle | null =
        pid !== undefined
          ? {
              pid,
              identity: asNullableString(input.handleObj?.["identity"]),
              startedAt: asString(input.handleObj?.["started_at"]) ?? "",
            }
          : null;

      const alive = yield* probeRunnerAlive(input.callDir, livenessHandle, { platform });
      if (alive) {
        return { state: "running", resultObj: null, callAlive: true };
      }

      // Close publish-then-exit race by re-reading result.json once before marking interrupted.
      const reread = yield* readJsonObjectSafe(
        NodePath.join(input.callDir, "result.json"),
        input.canonicalHome,
        platform,
      );
      if (reread.status === "ok") {
        return {
          state: parseOutcome(reread.value["outcome"]),
          resultObj: reread.value,
          callAlive: false,
        };
      }

      return { state: "interrupted", resultObj: null, callAlive: false };
    },
  );

  const scanOnce = Effect.fn("AutoswarmObserver.scanOnce")(function* (
    observerSettings: ServerSettings["autoswarmObserver"],
  ): Effect.fn.Return<{
    readonly snapshot: AutoswarmSessionsSnapshot;
    readonly hasUnfinishedCalls: boolean;
  }> {
    const current = yield* SubscriptionRef.get(snapshotRef);
    const scannedAt = yield* nowIso;

    if (observerSettings.enabled !== true) {
      const candidate = buildDisabledSnapshot(current.snapshot.revision, scannedAt);
      const nextFp = snapshotFingerprint(candidate);
      const revision =
        nextFp === current.fingerprint ? current.snapshot.revision : current.snapshot.revision + 1;
      const finalSnapshot = buildDisabledSnapshot(revision, scannedAt);
      yield* SubscriptionRef.set(snapshotRef, {
        snapshot: finalSnapshot,
        fingerprint: nextFp,
        hasUnfinishedCalls: false,
      });
      return { snapshot: finalSnapshot, hasUnfinishedCalls: false };
    }

    const resolution = yield* resolveAndValidateAutoswarmHome({
      configuredHomePath: observerSettings.homePath,
      env,
      home,
      platform,
      stateDir: serverConfig.stateDir,
      fileSystem,
    });

    if (resolution.status !== "ready") {
      const warnings: AutoswarmObserverWarning[] =
        resolution.status === "rejected"
          ? [
              {
                code: resolution.code,
                message: resolution.message,
                target: resolution.homePath,
              },
            ]
          : [];
      const candidate = projectAutoswarmSnapshot({
        enabled: true,
        homePath: resolution.homePath,
        exists: false,
        revision: current.snapshot.revision,
        scannedAt,
        truncated: false,
        agents: [],
        calls: [],
        messages: [],
        warnings,
      });
      const nextFp = snapshotFingerprint(candidate);
      const revision =
        nextFp === current.fingerprint ? current.snapshot.revision : current.snapshot.revision + 1;
      const finalSnapshot: AutoswarmSessionsSnapshot = {
        ...candidate,
        revision,
        counts: { ...candidate.counts, revision },
      };
      yield* SubscriptionRef.set(snapshotRef, {
        snapshot: finalSnapshot,
        fingerprint: nextFp,
        hasUnfinishedCalls: false,
      });
      return { snapshot: finalSnapshot, hasUnfinishedCalls: false };
    }

    const { homePath, canonicalHome } = resolution;
    const warnings: AutoswarmObserverWarning[] = [];
    let truncated = false;

    // Optional config.json (for default delegate_to_parent).
    const configRes = yield* readJsonObjectSafe(
      NodePath.join(canonicalHome, "config.json"),
      canonicalHome,
      platform,
    );
    const configApprovals =
      configRes.status === "ok" ? asRecord(configRes.value["approvals"]) : undefined;
    const configDelegateDefault =
      typeof configApprovals?.["delegate_to_parent"] === "boolean"
        ? configApprovals["delegate_to_parent"]
        : true;

    // Scan agents/* and their messages/*.
    const agentsDir = NodePath.join(canonicalHome, "agents");
    const listedAgents = yield* listSubdirectoryNamesSafe({
      dirPath: agentsDir,
      canonicalHome,
      platform,
      matchName: isValidAgentId,
    });
    for (const skipped of listedAgents.skippedSymlinks) {
      warnings.push({
        code: "symlink_skipped",
        message: "Skipped symbolic link in agents directory.",
        target: skipped,
      });
    }
    if (listedAgents.names.length > MAX_SCANNED_AGENTS) {
      truncated = true;
      warnings.push({
        code: "scan_truncated",
        message: `Agent scan capped at ${MAX_SCANNED_AGENTS} entries.`,
      });
    }

    const agents: RawAutoswarmAgent[] = [];
    const messages: RawAutoswarmMessage[] = [];
    for (const agentId of listedAgents.names.slice(0, MAX_SCANNED_AGENTS)) {
      const agentDir = NodePath.join(agentsDir, agentId);
      const agentRes = yield* readJsonObjectSafe(
        NodePath.join(agentDir, "agent.json"),
        canonicalHome,
        platform,
      );
      if (agentRes.status === "ok") {
        const obj = agentRes.value;
        const title = asString(obj["title"]);
        const createdAt = asString(obj["created_at"]);
        agents.push({
          agentId: asString(obj["agent_id"]) ?? agentId,
          callId: asNullableString(obj["call_id"]),
          ownerId: asNullableString(obj["owner_id"]),
          name: asNullableString(obj["name"]),
          ...(title === undefined ? {} : { title }),
          deskController: obj["desk_controller"] === true,
          parent: parseParentBinding(obj["parent"]),
          ...(createdAt === undefined ? {} : { createdAt }),
        });
      } else if (agentRes.status === "symlink") {
        warnings.push({
          code: "symlink_skipped",
          message: "Skipped symbolic link for agent.json.",
          target: agentId,
        });
      } else if (agentRes.status === "corrupt") {
        warnings.push({
          code: "corrupt_json",
          message: agentRes.message,
          target: agentId,
        });
      }

      const agentMessages = yield* readAgentMessages({
        agentDir,
        agentId,
        canonicalHome,
        warnings,
      });
      for (const message of agentMessages) {
        messages.push(message);
      }
    }

    // Scan calls/* (metadata only — NEVER open or read events.jsonl/live.jsonl here).
    const callsDir = NodePath.join(canonicalHome, "calls");
    const listedCalls = yield* listSubdirectoryNamesSafe({
      dirPath: callsDir,
      canonicalHome,
      platform,
      matchName: isValidCallId,
    });
    for (const skipped of listedCalls.skippedSymlinks) {
      warnings.push({
        code: "symlink_skipped",
        message: "Skipped symbolic link in calls directory.",
        target: skipped,
      });
    }
    if (listedCalls.names.length > MAX_SCANNED_CALLS) {
      truncated = true;
      warnings.push({
        code: "scan_truncated",
        message: `Call scan capped at ${MAX_SCANNED_CALLS} entries.`,
      });
    }

    const calls: RawAutoswarmCall[] = [];
    let hasUnfinishedCalls = false;

    for (const callId of listedCalls.names.slice(0, MAX_SCANNED_CALLS)) {
      const callDir = NodePath.join(callsDir, callId);
      const taskRes = yield* readJsonObjectSafe(
        NodePath.join(callDir, "task.json"),
        canonicalHome,
        platform,
      );
      if (taskRes.status === "missing") continue;
      if (taskRes.status === "symlink") {
        warnings.push({
          code: "symlink_skipped",
          message: "Skipped symbolic link for task.json.",
          target: callId,
        });
        continue;
      }
      if (taskRes.status === "corrupt") {
        warnings.push({
          code: "corrupt_json",
          message: taskRes.message,
          target: callId,
        });
        continue;
      }

      const [handleRes, resultRes, cancelCheck, eventsCheck, liveCheck] = yield* Effect.all([
        readJsonObjectSafe(NodePath.join(callDir, "handle.json"), canonicalHome, platform),
        readJsonObjectSafe(NodePath.join(callDir, "result.json"), canonicalHome, platform),
        checkRegularFileSafe(NodePath.join(callDir, "cancel.json"), canonicalHome, platform),
        checkRegularFileSafe(NodePath.join(callDir, "events.jsonl"), canonicalHome, platform),
        checkRegularFileSafe(NodePath.join(callDir, "live.jsonl"), canonicalHome, platform),
      ]);

      const taskObj = taskRes.value;
      const handleObj = handleRes.status === "ok" ? handleRes.value : null;
      const initialResultObj = resultRes.status === "ok" ? resultRes.value : null;
      const hasCancel = cancelCheck.status === "ok";

      const { state, resultObj, callAlive } = yield* deriveCallStateAndResult({
        callDir,
        canonicalHome,
        handleObj,
        initialResultObj,
      });

      if (resultObj === null) {
        hasUnfinishedCalls = true;
      }

      const agentId = asString(taskObj["agent_id"]) ?? callId;
      const provider = asString(taskObj["provider"]) ?? "unknown";
      const delegateDefault =
        typeof taskObj["delegate_approvals"] === "boolean"
          ? taskObj["delegate_approvals"]
          : configDelegateDefault;

      const approvals = yield* readCallApprovals({
        callDir,
        callId,
        agentId,
        canonicalHome,
        callAlive,
        hasCancel,
        defaultDelegateToParent: delegateDefault,
        warnings,
      });

      const resultContent = resultObj ? asString(resultObj["content"]) : undefined;
      const nativeSessionId =
        asNullableString(resultObj?.["native_session_id"]) ??
        asNullableString(handleObj?.["native_session_id"]) ??
        asNullableString(taskObj["native_session_id"]);
      const communication = asRecord(taskObj["communication"]);

      calls.push({
        callId,
        agentId,
        controllerId: asNullableString(taskObj["controller_id"]),
        provider,
        state,
        model: asNullableString(taskObj["model"]),
        effort: asNullableString(taskObj["effort"]),
        workspace: asString(taskObj["workspace"]) ?? "",
        createdAt: asString(taskObj["created_at"]) ?? "",
        startedAt: asNullableString(handleObj?.["started_at"]),
        finishedAt: asNullableString(resultObj?.["finished_at"]),
        exitCode: resultObj ? (asNumber(resultObj["exit_code"]) ?? null) : null,
        finishReason: asNullableString(resultObj?.["finish_reason"]),
        error: asNullableString(resultObj?.["error"]),
        prompt: asString(taskObj["prompt"]) ?? "",
        resultPreview:
          resultContent !== undefined && resultContent.trim().length > 0
            ? previewText(resultContent, 200)
            : null,
        nativeSessionId,
        parent: parseParentBinding(taskObj["parent"]),
        communicationName: asNullableString(communication?.["name"]),
        hasEventsStream: eventsCheck.status === "ok",
        hasLiveStream: resultObj === null && liveCheck.status === "ok",
        approvals,
      });
    }

    const candidate = projectAutoswarmSnapshot({
      enabled: true,
      homePath,
      exists: true,
      revision: current.snapshot.revision,
      scannedAt,
      truncated,
      agents,
      calls,
      messages,
      warnings,
    });
    const nextFp = snapshotFingerprint(candidate);
    const revision =
      nextFp === current.fingerprint ? current.snapshot.revision : current.snapshot.revision + 1;
    const finalSnapshot: AutoswarmSessionsSnapshot = {
      ...candidate,
      revision,
      counts: { ...candidate.counts, revision },
    };

    yield* SubscriptionRef.set(snapshotRef, {
      snapshot: finalSnapshot,
      fingerprint: nextFp,
      hasUnfinishedCalls,
    });

    return { snapshot: finalSnapshot, hasUnfinishedCalls };
  });

  const readObserverSettings = settingsService.getSettings.pipe(
    Effect.map((settings) => settings.autoswarmObserver),
    Effect.mapError(
      (cause) =>
        new AutoswarmObserverError({
          reason: "read_failed",
          detail: "Failed to load AutoSwarm observer server settings.",
          cause,
        }),
    ),
  );

  const refreshSerialized = Effect.gen(function* () {
    const observer = yield* readObserverSettings;
    return yield* scanLock.withPermits(1)(scanOnce(observer));
  });

  const stopWatcherUnlocked: Effect.Effect<void> = Effect.gen(function* () {
    const active = yield* Ref.getAndSet(watchFiberRef, Option.none());
    yield* Ref.set(watchKeyRef, null);
    if (Option.isSome(active)) {
      yield* Fiber.interrupt(active.value);
    }
  });

  const stopWatcher: Effect.Effect<void> = watchLock.withPermits(1)(stopWatcherUnlocked);

  const runWatchLoop = (
    observerSettings: ServerSettings["autoswarmObserver"],
    ready: Deferred.Deferred<void>,
  ): Effect.Effect<void> =>
    Effect.scoped(
      Effect.gen(function* () {
        const resolution = yield* resolveAndValidateAutoswarmHome({
          configuredHomePath: observerSettings.homePath,
          env,
          home,
          platform,
          stateDir: serverConfig.stateDir,
          fileSystem,
        });

        const triggerQueue = yield* Queue.sliding<void>(1);
        const notify = () => {
          Queue.offerUnsafe(triggerQueue, undefined);
        };

        if (resolution.status === "ready") {
          yield* Effect.acquireRelease(
            Effect.sync(() => openDirectoryWatchers(resolution.canonicalHome, platform, notify)),
            (watchers) =>
              Effect.sync(() => {
                for (const watcher of watchers) {
                  watcher.close();
                }
              }),
          );
        } else if (resolution.status === "missing") {
          yield* Effect.acquireRelease(
            Effect.sync(() => openMissingHomeParentWatcher(resolution.homePath, notify)),
            (watchers) =>
              Effect.sync(() => {
                for (const watcher of watchers) {
                  watcher.close();
                }
              }),
          );
        }
        yield* Deferred.succeed(ready, undefined);

        // Debounced filesystem rescan fiber (coalesces bursts within 150ms).
        yield* Effect.forever(
          Effect.gen(function* () {
            yield* Queue.take(triggerQueue);
            yield* Effect.sleep(`${WATCH_DEBOUNCE_MS} millis`);
            // Drain any additional burst notifications collected during the debounce window.
            yield* Queue.clear(triggerQueue);
            const result = yield* refreshSerialized.pipe(Effect.option);
            if (
              Option.isSome(result) &&
              resolution.status === "missing" &&
              result.value.snapshot.exists
            ) {
              // Home directory appeared: reconcile to upgrade from parent watch to home watch.
              yield* reconcileWatcher.pipe(Effect.forkIn(serviceScope));
            }
          }),
        ).pipe(Effect.forkScoped);

        // Active-only 3s liveness heartbeat: sleeps passively on state changes when zero calls are active.
        return yield* Effect.forever(
          Effect.gen(function* () {
            const state = yield* SubscriptionRef.get(snapshotRef);
            if (!state.hasUnfinishedCalls) {
              yield* SubscriptionRef.changes(snapshotRef).pipe(
                Stream.filter((next) => next.hasUnfinishedCalls),
                Stream.runHead,
              );
              return;
            }
            yield* Effect.sleep(`${ACTIVE_LIVENESS_POLL_MS} millis`);
            yield* refreshSerialized.pipe(Effect.ignore);
          }),
        );
      }),
    ).pipe(Effect.ensuring(Deferred.succeed(ready, undefined)), Effect.ignore);

  const reconcileWatcher: Effect.Effect<void> = watchLock.withPermits(1)(
    Effect.gen(function* () {
      const closed = yield* Ref.get(closedRef);
      if (closed) {
        yield* stopWatcherUnlocked;
        return;
      }
      const subscribers = yield* Ref.get(subscriberCountRef);
      const observerOption = yield* readObserverSettings.pipe(Effect.option);
      if (Option.isNone(observerOption)) {
        yield* stopWatcherUnlocked;
        return;
      }
      const observer = observerOption.value;

      if (subscribers <= 0 || observer.enabled !== true) {
        yield* stopWatcherUnlocked;
        return;
      }

      const currentState = yield* SubscriptionRef.get(snapshotRef);
      const desiredKey = `${observer.enabled}:${observer.homePath}:${currentState.snapshot.exists}`;
      const currentKey = yield* Ref.get(watchKeyRef);
      const currentFiber = yield* Ref.get(watchFiberRef);
      if (Option.isSome(currentFiber) && currentKey === desiredKey) {
        return;
      }

      yield* stopWatcherUnlocked;
      yield* Ref.set(watchKeyRef, desiredKey);
      const ready = yield* Deferred.make<void>();
      const fiber = yield* runWatchLoop(observer, ready).pipe(Effect.forkIn(serviceScope));
      yield* Ref.set(watchFiberRef, Option.some(fiber));
      yield* Effect.raceFirst(Deferred.await(ready), Fiber.await(fiber).pipe(Effect.asVoid));
    }),
  );

  // React immediately when autoswarmObserver settings toggle or homePath changes.
  yield* settingsService.streamChanges.pipe(
    Stream.map((settings) => settings.autoswarmObserver),
    Stream.changesWith(
      (left, right) => left.enabled === right.enabled && left.homePath === right.homePath,
    ),
    Stream.runForEach(() =>
      refreshSerialized.pipe(Effect.andThen(reconcileWatcher), Effect.ignore),
    ),
    Effect.forkIn(serviceScope),
  );

  yield* Effect.addFinalizer(() => Ref.set(closedRef, true).pipe(Effect.andThen(stopWatcher)));

  const listSessions = Effect.fn("AutoswarmObserver.listSessions")(function* () {
    const { snapshot } = yield* refreshSerialized;
    return snapshot;
  });

  const subscribeSessions: Stream.Stream<AutoswarmSessionsSnapshot, AutoswarmObserverError> =
    Stream.unwrap(
      Effect.acquireRelease(
        Effect.gen(function* () {
          yield* Ref.update(subscriberCountRef, (count) => count + 1);
          yield* reconcileWatcher;
          const { snapshot } = yield* refreshSerialized.pipe(
            Effect.tap(() => reconcileWatcher),
            Effect.onError(() =>
              Ref.update(subscriberCountRef, (count) => Math.max(0, count - 1)).pipe(
                Effect.andThen(reconcileWatcher),
                Effect.ignore,
              ),
            ),
          );
          return snapshot;
        }),
        () =>
          Ref.update(subscriberCountRef, (count) => Math.max(0, count - 1)).pipe(
            Effect.andThen(reconcileWatcher),
            Effect.ignore,
          ),
      ).pipe(
        Effect.map((initial) =>
          Stream.make(initial).pipe(
            Stream.concat(
              SubscriptionRef.changes(snapshotRef).pipe(
                Stream.map((state) => state.snapshot),
                Stream.filter((next) => next.revision > initial.revision),
              ),
            ),
            Stream.changesWith((left, right) => left.revision === right.revision),
          ),
        ),
      ),
    );

  const subscribeCounts: Stream.Stream<AutoswarmCounts, AutoswarmObserverError> =
    subscribeSessions.pipe(
      Stream.map((snapshot) => snapshot.counts),
      Stream.changesWith(sameCounts),
    );

  const getCallDetail = Effect.fn("AutoswarmObserver.getCallDetail")(function* (
    input: AutoswarmGetCallDetailInput,
  ): Effect.fn.Return<AutoswarmCallDetail, AutoswarmObserverError> {
    const observerSettings = yield* readObserverSettings;
    if (observerSettings.enabled !== true) {
      return yield* new AutoswarmObserverError({
        reason: "disabled",
        detail: "AutoSwarm observer is disabled for this environment.",
        callId: input.callId,
      });
    }

    if (!isValidCallId(input.callId)) {
      return yield* new AutoswarmObserverError({
        reason: "invalid_id",
        detail: `Invalid AutoSwarm call ID: ${input.callId}`,
        callId: input.callId,
      });
    }

    const resolution = yield* resolveAndValidateAutoswarmHome({
      configuredHomePath: observerSettings.homePath,
      env,
      home,
      platform,
      stateDir: serverConfig.stateDir,
      fileSystem,
    });

    if (resolution.status === "rejected") {
      return yield* new AutoswarmObserverError({
        reason: "home_rejected",
        detail: resolution.message,
        callId: input.callId,
      });
    }

    if (resolution.status === "missing") {
      return yield* new AutoswarmObserverError({
        reason: "call_not_found",
        detail: `AutoSwarm home directory does not exist at ${resolution.homePath}.`,
        callId: input.callId,
      });
    }

    const { canonicalHome } = resolution;
    const callDir = NodePath.join(canonicalHome, "calls", input.callId);
    const warnings: AutoswarmObserverWarning[] = [];

    const callDirCheck = yield* checkRegularDirectorySafe(callDir, canonicalHome, platform);
    if (callDirCheck.status === "missing") {
      return yield* new AutoswarmObserverError({
        reason: "call_not_found",
        detail: `AutoSwarm call '${input.callId}' was not found.`,
        callId: input.callId,
      });
    }
    if (callDirCheck.status === "symlink") {
      return yield* new AutoswarmObserverError({
        reason: "home_rejected",
        detail: `AutoSwarm call '${input.callId}' is a symbolic link and was rejected.`,
        callId: input.callId,
      });
    }
    if (callDirCheck.status === "unreadable") {
      return yield* new AutoswarmObserverError({
        reason: "read_failed",
        detail: `Failed to inspect call '${input.callId}': ${callDirCheck.message}`,
        callId: input.callId,
      });
    }

    const taskRes = yield* readJsonObjectSafe(
      NodePath.join(callDirCheck.canonicalPath, "task.json"),
      canonicalHome,
      platform,
    );
    if (taskRes.status === "missing") {
      return yield* new AutoswarmObserverError({
        reason: "call_not_found",
        detail: `AutoSwarm call '${input.callId}' was not found.`,
        callId: input.callId,
      });
    }
    if (taskRes.status === "symlink") {
      return yield* new AutoswarmObserverError({
        reason: "home_rejected",
        detail: `AutoSwarm call '${input.callId}' is a symbolic link and was rejected.`,
        callId: input.callId,
      });
    }
    if (taskRes.status === "corrupt") {
      return yield* new AutoswarmObserverError({
        reason: "read_failed",
        detail: `Failed to read task.json for '${input.callId}': ${taskRes.message}`,
        callId: input.callId,
      });
    }

    const [
      configRes,
      handleRes,
      resultRes,
      deliveryRes,
      cancelRes,
      commErrorRes,
      eventsCheck,
      liveCheck,
    ] = yield* Effect.all([
      readJsonObjectSafe(NodePath.join(canonicalHome, "config.json"), canonicalHome, platform),
      readJsonObjectSafe(NodePath.join(callDir, "handle.json"), canonicalHome, platform),
      readJsonObjectSafe(NodePath.join(callDir, "result.json"), canonicalHome, platform),
      readJsonObjectSafe(NodePath.join(callDir, "delivery.json"), canonicalHome, platform),
      readJsonObjectSafe(NodePath.join(callDir, "cancel.json"), canonicalHome, platform),
      readJsonObjectSafe(
        NodePath.join(callDir, "communication-error.json"),
        canonicalHome,
        platform,
      ),
      checkRegularFileSafe(NodePath.join(callDir, "events.jsonl"), canonicalHome, platform),
      checkRegularFileSafe(NodePath.join(callDir, "live.jsonl"), canonicalHome, platform),
    ]);

    const taskObj = taskRes.value;
    const handleObj = handleRes.status === "ok" ? handleRes.value : null;
    const initialResultObj = resultRes.status === "ok" ? resultRes.value : null;
    const deliveryObj = deliveryRes.status === "ok" ? deliveryRes.value : null;
    const cancelObj = cancelRes.status === "ok" ? cancelRes.value : null;
    const commErrorObj = commErrorRes.status === "ok" ? commErrorRes.value : null;

    const { state, resultObj, callAlive } = yield* deriveCallStateAndResult({
      callDir,
      canonicalHome,
      handleObj,
      initialResultObj,
    });

    const agentId = asString(taskObj["agent_id"]) ?? input.callId;
    const provider = asString(taskObj["provider"]) ?? "unknown";
    const canonicalProvider = canonicalizeProvider(provider);
    const configApprovals =
      configRes.status === "ok" ? asRecord(configRes.value["approvals"]) : undefined;
    const defaultDelegate =
      typeof taskObj["delegate_approvals"] === "boolean"
        ? taskObj["delegate_approvals"]
        : typeof configApprovals?.["delegate_to_parent"] === "boolean"
          ? configApprovals["delegate_to_parent"]
          : true;

    const rawApprovals = yield* readCallApprovals({
      callDir,
      callId: input.callId,
      agentId,
      canonicalHome,
      callAlive,
      hasCancel: cancelObj !== null,
      defaultDelegateToParent: defaultDelegate,
      warnings,
    });

    // Check whether the owning parent node's active call is running to match model.ts needsUser parity.
    let parentRunning = false;
    let ownerId = asNullableString(taskObj["controller_id"]);
    if (isValidAgentId(agentId)) {
      const agentRes = yield* readJsonObjectSafe(
        NodePath.join(canonicalHome, "agents", agentId, "agent.json"),
        canonicalHome,
        platform,
      );
      if (agentRes.status === "ok") {
        ownerId = asNullableString(agentRes.value["owner_id"]) ?? ownerId;
      }
    }
    if (ownerId !== null && isValidAgentId(ownerId)) {
      let parentActiveCallId: string | null = isValidCallId(ownerId) ? ownerId : null;
      const parentAgentRes = yield* readJsonObjectSafe(
        NodePath.join(canonicalHome, "agents", ownerId, "agent.json"),
        canonicalHome,
        platform,
      );
      if (parentAgentRes.status === "ok") {
        const latestParentCall = asString(parentAgentRes.value["call_id"]);
        if (latestParentCall !== undefined && isValidCallId(latestParentCall)) {
          parentActiveCallId = latestParentCall;
        }
      }
      if (parentActiveCallId !== null) {
        const parentCallDir = NodePath.join(canonicalHome, "calls", parentActiveCallId);
        const parentCallDirCheck = yield* checkRegularDirectorySafe(
          parentCallDir,
          canonicalHome,
          platform,
        );
        if (parentCallDirCheck.status === "ok") {
          const [parentResult, parentHandle] = yield* Effect.all([
            readJsonObjectSafe(
              NodePath.join(parentCallDirCheck.canonicalPath, "result.json"),
              canonicalHome,
              platform,
            ),
            readJsonObjectSafe(
              NodePath.join(parentCallDirCheck.canonicalPath, "handle.json"),
              canonicalHome,
              platform,
            ),
          ]);
          const parentDerived = yield* deriveCallStateAndResult({
            callDir: parentCallDirCheck.canonicalPath,
            canonicalHome,
            handleObj: parentHandle.status === "ok" ? parentHandle.value : null,
            initialResultObj: parentResult.status === "ok" ? parentResult.value : null,
          });
          parentRunning = parentDerived.state === "running";
        }
      }
    }

    const approvals: AutoswarmApprovalSummary[] = rawApprovals.map((req) => ({
      requestId: req.requestId,
      callId: req.callId,
      agentId: req.agentId,
      kind: req.kind,
      provider: req.provider,
      nativeRequestId: req.nativeRequestId,
      nativeTurn: req.nativeTurn,
      workspace: req.workspace,
      scopes: [...req.scopes],
      delegateToParent: req.delegateToParent,
      userRequired: req.userRequired,
      pending: req.pending,
      needsUser: Boolean(
        req.pending && (req.userRequired || !req.delegateToParent || !parentRunning),
      ),
      createdAt: req.createdAt,
      summary: req.summary,
      ...(req.responseFormat === undefined ? {} : { responseFormat: req.responseFormat }),
      ...(req.responseHelp === undefined ? {} : { responseHelp: req.responseHelp }),
      ...(req.nativeRequestPreview === undefined
        ? {}
        : { nativeRequestPreview: req.nativeRequestPreview }),
      ...(req.decision === undefined ? {} : { decision: req.decision }),
      ...(req.resolution === undefined ? {} : { resolution: req.resolution }),
      ...(req.replyError === undefined ? {} : { replyError: req.replyError }),
    }));

    const rawMessages = isValidAgentId(agentId)
      ? yield* readAgentMessages({
          agentDir: NodePath.join(canonicalHome, "agents", agentId),
          agentId,
          canonicalHome,
          warnings,
        })
      : [];

    const messages = [...rawMessages]
      .sort((a, b) => {
        if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
        return a.messageId.localeCompare(b.messageId);
      })
      .map((msg) => ({
        messageId: msg.messageId,
        agentId: msg.agentId,
        kind: msg.kind,
        from: msg.from,
        to: msg.to,
        contentPreview: previewText(msg.content, 180),
        content: msg.content,
        contentTruncated: msg.contentTruncated,
        interrupt: msg.interrupt,
        replyTo: msg.replyTo,
        createdAt: msg.createdAt,
        ...(msg.deliveryMode === undefined ? {} : { deliveryMode: msg.deliveryMode }),
        deliveryState: msg.deliveryState,
        ...(msg.deliveryAt === undefined ? {} : { deliveryAt: msg.deliveryAt }),
        ...(msg.deliveryMechanism === undefined
          ? {}
          : { deliveryMechanism: msg.deliveryMechanism }),
        ...(msg.deliveryCallId === undefined ? {} : { deliveryCallId: msg.deliveryCallId }),
        ...(msg.errorCode === undefined ? {} : { errorCode: msg.errorCode }),
        ...(msg.error === undefined ? {} : { error: msg.error }),
        ...(msg.reason === undefined ? {} : { reason: msg.reason }),
      }));

    const nativeSessionId =
      asNullableString(resultObj?.["native_session_id"]) ??
      asNullableString(handleObj?.["native_session_id"]) ??
      asNullableString(taskObj["native_session_id"]);

    const streamRead = yield* readAutoswarmStreamPage({
      callDir,
      callId: input.callId,
      canonicalHome,
      platform,
      provider,
      nativeSessionId,
      hasResult: resultObj !== null,
      ...(input.before === undefined ? {} : { before: input.before }),
      ...(input.maxLines === undefined ? {} : { maxLines: input.maxLines }),
      includeRaw: input.includeRaw === true,
    });
    for (const warning of streamRead.warnings) {
      warnings.push(warning);
    }

    const rawPrompt = asString(taskObj["prompt"]) ?? "";
    const promptCapped = capString(rawPrompt, MAX_PROMPT_CHARS);
    const rawResultContent = resultObj ? (asString(resultObj["content"]) ?? "") : "";
    const resultCapped = capString(rawResultContent, MAX_RESULT_CONTENT_CHARS);

    const nativeTransport = asString(taskObj["native_transport"]);

    const handle: AutoswarmCallDetail["handle"] =
      handleObj === null
        ? null
        : {
            pid: asNumber(handleObj["pid"]) ?? 0,
            ...(asNumber(handleObj["child_pid"]) === undefined
              ? {}
              : { childPid: asNumber(handleObj["child_pid"])! }),
            phase: asString(handleObj["phase"]) ?? "unknown",
            startedAt: asString(handleObj["started_at"]) ?? "",
            account: asString(handleObj["account"]) ?? "",
            ...(asString(handleObj["native_version"]) === undefined
              ? {}
              : { nativeVersion: asString(handleObj["native_version"])! }),
            ...(asString(handleObj["endpoint"]) === undefined
              ? {}
              : { endpoint: asString(handleObj["endpoint"])! }),
            ...(handleObj["diagnostic"] === undefined
              ? {}
              : { diagnostic: asNullableString(handleObj["diagnostic"]) }),
          };

    const result: AutoswarmCallDetail["result"] =
      resultObj === null
        ? null
        : {
            outcome: parseOutcome(resultObj["outcome"]),
            content: resultCapped.text,
            contentTruncated: resultCapped.truncated,
            error: asNullableString(resultObj["error"]),
            ...(asString(resultObj["error_code"]) === undefined
              ? {}
              : { errorCode: asString(resultObj["error_code"])! }),
            exitCode: asNumber(resultObj["exit_code"]) ?? null,
            finishReason: asNullableString(resultObj["finish_reason"]),
            finishedAt: asString(resultObj["finished_at"]) ?? "",
          };

    const delivery: AutoswarmCallDetail["delivery"] =
      deliveryObj === null
        ? null
        : {
            state: asString(deliveryObj["state"]) ?? "pull",
            continued: deliveryObj["continued"] === true,
            at: asString(deliveryObj["at"]) ?? "",
            ...(asString(deliveryObj["mechanism"]) === undefined
              ? {}
              : { mechanism: asString(deliveryObj["mechanism"])! }),
            ...(asString(deliveryObj["error"]) === undefined
              ? {}
              : { error: asString(deliveryObj["error"])! }),
          };

    return {
      call: {
        callId: input.callId,
        agentId,
        controllerId: asNullableString(taskObj["controller_id"]),
        provider,
        canonicalProvider,
        state,
        model: asNullableString(taskObj["model"]),
        effort: asNullableString(taskObj["effort"]),
        workspace: asString(taskObj["workspace"]) ?? "",
        createdAt: asString(taskObj["created_at"]) ?? "",
        startedAt: asNullableString(handleObj?.["started_at"]),
        finishedAt: asNullableString(resultObj?.["finished_at"]),
        exitCode: resultObj ? (asNumber(resultObj["exit_code"]) ?? null) : null,
        finishReason: asNullableString(resultObj?.["finish_reason"]),
        error: asNullableString(resultObj?.["error"]),
        promptPreview: previewText(rawPrompt, 180),
        resultPreview:
          rawResultContent.trim().length > 0 ? previewText(rawResultContent, 200) : null,
        hasEventsStream: eventsCheck.status === "ok",
        hasLiveStream: resultObj === null && liveCheck.status === "ok",
        pendingApprovalCount: approvals.filter((a) => a.pending).length,
        needsUserCount: approvals.filter((a) => a.needsUser).length,
        totalApprovalCount: approvals.length,
      },
      prompt: promptCapped.text,
      promptTruncated: promptCapped.truncated,
      command: asStringArray(taskObj["command"]),
      returnMode: asString(taskObj["return_mode"]) ?? "wait",
      previousCall: asNullableString(taskObj["previous_call"]),
      nativeSessionId,
      ...(nativeTransport === undefined ? {} : { nativeTransport }),
      parent: parseParentBinding(taskObj["parent"]),
      handle,
      result,
      delivery,
      cancelledAt: asNullableString(cancelObj?.["at"]),
      communicationError: parseCommunicationError(commErrorObj),
      approvals,
      messages,
      stream: streamRead.page,
      warnings,
    };
  });

  return AutoswarmObserverService.of({
    listSessions: listSessions(),
    subscribeSessions,
    subscribeCounts,
    getCallDetail,
  });
});

export const layer = Layer.effect(AutoswarmObserverService, make);
