import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  AutoswarmApprovalId,
  AutoswarmCallId,
  AutoswarmMessageId,
  type AutoswarmApprovalSummary,
  type AutoswarmCallDetail,
  type AutoswarmCallSummary,
  type AutoswarmCounts,
  type AutoswarmMessageSummary,
  type AutoswarmNodeSummary,
  type AutoswarmSessionSummary,
  type AutoswarmSessionsSnapshot,
} from "@t3tools/contracts/autoswarm";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ServerConfig } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { SettingsIcon } from "lucide-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page as browserPage, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import type { ScopedSettingsPatch } from "~/components/settings/scopedSettings";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "~/components/ui/sidebar";
import type { EnvironmentPresentation } from "~/state/environments";
import { makeThreadProjectionFixture } from "~/test-fixtures";
import { render } from "../../../test/render";

const ENV_ID = EnvironmentId.make("env-local");
const OLD_ENV_ID = EnvironmentId.make("env-old");
const CALL_WAITING = AutoswarmCallId.make("call_11111111111111111111111111111111");
const CALL_RUNNING = AutoswarmCallId.make("call_22222222222222222222222222222222");
const CALL_DONE = AutoswarmCallId.make("call_33333333333333333333333333333333");
const APPROVAL_1 = AutoswarmApprovalId.make("approval_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
const MSG_1 = AutoswarmMessageId.make("msg_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");

const decodeServerConfig = Schema.decodeSync(ServerConfig);

function makeServerConfig(options: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly capable: boolean;
  readonly enabled: boolean;
  readonly homePath?: string | undefined;
}): ServerConfig {
  return decodeServerConfig({
    environment: {
      environmentId: options.environmentId,
      label: options.label,
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "1.0.0",
      orchestrationProtocolVersion: 2,
      capabilities: options.capable ? { autoswarmObserver: true } : {},
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3_session",
    },
    cwd: "/workspace/repo",
    keybindingsConfigPath: "/workspace/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/workspace/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: {
      autoswarmObserver: {
        enabled: options.enabled,
        homePath: options.homePath ?? "",
      },
    },
  });
}

function makeEnvPresentation(config: ServerConfig): EnvironmentPresentation {
  return {
    environmentId: config.environment.environmentId,
    label: config.environment.label,
    pinned: false,
    displayUrl: "http://localhost:12345",
    relayManaged: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId: config.environment.environmentId,
        label: config.environment.label,
        httpBaseUrl: "http://localhost:12345",
        wsBaseUrl: "ws://localhost:12345/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig: config,
  };
}

function makeCallSummary(
  callId: AutoswarmCallId,
  overrides: Partial<AutoswarmCallSummary> = {},
): AutoswarmCallSummary {
  return {
    callId,
    agentId: callId,
    controllerId: "main_00000000000000000000000000000001",
    provider: "omp",
    canonicalProvider: "omp",
    state: "running",
    model: "claude-sonnet-4-6",
    effort: "high",
    workspace: "/workspace/repo",
    createdAt: "2026-12-01T10:00:00.000Z",
    startedAt: "2026-12-01T10:00:01.000Z",
    finishedAt: null,
    exitCode: null,
    finishReason: null,
    error: null,
    promptPreview: "Inspect swarm worker",
    resultPreview: null,
    hasEventsStream: true,
    hasLiveStream: true,
    pendingApprovalCount: 0,
    needsUserCount: 0,
    totalApprovalCount: 0,
    ...overrides,
  };
}

function makeNodeSummary(
  id: string,
  overrides: Partial<AutoswarmNodeSummary> = {},
): AutoswarmNodeSummary {
  return {
    id,
    name: id,
    peerName: null,
    ownerId: null,
    controllerId: null,
    external: false,
    missingOwner: false,
    state: "running",
    latestCallId: null,
    provider: "omp",
    canonicalProvider: "omp",
    model: "claude-sonnet-4-6",
    effort: "high",
    workspace: "/workspace/repo",
    updatedAt: "2026-12-01T10:05:00.000Z",
    calls: [],
    pendingApprovalCount: 0,
    needsUserCount: 0,
    messageCount: 0,
    children: [],
    ...overrides,
  };
}

