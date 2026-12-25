import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshot } from "@t3tools/contracts/providerUsageLimits";
import type { ResourceTelemetrySnapshot } from "@t3tools/contracts/resourceTelemetry";
import type { ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { ChatCanvasContext } from "../../components/chat/ChatCanvasContext";
import { resolveChatCanvasLayout } from "../../components/chat/chatCanvasLayout";
import { ThreadDetailsPanel } from "../../components/chat/ThreadDetailsPanel";
import type { ThreadDetailsUsageInput } from "../../components/chat/ThreadDetailsUsage";
import { PopoverCreateHandle } from "../../components/ui/popover";
import { useNowMinute } from "../../hooks/useNowMinute";
import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { useResourceTelemetry } from "../../lib/resourceTelemetryState";
import { openSideThread } from "../../lib/sideChatPane";
import { useThreadDiscoveredPorts } from "../../portDiscoveryState";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import {
  useProject,
  useProjects,
  useQuietThreadProjection,
  useQuietThreadShell,
  useServerConfigs,
  useThreadError,
} from "../../state/entities";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { HUD_OPTIONS_STORAGE_KEY, useHudOptionsStore } from "./hudOptionsStore";
import { ThreadHudHeader, ThreadHudSections } from "./ThreadHudSections";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../hooks/useNowMinute", { spy: true });
vi.mock("../../lib/resourceTelemetryState", { spy: true });
vi.mock("../../portDiscoveryState", { spy: true });
vi.mock("../../lib/sideChatPane", { spy: true });

const ENV_ID = EnvironmentId.make("env-local");
const THREAD_ID = ThreadId.make("thread-hud-1");
const CHILD_THREAD_ID = ThreadId.make("thread-sub-1");
const PROJECT_ID = ProjectId.make("proj-1");
const PROVIDER_DRIVER = ProviderDriverKind.make("claudeAgent");
const PROVIDER_ID = ProviderInstanceId.make("claudeAgent");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pt-1");
const EMPTY_SOURCES: ThreadDetailsUsageInput["sources"] = [];
const BASE_NOW_MINUTE = "2026-11-23T12:00";
const BASE_NOW_MS = Date.parse(`${BASE_NOW_MINUTE}:00Z`);

function utc(iso: string) {
  return DateTime.makeUnsafe(iso);
}

function makeRichStructure(): EnvironmentThreadStructure {
  const base = makeThreadProjectionFixture();
  const modelSelection = {
    instanceId: PROVIDER_ID,
    model: "claude-sonnet-4-6",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const startedAt = utc("2026-11-23T11:58:00.000Z");
  const completedAt = utc("2026-11-23T11:58:10.000Z");

  return {
    environmentId: ENV_ID,
    projection: {
      ...base,
      thread: {
        ...base.thread,
        id: THREAD_ID,
        projectId: PROJECT_ID,
        title: "Implement HUD",
        providerInstanceId: PROVIDER_ID,
        activeProviderThreadId: PROVIDER_THREAD_ID,
        modelSelection,
        interactionMode: "plan",
        runtimeMode: "full-access",
      },
      runs: [
        {
          id: RunId.make("run-1"),
          threadId: THREAD_ID,
          ordinal: 1,
          providerInstanceId: PROVIDER_ID,
          modelSelection,
          providerThreadId: PROVIDER_THREAD_ID,
          userMessageId: MessageId.make("msg-u1"),
          rootNodeId: NodeId.make("node-1"),
          activeAttemptId: null,
          status: "completed",
          requestedAt: startedAt,
          startedAt,
          completedAt,
          checkpointId: null,
          contextHandoffId: null,
        },
      ],
      providerTurns: [
        {
          id: ProviderTurnId.make("turn-1"),
          providerThreadId: PROVIDER_THREAD_ID,
          nodeId: NodeId.make("node-1"),
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal: 1,
          status: "completed",
          startedAt,
          completedAt,
          model: "claude-opus-4-6",
          tokenUsage: {
            usedTokens: 210_000,
            maxTokens: 250_000,
            inputTokens: 100_000,
            cachedInputTokens: 80_000,
            outputTokens: 600,
            reasoningOutputTokens: 120,
            autoCompactThreshold: 225_000,
            updatedAt: "2026-11-23T11:58:10.000Z",
          },
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 100_000,
            cachedInputTokens: 80_000,
            outputTokens: 600,
            reasoningTokens: 120,
            hasSubagents: true,
            models: ["claude-opus-4-6"],
          },
        },
      ],
      subagents: [
        {
          id: NodeId.make("sub-1"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          parentNodeId: NodeId.make("node-1"),
          origin: "app_owned",
          createdBy: "agent",
          driver: PROVIDER_DRIVER,
          providerInstanceId: PROVIDER_ID,
          providerThreadId: null,
          childThreadId: CHILD_THREAD_ID,
          nativeTaskRef: null,
          prompt: "Audit metrics",
          title: "Metrics Auditor",
          model: "claude-opus-4-6",
          status: "running",
          result: null,
          startedAt,
          completedAt: null,
          updatedAt: completedAt,
        },
      ],
      turnItems: [
        {
          id: TurnItemId.make("item-cmd-ok"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          nodeId: NodeId.make("node-t1"),
          providerThreadId: PROVIDER_THREAD_ID,
          providerTurnId: ProviderTurnId.make("turn-1"),
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 3,
          status: "completed",
          title: null,
          startedAt,
          completedAt,
          updatedAt: completedAt,
          type: "command_execution",
          input: "vp test run",
          output: "All passed".repeat(20),
          exitCode: 0,
        },
        {
          id: TurnItemId.make("item-cmd-fail"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          nodeId: NodeId.make("node-t2"),
          providerThreadId: PROVIDER_THREAD_ID,
          providerTurnId: ProviderTurnId.make("turn-1"),
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 4,
          status: "failed",
          title: null,
          startedAt,
          completedAt,
          updatedAt: completedAt,
          type: "command_execution",
          input: "vp lint",
          output: "Lint failed",
          exitCode: 1,
        },
      ],
    },
  };
}

function makeProviderWithLimits(options?: { readonly unsupported?: boolean }): ServerProvider {
  return {
    instanceId: PROVIDER_ID,
    driver: PROVIDER_DRIVER,
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-23T11:59:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: options?.unsupported
      ? {
          checkedAt: "2026-11-23T11:59:00.000Z",
          windows: [],
          unavailable: { reason: "unsupported", message: "API key account" },
        }
      : {
          checkedAt: "2026-11-23T11:59:00.000Z",
          windows: [
            {
              id: "5h",
              kind: "session",
              label: "5h",
              usedPercent: 40,
              windowDurationMins: 300,
              resetsAt: new Date(BASE_NOW_MS + 2 * 3600_000 + 15 * 60_000).toISOString(),
            },
          ],
        },
  };
}

function makeTelemetrySnapshot(): ResourceTelemetrySnapshot {
  const nowUtc = utc("2026-11-23T12:00:00.000Z");
  return {
    readAt: nowUtc,
    sampleIntervalMs: 5000,
    processes: [
      {
        identity: { pid: 1001, startTimeMs: 1000 },
        ppid: 1,
        childPids: [],
        depth: 0,
        name: "claude",
        command: "claude --mcp",
        status: "running",
        category: "provider-root",
        cpuPercent: 18.4,
        cpuTimeMs: 12000,
        residentBytes: 256 * 1024 * 1024,
        peakResidentBytes: 300 * 1024 * 1024,
        virtualBytes: 512 * 1024 * 1024,
        ioReadBytes: 0,
        ioWriteBytes: 0,
        ioReadBytesPerSecond: 0,
        ioWriteBytesPerSecond: 0,
        ioSemantics: "unavailable",
        runTimeMs: 60000,
        firstSeenAt: nowUtc,
        lastSeenAt: nowUtc,
      },
      {
        identity: { pid: 1002, startTimeMs: 1000 },
        ppid: 1,
        childPids: [],
        depth: 0,
        name: "node",
        command: "t3-server",
        status: "running",
        category: "server",
        cpuPercent: 4.1,
        cpuTimeMs: 4000,
        residentBytes: 128 * 1024 * 1024,
        peakResidentBytes: 140 * 1024 * 1024,
        virtualBytes: 256 * 1024 * 1024,
        ioReadBytes: 0,
        ioWriteBytes: 0,
        ioReadBytesPerSecond: 0,
        ioWriteBytesPerSecond: 0,
        ioSemantics: "unavailable",
        runTimeMs: 60000,
        firstSeenAt: nowUtc,
        lastSeenAt: nowUtc,
      },
    ],
    groups: {
      backend: {
        processCount: 2,
        currentCpuPercent: 22.5,
        cpuTimeMs: 16000,
        currentRssBytes: 384 * 1024 * 1024,
        peakRssBytes: 440 * 1024 * 1024,
        ioReadBytes: 0,
        ioWriteBytes: 0,
        ioReadBytesPerSecond: 0,
        ioWriteBytesPerSecond: 0,
        processStarts: 2,
        processExits: 0,
      },
      electron: {
        processCount: 0,
        currentCpuPercent: 0,
        cpuTimeMs: 0,
        currentRssBytes: 0,
        peakRssBytes: 0,
        ioReadBytes: 0,
        ioWriteBytes: 0,
        ioReadBytesPerSecond: 0,
        ioWriteBytesPerSecond: 0,
        processStarts: 0,
        processExits: 0,
      },
      monitor: {
        processCount: 0,
        currentCpuPercent: 0,
        cpuTimeMs: 0,
        currentRssBytes: 0,
        peakRssBytes: 0,
        ioReadBytes: 0,
        ioWriteBytes: 0,
        ioReadBytesPerSecond: 0,
        ioWriteBytesPerSecond: 0,
        processStarts: 0,
        processExits: 0,
      },
      allT3: {
        processCount: 2,
        currentCpuPercent: 22.5,
        cpuTimeMs: 16000,
        currentRssBytes: 384 * 1024 * 1024,
        peakRssBytes: 440 * 1024 * 1024,
        ioReadBytes: 0,
        ioWriteBytes: 0,
        ioReadBytesPerSecond: 0,
        ioWriteBytesPerSecond: 0,
        processStarts: 2,
        processExits: 0,
      },
    },
    power: {
      source: "node-macos-native",
      idle: "false",
      idleSeconds: 0,
      locked: "false",
      suspended: false,
      onBattery: "false",
      lowPowerMode: "false",
      thermalState: "nominal",
      stale: false,
      updatedAt: nowUtc,
    },
    speedLimitPercent: Option.none(),
    attribution: { readAt: nowUtc, entries: [] },
    health: {
      native: { status: "healthy", lastSampleAt: Option.some(nowUtc), lastError: Option.none() },
      desktop: { status: "stopped", lastSampleAt: Option.none(), lastError: Option.none() },
      sidecarVersion: Option.some("1.0.0"),
      sidecarPid: Option.some(2000),
      restartCount: 0,
      collectionDurationMicros: 500,
      scannedProcessCount: 10,
      retainedProcessCount: 2,
      inaccessibleProcessCount: 0,
    },
  };
}

function makeContextWindow(): ContextWindowSnapshot {
  return {
    usedTokens: 210_000,
    totalProcessedTokens: 540_000,
    maxTokens: 250_000,
    remainingTokens: 40_000,
    usedPercentage: 84,
    remainingPercentage: 16,
    inputTokens: 100_000,
    cachedInputTokens: 80_000,
    outputTokens: 600,
    reasoningOutputTokens: 120,
    lastUsedTokens: 210_000,
    lastInputTokens: 100_000,
    lastCachedInputTokens: 80_000,
    lastOutputTokens: 600,
    lastReasoningOutputTokens: 120,
    toolUses: 2,
    durationMs: 10_000,
    compactsAutomatically: true,
    autoCompactThreshold: 225_000,
    cost: null,
    updatedAt: "2026-11-23T11:58:10.000Z",
  };
}

function makeDiscoveredPort(): DiscoveredLocalServer {
  return {
    host: "127.0.0.1",
    port: 5173,
    url: "http://127.0.0.1:5173",
    processName: "vite",
    pid: 4040,
    terminal: { threadId: THREAD_ID, terminalId: "term-1" },
  };
}

function resetTestState() {
  useHudOptionsStore.getState().resetHudOptions();
  window.localStorage.removeItem(HUD_OPTIONS_STORAGE_KEY);
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  vi.mocked(useNowMinute).mockReturnValue(BASE_NOW_MINUTE);
  vi.mocked(useThreadError).mockReturnValue(null);
  vi.mocked(useQuietThreadShell).mockReturnValue(null);
  vi.mocked(useThreadDiscoveredPorts).mockReturnValue([]);
  vi.mocked(openSideThread).mockReset();
  vi.mocked(useResourceTelemetry).mockReturnValue({
    data: makeTelemetrySnapshot(),
    error: null,
    isPending: false,
    refresh: vi.fn(),
    retry: vi.fn(async () => makeTelemetrySnapshot()),
  });
}

describe("T3 Lab right-side Thread HUD", () => {
  it("keeps Quota, Activity, and System, persists HUD options, and opens subagents", async () => {
    const beforePanel = useRightPanelStore.getState();
    using stack = new DisposableStack();
    stack.defer(() => {
      useHudOptionsStore.getState().resetHudOptions();
      window.localStorage.removeItem(HUD_OPTIONS_STORAGE_KEY);
      useRightPanelStore.setState(beforePanel);
    });
    resetTestState();
    useRightPanelStore.setState({ byThreadKey: {} });
    vi.mocked(useResourceTelemetry).mockClear();
    const structure = makeRichStructure();
    const localAgent = structure.projection.subagents[0]!;
    const nativeAgent = {
      ...localAgent,
      id: NodeId.make("native-audit"),
      origin: "provider_native" as const,
      childThreadId: null,
      title: "Subagent: Native Audit (scout)",
    };
    vi.mocked(useQuietThreadProjection).mockReturnValue({
      ...structure,
      projection: { ...structure.projection, subagents: [localAgent, nativeAgent] },
    });
    vi.mocked(useThreadDiscoveredPorts).mockReturnValue([makeDiscoveredPort()]);

    const usage: ThreadDetailsUsageInput = {
      providerInstanceId: PROVIDER_ID,
      model: "claude-sonnet-4-6",
      providers: [makeProviderWithLimits()],
      sources: EMPTY_SOURCES,
      contextWindow: makeContextWindow(),
    };

    await using screen = await render(
      <div className="w-[280px]">
        <ThreadHudHeader environmentId={ENV_ID} threadId={THREAD_ID} usage={usage} />
        <ThreadHudSections environmentId={ENV_ID} threadId={THREAD_ID} usage={usage} />
      </div>,
    );

    // B1 Header: model switch reflected
    await expect
      .element(screen.getByTestId("hud-header-identity"))
      .toHaveTextContent("Claude · claude-opus-4-6");

    await expect.element(screen.getByTestId("hud-context-card")).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("hud-session-card")).not.toBeInTheDocument();

    // B5 Quota: directly visible countdown without hovering
    await expect.element(screen.getByTestId("hud-quota-card")).toBeVisible();
    await expect.element(screen.getByTestId("hud-quota-countdown")).toHaveTextContent("2h 15m");

    // B6 Activity: subagent model + accessible status + click navigation + partial-failure tool chip
    await expect.element(screen.getByTestId("hud-activity-card")).toBeVisible();
    const subagentRow = screen.getByRole("button", { name: /Metrics Auditor/ });
    await expect.element(subagentRow.getByText("Metrics Auditor")).toBeVisible();
    await expect
      .element(subagentRow.getByTestId("hud-subagent-model"))
      .toHaveTextContent("claude-opus-4-6");
    await expect.element(subagentRow.getByText("Running,")).toBeInTheDocument();
    await userEvent.click(subagentRow);
    const nativeRow = screen.getByRole("button", { name: /Native Audit \(scout\)/ });
    nativeRow.element().focus();
    await userEvent.keyboard("{Enter}");
    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        scopeThreadRef(ENV_ID, THREAD_ID),
      ),
    ).toMatchObject({
      id: `subagent:${nativeAgent.id}`,
      kind: "subagent",
      subagentId: nativeAgent.id,
      title: "Native Audit (scout)",
    });
    expect(openSideThread).toHaveBeenCalledTimes(1);
    await expect
      .element(screen.getByTestId("hud-tool-chip"))
      .toHaveAttribute("data-tool-status", "partial_failure");
    await expect.element(screen.getByTestId("hud-tool-failure-badge")).toHaveTextContent("!1");

    // B6b Activity Trace mode: switches to multi-agent swimlane view and opens native subagent on click
    await userEvent.click(screen.getByTestId("hud-activity-view-trace"));
    await expect.element(screen.getByTestId("swimlane-trace-view")).toBeVisible();
    await expect.element(screen.getByTestId("swimlane-lane-main")).toBeVisible();
    await expect
      .element(screen.getByTestId(`swimlane-lane-subagent:${nativeAgent.id}`))
      .toBeVisible();
    useRightPanelStore.setState({ byThreadKey: {} });
    await userEvent.click(screen.getByTestId(`swimlane-block-subagent-span-${nativeAgent.id}`));
    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        scopeThreadRef(ENV_ID, THREAD_ID),
      ),
    ).toMatchObject({
      id: `subagent:${nativeAgent.id}`,
      kind: "subagent",
    });
    await userEvent.click(screen.getByTestId("hud-activity-view-list"));
    await expect.element(screen.getByTestId("hud-tools-list")).toBeVisible();

    // B7 System: default collapsed with real T3 telemetry, expands to show categories, ports, Σ tokens
    expect(useResourceTelemetry).toHaveBeenCalledWith(ENV_ID);
    const systemToggle = screen.getByTestId("hud-system-toggle");
    await expect.element(systemToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("hud-system-summary").element().textContent).toContain("23%");
    await expect.element(screen.getByTestId("hud-system-details")).not.toBeInTheDocument();

    await userEvent.click(systemToggle);
    await expect.element(systemToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByTestId("hud-system-category-provider")).toBeVisible();
    await expect.element(screen.getByTestId("hud-system-ports").getByText(":5173")).toBeVisible();
    // Sum of turn input (100k) + output (600) = 100.6k (~101k) preferred over snapshot occupancy
    await expect
      .element(screen.getByTestId("hud-system-total-tokens").getByText("Σ 101k"))
      .toBeVisible();

    // Closing the right panel unmounts System telemetry subscription
    vi.mocked(useResourceTelemetry).mockClear();
    await act(() => {
      useRightPanelStore
        .getState()
        .setThreadPanelOpen({ environmentId: ENV_ID, threadId: THREAD_ID }, "inline", false);
    });
    await expect.element(screen.getByTestId("hud-system-card")).not.toBeInTheDocument();
    expect(useResourceTelemetry).not.toHaveBeenCalled();

    // Reopen panel & toggle HUD display options in 🎛 menu + persist + reset
    await act(() => {
      useRightPanelStore
        .getState()
        .setThreadPanelOpen({ environmentId: ENV_ID, threadId: THREAD_ID }, "inline", true);
    });
    await userEvent.click(screen.getByTestId("hud-options-trigger"));
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: "Context lens" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: "Session KPIs" }))
      .not.toBeInTheDocument();
    const quotaOption = page.getByRole("menuitemcheckbox", { name: "Quota limits" });
    await userEvent.click(quotaOption);
    await expect.element(quotaOption).toHaveAttribute("aria-checked", "false");
    await expect.element(screen.getByTestId("hud-quota-card")).not.toBeInTheDocument();
    const persisted = JSON.parse(window.localStorage.getItem(HUD_OPTIONS_STORAGE_KEY) ?? "{}");
    expect(persisted.showQuota).toBe(false);

    await userEvent.click(page.getByTestId("hud-options-reset"));
    await expect.element(screen.getByTestId("hud-quota-card")).toBeVisible();
    await expect
      .element(screen.getByTestId("hud-system-toggle"))
      .toHaveAttribute("aria-expanded", "false");
  });

  it("leaves no HUD sections when quota is unsupported and there is no activity or System card", async () => {
    using stack = new DisposableStack();
    stack.defer(() => {
      useHudOptionsStore.getState().resetHudOptions();
      window.localStorage.removeItem(HUD_OPTIONS_STORAGE_KEY);
      useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
    });
    resetTestState();
    useHudOptionsStore.getState().setCardVisible("showSystem", false);
    vi.mocked(useQuietThreadProjection).mockReturnValue(null);

    const usage: ThreadDetailsUsageInput = {
      providerInstanceId: PROVIDER_ID,
      model: "claude-sonnet-4-6",
      providers: [makeProviderWithLimits({ unsupported: true })],
      sources: EMPTY_SOURCES,
      contextWindow: makeContextWindow(),
    };

    await using screen = await render(
      <div className="w-[280px]">
        <ThreadHudSections environmentId={ENV_ID} threadId={THREAD_ID} usage={usage} />
      </div>,
    );

    await expect.element(screen.getByTestId("hud-sections")).not.toBeInTheDocument();
  });

  it("keeps the narrow popover open during HUD menu interaction and deduplicates only Usage", async () => {
    const initialSettings = getClientSettings();
    using stack = new DisposableStack();
    const anchor = document.createElement("div");
    document.body.append(anchor);
    stack.defer(() => {
      anchor.remove();
      useHudOptionsStore.getState().resetHudOptions();
      window.localStorage.removeItem(HUD_OPTIONS_STORAGE_KEY);
      useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
      updateClientSettings({
        threadDetailsItems: initialSettings.threadDetailsItems,
        threadDetailsUsageEnabled: initialSettings.threadDetailsUsageEnabled,
      });
    });

    resetTestState();
    vi.mocked(useProject).mockReturnValue({
      id: PROJECT_ID,
      environmentId: ENV_ID,
      title: "hud-project",
      workspaceRoot: "/work/hud",
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      scripts: [],
    });
    vi.mocked(useProjects).mockReturnValue([]);
    vi.mocked(useServerConfigs).mockReturnValue(new Map());
    vi.mocked(useQuietThreadProjection).mockReturnValue(makeRichStructure());
    updateClientSettings({
      threadDetailsItems: { usage: true, context: true },
      threadDetailsUsageEnabled: true,
    });

    // Narrow canvas -> detailsCardPlacement is null (popover mode), while inline preference still defaults true!
    const container = { width: 900, height: 600 };
    const threadRef = { environmentId: ENV_ID, threadId: THREAD_ID };
    const handle = PopoverCreateHandle();
    const noop = () => {};
    const scriptResult = async () => ({ ok: true }) as never;
    const usage: ThreadDetailsUsageInput = {
      providerInstanceId: PROVIDER_ID,
      model: "claude-sonnet-4-6",
      providers: [makeProviderWithLimits()],
      sources: EMPTY_SOURCES,
      contextWindow: makeContextWindow(),
    };

    vi.mocked(useResourceTelemetry).mockClear();
    await using _screen = await render(
      <ChatCanvasContext
        value={{
          container,
          lane: { padding: 48, minChatWidth: 640 },
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          measureDetailsCard: noop,
          detailsCardTopInset: 0,
          preferredDetailsCard: null,
          detailsCardPlacement: null,
        }}
      >
        <ThreadDetailsPanel
          anchor={{ current: anchor }}
          handle={handle}
          environmentId={ENV_ID}
          threadId={THREAD_ID}
          projectId={PROJECT_ID}
          composerDraftTarget={threadRef}
          worktreePath={null}
          isServerThread
          activeProjectName="hud-project"
          activeProjectScripts={undefined}
          preferredScriptId={null}
          keybindings={[]}
          availableEditors={[]}
          showOpenInPicker={false}
          openInShortcutEnabled={false}
          gitCwd="/work/hud"
          workspaceMutationId={null}
          isGitRepo={false}
          offersWorkspaceModes={false}
          envLocked
          availableEnvironments={[]}
          onEnvModeChange={noop}
          envMode="local"
          startFromOrigin={false}
          onStartFromOriginChange={noop}
          onComposerFocusRequest={noop}
          onRunProjectScript={noop}
          onAddProjectScript={scriptResult}
          onUpdateProjectScript={scriptResult}
          onDeleteProjectScript={scriptResult}
          usage={usage}
          taskList={null}
        />
      </ChatCanvasContext>,
    );

    // Popover starts closed -> even though inline pref defaults true, System telemetry MUST NOT subscribe
    expect(useResourceTelemetry).not.toHaveBeenCalled();

    // Native Context remains visible while the HUD handles Quota.
    await act(() => {
      useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", true);
    });
    await expect.element(page.getByRole("region", { name: "Context window" })).toBeVisible();
    await expect.element(page.getByTestId("hud-quota-card")).toBeVisible();
    expect(useResourceTelemetry).toHaveBeenCalledWith(ENV_ID);
    const usageRegion = page.getByRole("region", { name: "Usage limits" });
    expect(usageRegion.elements()).toEqual([page.getByTestId("hud-quota-card").element()]);

    // Interacting with the HUD Menu inside the Popover must not close the outer card.
    await userEvent.click(page.getByTestId("hud-options-trigger"));
    await userEvent.click(page.getByRole("menuitemcheckbox", { name: "Quota limits" }));
    await expect.element(page.getByTestId("hud-header")).toBeVisible();
    await expect.element(page.getByTestId("hud-quota-card")).not.toBeInTheDocument();
    await expect.element(usageRegion).toBeVisible();
    await expect.element(page.getByRole("region", { name: "Context window" })).toBeVisible();

    await act(() => {
      updateClientSettings({ threadDetailsItems: { usage: true, context: false } });
    });
    await expect
      .element(page.getByRole("region", { name: "Context window" }))
      .not.toBeInTheDocument();

    // Close narrow popover -> System card unmounts and telemetry hook is no longer called
    vi.mocked(useResourceTelemetry).mockClear();
    await act(() => {
      useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", false);
    });
    await expect.element(page.getByTestId("hud-system-card")).not.toBeInTheDocument();
    expect(useResourceTelemetry).not.toHaveBeenCalled();
  });

  it("shows the built-in read tool's display name in Activity", async () => {
    resetTestState();
    const structure = makeRichStructure();
    const item = structure.projection.turnItems.find((item) => item.type === "command_execution")!;
    vi.mocked(useQuietThreadProjection).mockReturnValue({
      ...structure,
      projection: {
        ...structure.projection,
        turnItems: [
          {
            ...item,
            type: "dynamic_tool",
            toolName: "read",
            input: { path: "README.md" },
            updatedAt: utc("2026-11-23T11:58:10.000Z"),
          },
        ],
      },
    });

    await using screen = await render(
      <ThreadHudSections environmentId={ENV_ID} threadId={THREAD_ID} usage={undefined} />,
    );

    await expect.element(screen.getByTestId("hud-tool-chip").getByText("Read")).toBeVisible();
  });

  it("maps omp HUD Quota exclusively to the active model sub-backend and hides when unmatched", async () => {
    using stack = new DisposableStack();
    stack.defer(() => {
      useHudOptionsStore.getState().resetHudOptions();
      window.localStorage.removeItem(HUD_OPTIONS_STORAGE_KEY);
      useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
    });
    resetTestState();

    const ompId = ProviderInstanceId.make("omp");
    const ompProvider: ServerProvider = {
      ...makeProviderWithLimits(),
      instanceId: ompId,
      driver: ProviderDriverKind.make("omp"),
      displayName: "omp",
      usageLimits: undefined,
    };
    const ompSource: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("omp-instance:omp"),
      kind: "omp",
      label: "omp",
      checkedAt: "2026-11-23T11:59:00.000Z",
      accounts: [
        {
          id: "codex:1",
          driver: ProviderDriverKind.make("codex"),
          email: "dev@example.com",
          usageLimits: {
            checkedAt: "2026-11-23T11:59:00.000Z",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "Codex 5h",
                usedPercent: 30,
                windowDurationMins: 300,
                resetsAt: new Date(BASE_NOW_MS + 90 * 60_000).toISOString(),
              },
            ],
          },
        },
        {
          id: "claudeAgent:1",
          driver: ProviderDriverKind.make("claudeAgent"),
          email: "dev@example.com",
          usageLimits: {
            checkedAt: "2026-11-23T11:59:00.000Z",
            windows: [
              {
                id: "five_hour",
                kind: "session",
                label: "Claude 5h",
                usedPercent: 85,
                windowDurationMins: 300,
                resetsAt: new Date(BASE_NOW_MS + 45 * 60_000).toISOString(),
              },
            ],
          },
        },
      ],
    };

    const base = makeThreadProjectionFixture();
    vi.mocked(useQuietThreadProjection).mockReturnValue({
      environmentId: ENV_ID,
      projection: {
        ...base,
        thread: {
          ...base.thread,
          id: THREAD_ID,
          projectId: PROJECT_ID,
          providerInstanceId: ompId,
          activeProviderThreadId: PROVIDER_THREAD_ID,
          modelSelection: { instanceId: ompId, model: "openai-codex/gpt-6.2-sol" },
        },
      },
    });

    await using matchedScreen = await render(
      <div className="w-[280px]">
        <ThreadHudSections
          environmentId={ENV_ID}
          threadId={THREAD_ID}
          usage={{
            providerInstanceId: ompId,
            model: "openai-codex/gpt-6.2-sol",
            providers: [ompProvider],
            sources: [ompSource],
            contextWindow: null,
          }}
        />
      </div>,
    );

    const quotaCard = matchedScreen.getByTestId("hud-quota-card");
    await expect.element(quotaCard).toBeVisible();
    await expect.element(quotaCard.getByText("Codex 5h")).toBeVisible();
    await expect.element(quotaCard.getByText("70%")).toBeVisible();
    await expect.element(quotaCard.getByText("Claude 5h")).not.toBeInTheDocument();

    await using unmatchedScreen = await render(
      <div className="w-[280px]">
        <ThreadHudSections
          environmentId={ENV_ID}
          threadId={THREAD_ID}
          usage={{
            providerInstanceId: ompId,
            model: "devin/swe-2-1",
            providers: [ompProvider],
            sources: [ompSource],
            contextWindow: null,
          }}
        />
      </div>,
    );
    await expect.element(unmatchedScreen.getByTestId("hud-quota-card")).not.toBeInTheDocument();
  });
});