const pendingApproval: AutoswarmApprovalSummary = {
  requestId: APPROVAL_1,
  callId: CALL_WAITING,
  agentId: CALL_WAITING,
  kind: "approval_required",
  provider: "agy",
  nativeRequestId: 42,
  nativeTurn: 2,
  workspace: "/workspace/repo",
  scopes: ["once"],
  delegateToParent: false,
  userRequired: true,
  pending: true,
  needsUser: true,
  createdAt: "2026-12-01T10:04:00.000Z",
  summary: "Run deploy script against staging cluster",
  nativeRequestPreview: '{"tool":"bash","cmd":"./deploy.sh"}',
};

const peerMessage: AutoswarmMessageSummary = {
  messageId: MSG_1,
  agentId: CALL_WAITING,
  kind: "agent_message",
  from: "main_root",
  to: CALL_WAITING,
  contentPreview: "Share your verification report once staging finishes.",
  content: "Share your verification report once staging finishes.",
  contentTruncated: false,
  interrupt: false,
  replyTo: null,
  createdAt: "2026-12-01T10:03:00.000Z",
  deliveryState: "delivered",
};

function makeRichSnapshot(): AutoswarmSessionsSnapshot {
  const waitingCall = makeCallSummary(CALL_WAITING, {
    provider: "agy",
    canonicalProvider: "agy",
    pendingApprovalCount: 1,
    needsUserCount: 1,
    totalApprovalCount: 1,
  });
  const runningCall = makeCallSummary(CALL_RUNNING, {
    provider: "omp",
    canonicalProvider: "omp",
  });
  const doneCall = makeCallSummary(CALL_DONE, {
    provider: "claude-code",
    canonicalProvider: "claude-code",
    state: "completed",
    finishedAt: "2026-12-01T10:02:00.000Z",
    exitCode: 0,
    hasEventsStream: false,
    hasLiveStream: false,
  });

  const waitingSession: AutoswarmSessionSummary = {
    sessionId: "main_wait",
    root: makeNodeSummary("main_wait", {
      name: "Release deployment",
      state: "waiting",
      provider: "claude-code",
      canonicalProvider: "claude-code",
      children: [
        makeNodeSummary(CALL_WAITING, {
          name: "Staging verifier",
          peerName: "verifier",
          state: "waiting",
          provider: "agy",
          canonicalProvider: "agy",
          latestCallId: CALL_WAITING,
          calls: [waitingCall],
          pendingApprovalCount: 1,
          needsUserCount: 1,
          messageCount: 1,
        }),
      ],
    }),
    external: false,
    controllerId: null,
    counts: {
      running: 0,
      waiting: 1,
      delegated: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      interrupted: 0,
      total: 1,
    },
    updatedAt: "2026-12-01T10:05:00.000Z",
    done: false,
    messages: [peerMessage],
    pendingApprovals: [pendingApproval],
  };

  const runningSession: AutoswarmSessionSummary = {
    sessionId: "main_run",
    root: makeNodeSummary("main_run", {
      name: "OMP refactor swarm",
      state: "running",
      provider: "omp",
      canonicalProvider: "omp",
      latestCallId: CALL_RUNNING,
      calls: [runningCall],
    }),
    external: false,
    controllerId: null,
    counts: {
      running: 1,
      waiting: 0,
      delegated: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      interrupted: 0,
      total: 1,
    },
    updatedAt: "2026-12-01T10:04:00.000Z",
    done: false,
    messages: [],
    pendingApprovals: [],
  };

  const doneSession: AutoswarmSessionSummary = {
    sessionId: "main_done",
    root: makeNodeSummary("main_done", {
      name: "Completed audit",
      state: "completed",
      provider: "claude-code",
      canonicalProvider: "claude-code",
      latestCallId: CALL_DONE,
      calls: [doneCall],
    }),
    external: false,
    controllerId: null,
    counts: {
      running: 0,
      waiting: 0,
      delegated: 0,
      completed: 1,
      failed: 0,
      cancelled: 0,
      interrupted: 0,
      total: 1,
    },
    updatedAt: "2026-12-01T10:02:00.000Z",
    done: true,
    messages: [],
    pendingApprovals: [],
  };

  return {
    enabled: true,
    homePath: "/Users/dev/Library/Application Support/autoswarm",
    exists: true,
    revision: 3,
    scannedAt: "2026-12-01T10:05:00.000Z",
    truncated: false,
    counts: {
      enabled: true,
      exists: true,
      revision: 3,
      needsYou: 1,
      running: 1,
      total: 3,
    },
    sessions: [waitingSession, runningSession, doneSession],
    assistants: [],
    warnings: [],
  };
}

function makeCallDetail(callId: AutoswarmCallId): AutoswarmCallDetail {
  if (callId === CALL_DONE) {
    return {
      call: makeCallSummary(CALL_DONE, {
        provider: "claude-code",
        canonicalProvider: "claude-code",
        state: "completed",
        finishedAt: "2026-12-01T10:02:00.000Z",
        exitCode: 0,
        hasEventsStream: false,
        hasLiveStream: false,
      }),
      prompt: "Audit security boundaries",
      promptTruncated: false,
      command: ["claude", "--print"],
      returnMode: "result",
      previousCall: null,
      nativeSessionId: "sess-1",
      parent: null,
      handle: null,
      result: {
        outcome: "completed",
        content: "All security checks passed.",
        contentTruncated: false,
        error: null,
        exitCode: 0,
        finishReason: "end_turn",
        finishedAt: "2026-12-01T10:02:00.000Z",
      },
      delivery: null,
      cancelledAt: null,
      communicationError: null,
      approvals: [],
      messages: [],
      stream: {
        available: false,
        source: "none",
        events: [],
        before: 0,
        end: 0,
        size: 0,
        captureTruncated: false,
        oversizedLinesSkipped: 0,
        replayedBoundaryHit: false,
      },
      warnings: [],
    };
  }

  if (callId === CALL_RUNNING) {
    return {
      call: makeCallSummary(CALL_RUNNING, {
        provider: "omp",
        canonicalProvider: "omp",
      }),
      prompt: "Refactor parser module",
      promptTruncated: false,
      command: ["omp", "--mode", "rpc"],
      returnMode: "result",
      previousCall: null,
      nativeSessionId: "omp-sess-1",
      parent: null,
      handle: {
        pid: 41234,
        phase: "running",
        startedAt: "2026-12-01T10:00:01.000Z",
        account: "default",
      },
      result: null,
      delivery: null,
      cancelledAt: null,
      communicationError: null,
      approvals: [],
      messages: [],
      stream: {
        available: true,
        source: "events",
        events: [{ seq: "20", kind: "message", id: "msg-2", text: "Latest OMP parser output" }],
        before: 1024,
        end: 2048,
        size: 2048,
        captureTruncated: true,
        oversizedLinesSkipped: 1,
        replayedBoundaryHit: false,
      },
      warnings: [],
    };
  }

  return {
    call: makeCallSummary(CALL_WAITING, {
      provider: "agy",
      canonicalProvider: "agy",
      pendingApprovalCount: 1,
      needsUserCount: 1,
      totalApprovalCount: 1,
    }),
    prompt: "Verify staging release",
    promptTruncated: false,
    command: ["agy", "acp"],
    returnMode: "result",
    previousCall: null,
    nativeSessionId: "agy-sess-1",
    parent: null,
    handle: {
      pid: 31001,
      phase: "running",
      startedAt: "2026-12-01T10:00:01.000Z",
      account: "default",
    },
    result: null,
    delivery: null,
    cancelledAt: null,
    communicationError: null,
    approvals: [pendingApproval],
    messages: [peerMessage],
    stream: {
      available: true,
      source: "live",
      events: [{ seq: "10", kind: "message", id: "msg-1", text: "Awaiting staging approval." }],
      before: 0,
      end: 512,
      size: 512,
      captureTruncated: false,
      oversizedLinesSkipped: 0,
      replayedBoundaryHit: false,
    },
    warnings: [],
  };
}

const mockState = vi.hoisted(() => ({
  environments: [] as EnvironmentPresentation[],
  configs: new Map<EnvironmentId, ServerConfig>(),
  snapshot: null as AutoswarmSessionsSnapshot | null,
  details: new Map<string, AutoswarmCallDetail>(),
  olderPages: new Map<string, AutoswarmCallDetail>(),
  counts: null as AutoswarmCounts | null,
  sessionsQueryCalls: 0,
  olderFetches: [] as Array<{ readonly callId: string; readonly before?: number | undefined }>,
  updateSettings: vi.fn<(patch: ScopedSettingsPatch) => void>(),
  search: {} as Record<string, unknown>,
  navigateCalls: [] as Array<unknown>,
}));

vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments: mockState.environments,
    presentationById: new Map(),
  }),
  useConnectedEnvironmentIds: () => mockState.environments.map((env) => env.environmentId),
  usePrimaryEnvironmentId: () => mockState.environments[0]?.environmentId ?? null,
  usePrimaryEnvironment: () => mockState.environments[0] ?? null,
  readEnvironment: (id: EnvironmentId) =>
    mockState.environments.find((env) => env.environmentId === id) ?? null,
}));

vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: () => mockState.configs as never,
  useProjects: () => [],
}));

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set(mockState.environments.map((env) => env.environmentId)),
}));

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      autoswarmSessions: ((target: { readonly environmentId: EnvironmentId }) => ({
        kind: "sessions",
        environmentId: target.environmentId,
      })) as never,
      autoswarmCounts: ((target: { readonly environmentId: EnvironmentId }) =>
        Atom.make(
          mockState.counts
            ? AsyncResult.success(mockState.counts)
            : AsyncResult.initial<AutoswarmCounts, never>(false),
        ).pipe(Atom.withLabel(`mock-autoswarm-counts:${target.environmentId}`))) as never,
      autoswarmCallDetail: ((target: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly callId: AutoswarmCallId; readonly before?: number };
      }) => ({
        kind: "detail",
        environmentId: target.environmentId,
        input: target.input,
      })) as never,
    },
  };
});

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((
    request: {
      readonly kind?: "sessions" | "detail";
      readonly input?: { readonly callId: AutoswarmCallId };
    } | null,
  ) => {
    if (request?.kind === "sessions") {
      mockState.sessionsQueryCalls += 1;
      return {
        data: mockState.snapshot,
        dataUpdatedAt: 1,
        error: null,
        failure: null,
        isPending: false,
        isSuccess: mockState.snapshot !== null,
        refresh: vi.fn(),
      };
    }
    if (request?.kind === "detail" && request.input) {
      const detail = mockState.details.get(request.input.callId) ?? null;
      return {
        data: detail,
        dataUpdatedAt: 1,
        error: null,
        failure: null,
        isPending: false,
        isSuccess: detail !== null,
        refresh: vi.fn(),
      };
    }
    return {
      data: null,
      dataUpdatedAt: 0,
      error: null,
      failure: null,
      isPending: false,
      isSuccess: false,
      refresh: vi.fn(),
    };
  }) as never,
}));

vi.mock(import("~/state/use-atom-query-runner"), async (original) => ({
  ...(await original()),
  useAtomQueryRunner: (() =>
    async (target: {
      readonly input: { readonly callId: AutoswarmCallId; readonly before?: number };
    }) => {
      mockState.olderFetches.push({
        callId: target.input.callId,
        before: target.input.before,
      });
      const older = mockState.olderPages.get(`${target.input.callId}:${target.input.before ?? 0}`);
      return older
        ? { _tag: "Success", value: older }
        : { _tag: "Failure", cause: new Error("Missing page") };
    }) as never,
}));

vi.mock(import("~/components/settings/useScopedSettings"), async (original) => ({
  ...(await original()),
  useUpdateScopedSettings: () => mockState.updateSettings,
}));

vi.mock("~/components/ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <div data-testid="chat-markdown">{text}</div>,
}));

import { AutoSwarmLabsSettingsRows } from "./AutoSwarmLabsSettingsRows";
import { AutoSwarmPage } from "./AutoSwarmPage";
import { AutoswarmProviderBadge } from "./autoswarmProviders";
import { AutoSwarmSessionTree } from "./AutoSwarmSessionTree";
import { AutoswarmApprovalCard } from "./AutoSwarmStatusBadge";
import { AutoSwarmWorkerInspector } from "./AutoSwarmWorkerInspector";
import { HudAutoSwarmLinksCard } from "./HudAutoSwarmLinksCard";
import { SidebarSwarmUtilityItem } from "./SidebarSwarmUtilityItem";

function setupEnvironment(options: {
  readonly capable: boolean;
  readonly enabled: boolean;
  readonly homePath?: string;
  readonly snapshot?: AutoswarmSessionsSnapshot | null;
}) {
  const envId = options.capable ? ENV_ID : OLD_ENV_ID;
  const config = makeServerConfig({
    environmentId: envId,
    label: options.capable ? "Local Mac" : "Legacy Server",
    capable: options.capable,
    enabled: options.enabled,
    homePath: options.homePath,
  });
  mockState.environments = [makeEnvPresentation(config)];
  mockState.configs = new Map([[envId, config]]);
  mockState.snapshot = options.snapshot === undefined ? makeRichSnapshot() : options.snapshot;
  mockState.details = new Map([
    [CALL_WAITING, makeCallDetail(CALL_WAITING)],
    [CALL_RUNNING, makeCallDetail(CALL_RUNNING)],
    [CALL_DONE, makeCallDetail(CALL_DONE)],
  ]);
  mockState.olderPages = new Map([
    [
      `${CALL_RUNNING}:1024`,
      {
        ...makeCallDetail(CALL_RUNNING),
        stream: {
          available: true,
          source: "events",
          events: [{ seq: "1", kind: "message", id: "msg-0", text: "Earlier OMP stream event" }],
          before: 0,
          end: 1024,
          size: 2048,
          captureTruncated: true,
          oversizedLinesSkipped: 0,
          replayedBoundaryHit: false,
        },
      },
    ],
  ]);
  mockState.counts = {
    enabled: options.enabled,
    exists: true,
    revision: 3,
    needsYou: 1,
    running: 2,
    total: 3,
  };
  mockState.sessionsQueryCalls = 0;
  mockState.olderFetches = [];
  mockState.updateSettings.mockReset();
}

async function setDesktopViewport() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  await browserPage.viewport(1280, 820);
  return { [Symbol.asyncDispose]: () => browserPage.viewport(width, height) };
}

describe("AutoSwarmPage & Observer UI", () => {
  it("supports 3-tab switching, worker inspection, read-only approval CLI copy, older event paging, missing-stream notice, and P2P messages", async () => {
    setupEnvironment({ capable: true, enabled: true });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    await using _desktop = await setDesktopViewport();
    await using screen = await render(
      <SidebarProvider>
        <AutoSwarmPage />
      </SidebarProvider>,
      { router: "/swarm" },
    );

    // Defaults to Needs you tab with read-only badge and pending approval CLI copy hint
    await expect.element(screen.getByText("Read-only")).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Release deployment" })).toBeVisible();
    await expect
      .element(screen.getByText("Run deploy script against staging cluster"))
      .toBeVisible();
    await expect
      .element(screen.getByText(/Read-only observer: respond from your terminal/))
      .toBeVisible();

    await screen.getByRole("button", { name: "Copy allow command" }).click();
    expect(writeText).toHaveBeenCalledWith(`autoswarm approve ${APPROVAL_1} --allow --scope once`);

    // Switch to Messages view inside session
    await screen.getByRole("button", { name: /Messages \(1\)/ }).click();
    await expect
      .element(screen.getByText("Share your verification report once staging finishes."))
      .toBeVisible();

    // Switch back to Hierarchy & worker, then switch list tab to Running and inspect OMP worker
    await screen.getByRole("button", { name: "Hierarchy & worker" }).click();
    await screen.getByRole("button", { name: /Running/ }).click();
    await screen.getByRole("button", { name: /OMP refactor swarm/ }).click();

    await expect.element(screen.getByText("Latest OMP parser output")).toBeVisible();
    await expect.element(screen.getByTestId("autoswarm-capture-truncated")).toBeVisible();

    // On-demand backward pagination loads earlier events
    await screen.getByTestId("autoswarm-load-older-events").click();
    await expect.element(screen.getByText("Earlier OMP stream event")).toBeVisible();
    expect(mockState.olderFetches).toEqual([{ callId: CALL_RUNNING, before: 1024 }]);

    // Switch to All tab and inspect completed call with stream.available === false
    await screen.getByRole("button", { name: /All/ }).click();
    await screen.getByRole("button", { name: /Completed audit/ }).click();
    await expect.element(screen.getByTestId("autoswarm-stream-unavailable")).toBeVisible();
    await expect.element(screen.getByText("All security checks passed.")).toBeVisible();
  });

  it("degrades honestly for older servers without issuing observer RPCs", async () => {
    setupEnvironment({ capable: false, enabled: false });
    await using screen = await render(
      <SidebarProvider>
        <AutoSwarmPage />
      </SidebarProvider>,
      { router: "/swarm" },
    );

    await expect
      .element(screen.getByText("AutoSwarm observer is not supported on Legacy Server"))
      .toBeVisible();
    expect(mockState.sessionsQueryCalls).toBe(0);
  });

  it("degrades honestly when observer setting is disabled without issuing observer RPCs", async () => {
    setupEnvironment({ capable: true, enabled: false });
    await using screen = await render(
      <SidebarProvider>
        <AutoSwarmPage />
      </SidebarProvider>,
      { router: "/swarm" },
    );

    await expect.element(screen.getByText("AutoSwarm observer is off")).toBeVisible();
    expect(mockState.sessionsQueryCalls).toBe(0);
  });

  it("renders honest missing-directory and TCC-rejected home states", async () => {
    setupEnvironment({
      capable: true,
      enabled: true,
      snapshot: {
        ...makeRichSnapshot(),
        exists: false,
        sessions: [],
        warnings: [],
      },
    });
    {
      await using screen = await render(
        <SidebarProvider>
          <AutoSwarmPage />
        </SidebarProvider>,
        { router: "/swarm" },
      );
      await expect.element(screen.getByText("AutoSwarm directory not found")).toBeVisible();
    }

    setupEnvironment({
      capable: true,
      enabled: true,
      snapshot: {
        ...makeRichSnapshot(),
        exists: false,
        sessions: [],
        warnings: [
          {
            code: "home_rejected_tcc",
            message: "Path points into a macOS privacy-protected folder.",
          },
        ],
      },
    });
    {
      await using screen = await render(
        <SidebarProvider>
          <AutoSwarmPage />
        </SidebarProvider>,
        { router: "/swarm" },
      );
      await expect.element(screen.getByTestId("autoswarm-home-rejected")).toBeVisible();
      await expect
        .element(screen.getByText("Path points into a macOS privacy-protected folder."))
        .toBeVisible();
    }
  });

  it("keeps the environment picker visible when deep-linked to an incapable environment alongside one enabled environment", async () => {
    const enabledConfig = makeServerConfig({
      environmentId: ENV_ID,
      label: "Local Mac",
      capable: true,
      enabled: true,
    });
    const oldConfig = makeServerConfig({
      environmentId: OLD_ENV_ID,
      label: "Legacy Server",
      capable: false,
      enabled: false,
    });
    mockState.environments = [makeEnvPresentation(enabledConfig), makeEnvPresentation(oldConfig)];
    mockState.configs = new Map([
      [ENV_ID, enabledConfig],
      [OLD_ENV_ID, oldConfig],
    ]);
    mockState.snapshot = makeRichSnapshot();
    mockState.sessionsQueryCalls = 0;

    await using screen = await render(
      <SidebarProvider>
        <AutoSwarmPage />
      </SidebarProvider>,
      { router: `/swarm?env=${OLD_ENV_ID}` },
    );

    await expect
      .element(screen.getByText("AutoSwarm observer is not supported on Legacy Server"))
      .toBeVisible();
    const envPicker = screen.getByRole("combobox", { name: "Environment" });
    await expect.element(envPicker).toBeVisible();
    await expect.element(envPicker).toHaveTextContent("Legacy Server");
    expect(mockState.sessionsQueryCalls).toBe(0);
  });

  it("labels ascending call history chronologically (#1 oldest to #N newest)", async () => {
    const olderCall = makeCallSummary(CALL_DONE, {
      createdAt: "2026-12-01T09:00:00.000Z",
      state: "completed",
    });
    const newerCall = makeCallSummary(CALL_RUNNING, {
      createdAt: "2026-12-01T10:00:00.000Z",
      state: "running",
    });
    const root = makeNodeSummary("agent_multi", {
      name: "Continued worker",
      latestCallId: CALL_RUNNING,
      calls: [olderCall, newerCall],
    });
    const onSelectCall = vi.fn();

    await using screen = await render(
      <AutoSwarmSessionTree
        root={root}
        selectedCallId={CALL_RUNNING}
        onSelectCall={onSelectCall}
      />,
      { router: "/swarm" },
    );

    const firstCallButton = screen.getByRole("button", { name: /^#1 call_33333333/ });
    const secondCallButton = screen.getByRole("button", { name: /^#2 call_22222222/ });
    await expect.element(firstCallButton).toBeVisible();
    await expect.element(secondCallButton).toBeVisible();

    await firstCallButton.click();
    expect(onSelectCall).toHaveBeenCalledWith(CALL_DONE);
  });

  it("collapses resolved approvals behind Approval history below Result and omits duplicate generic summaries", async () => {
    setupEnvironment({ capable: true, enabled: true });
    const resolvedApproval: AutoswarmApprovalSummary = {
      ...pendingApproval,
      requestId: AutoswarmApprovalId.make("approval_cccccccccccccccccccccccccccccccc"),
      callId: CALL_DONE,
      agentId: CALL_DONE,
      pending: false,
      needsUser: false,
      summary: "Approval required",
      resolution: { state: "replied", at: "2026-12-01T10:01:30.000Z" },
      decision: {
        decision: "allow",
        actor: "parent",
        at: "2026-12-01T10:01:25.000Z",
      },
    };
    mockState.details.set(CALL_DONE, {
      ...makeCallDetail(CALL_DONE),
      approvals: [resolvedApproval],
    });

    await using screen = await render(
      <AutoSwarmWorkerInspector environmentId={ENV_ID} callId={CALL_DONE} />,
      { router: "/swarm" },
    );

    const resultSection = screen.getByTestId("autoswarm-worker-result");
    const historyTrigger = screen.getByRole("button", { name: "Approval history (1)" });
    await expect.element(resultSection).toBeVisible();
    await expect.element(historyTrigger).toBeVisible();
    await expect.element(screen.getByTestId("autoswarm-pending-approvals")).not.toBeInTheDocument();

    // Resolved approvals are collapsed by default so Result is never buried
    await expect.element(screen.getByTestId("autoswarm-approval-card")).not.toBeInTheDocument();

    await historyTrigger.click();
    const card = screen.getByTestId("autoswarm-approval-card");
    await expect.element(card).toBeVisible();
    // Duplicate generic "Approval required" summary paragraph is omitted (appears only once as card heading)
    expect(screen.getByText("Approval required").elements()).toHaveLength(1);
  });

  it("omits duplicate Interaction required summary while keeping informative summaries", async () => {
    const genericInteraction: AutoswarmApprovalSummary = {
      ...pendingApproval,
      kind: "interaction_required",
      summary: "  Interaction required  ",
    };
    await using screen = await render(<AutoswarmApprovalCard approval={genericInteraction} />, {
      router: "/swarm",
    });
    expect(screen.getByText("Interaction required").elements()).toHaveLength(1);
  });

  it("renders the Devin provider badge with DV monogram and canonical provider attribute", async () => {
    await using screen = await render(<AutoswarmProviderBadge provider="devin" />, {
      router: "/swarm",
    });
    const badge = screen.getByTestId("autoswarm-provider-badge");
    await expect.element(badge).toBeVisible();
    await expect.element(badge).toHaveAttribute("data-provider", "devin");
    await expect.element(badge).toHaveTextContent("DVDevin");
  });
});

describe("AutoSwarm entry points & hooks", () => {
  it("hides Labs settings on incapable servers and saves toggle + custom homePath on capable servers", async () => {
    setupEnvironment({ capable: false, enabled: false });
    {
      await using screen = await render(
        <SettingsScopeProvider search={{}} onChange={() => {}}>
          <AutoSwarmLabsSettingsRows />
        </SettingsScopeProvider>,
        { router: "/settings/labs" },
      );
      expect(screen.container.textContent).toBe("");
    }

    setupEnvironment({ capable: true, enabled: false });
    {
      await using screen = await render(
        <SettingsScopeProvider search={{}} onChange={() => {}}>
          <AutoSwarmLabsSettingsRows />
        </SettingsScopeProvider>,
        { router: "/settings/labs" },
      );
      const toggle = screen.getByRole("switch", { name: "AutoSwarm observer" });
      await expect.element(toggle).toBeVisible();
      await toggle.click();
      expect(mockState.updateSettings).toHaveBeenCalledWith({
        autoswarmObserver: { enabled: true },
      });
    }

    setupEnvironment({ capable: true, enabled: true, homePath: "" });
    {
      await using screen = await render(
        <SettingsScopeProvider search={{}} onChange={() => {}}>
          <AutoSwarmLabsSettingsRows />
        </SettingsScopeProvider>,
        { router: "/settings/labs" },
      );
      const input = screen.getByRole("textbox", { name: "AutoSwarm home path" });
      await userEvent.type(input, "/opt/autoswarm");
      await userEvent.keyboard("{Enter}");
      expect(mockState.updateSettings).toHaveBeenCalledWith({
        autoswarmObserver: { homePath: "/opt/autoswarm" },
      });
    }
  });

  it("renders sidebar utility button with live badge counts only when enabled", async () => {
    setupEnvironment({ capable: true, enabled: false });
    {
      await using screen = await render(
        <SidebarProvider>
          <SidebarMenu>
            <SidebarSwarmUtilityItem onOpen={vi.fn()} />
          </SidebarMenu>
        </SidebarProvider>,
        { router: "/" },
      );
      await expect.element(screen.getByTestId("sidebar-autoswarm-button")).not.toBeInTheDocument();
    }

    setupEnvironment({ capable: true, enabled: true });
    const onOpen = vi.fn();
    {
      await using screen = await render(
        <SidebarProvider>
          <SidebarMenu className="flex-row items-center">
            <SidebarMenuItem className="shrink-0">
              <SidebarMenuButton
                aria-label="Settings"
                data-testid="sidebar-settings-ref"
                size="icon"
              >
                <SettingsIcon />
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarSwarmUtilityItem onOpen={onOpen} />
          </SidebarMenu>
        </SidebarProvider>,
        { router: "/" },
      );
      const badge = screen.getByTestId("sidebar-autoswarm-badge");
      await expect.element(badge).toHaveTextContent("1");
      await expect.element(badge).toHaveAttribute("data-tone", "warning");

      const refButton = screen.getByTestId("sidebar-settings-ref").element();
      const swarmButton = screen.getByTestId("sidebar-autoswarm-button").element();
      const refSvg = refButton.querySelector("svg");
      const swarmSvg = swarmButton.querySelector("svg");
      const badgeEl = badge.element();
      expect(refSvg).not.toBeNull();
      expect(swarmSvg).not.toBeNull();

      // SVG must render at 16x16 matching sibling utility icons and sit directly inside SidebarMenuButton.
      const refRect = refSvg!.getBoundingClientRect();
      const swarmRect = swarmSvg!.getBoundingClientRect();
      expect(Math.round(swarmRect.width)).toBe(Math.round(refRect.width));
      expect(Math.round(swarmRect.height)).toBe(Math.round(refRect.height));
      expect(Math.round(swarmRect.width)).toBe(16);
      expect(swarmSvg!.parentElement).toBe(swarmButton);
      expect(badgeEl.parentElement).toBe(swarmButton.parentElement);

      const refStyle = getComputedStyle(refSvg!);
      const swarmStyle = getComputedStyle(swarmSvg!);
      expect(swarmStyle.color).toBe(refStyle.color);
      expect(swarmStyle.strokeWidth).toBe(refStyle.strokeWidth);
      expect(getComputedStyle(badgeEl.parentElement!).overflow).toBe("visible");

      await screen.getByTestId("sidebar-autoswarm-button").click();
      expect(onOpen).toHaveBeenCalledOnce();
    }
  });

  it("renders Thread HUD AutoSwarm call link card when call_<hex> appears on an enabled environment", async () => {
    setupEnvironment({ capable: true, enabled: true });
    const now = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
    const base = makeThreadProjectionFixture();
    const projection = {
      ...base,
      messages: [
        {
          id: MessageId.make("m-swarm"),
          threadId: ThreadId.make("thread-1"),
          runId: null,
          nodeId: null,
          role: "assistant" as const,
          text: `Launched worker ${CALL_WAITING} to verify staging.`,
          attachments: [],
          streaming: false,
          createdBy: "agent" as const,
          creationSource: "provider" as const,
          createdAt: now,
          updatedAt: now,
        },
      ],
    };

    await using screen = await render(
      <HudAutoSwarmLinksCard environmentId={ENV_ID} projection={projection} />,
      { router: "/" },
    );
    await expect.element(screen.getByTestId("hud-autoswarm-links-card")).toBeVisible();
    const link = screen.getByTestId("hud-autoswarm-call-link");
    await expect.element(link).toHaveAttribute("data-call-id", CALL_WAITING);
    await expect.element(link).toMatchTextContent("Staging verifier");
  });
});
