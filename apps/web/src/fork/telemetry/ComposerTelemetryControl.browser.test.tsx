import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import type { AntigravitySessionTelemetryResult } from "@t3tools/contracts/antigravityTelemetry";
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
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { useNowMinute } from "../../hooks/useNowMinute";
import { openSideThread } from "../../lib/sideChatPane";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { useQuietThreadProjection, useServerConfigs } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { HUD_OPTIONS_STORAGE_KEY, useHudOptionsStore } from "../hud/hudOptionsStore";
import { ComposerTelemetryControl } from "./ComposerTelemetryControl";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../hooks/useNowMinute", { spy: true });
vi.mock("../../lib/sideChatPane", { spy: true });
vi.mock("../../state/server", { spy: true });
vi.mock("../../state/threads", { spy: true });

const ENV_ID = EnvironmentId.make("env-local");
const THREAD_ID = ThreadId.make("thread-telemetry-1");
const CHILD_THREAD_ID = ThreadId.make("thread-child-1");
const PROJECT_ID = ProjectId.make("proj-telemetry-1");
const PROVIDER_DRIVER = ProviderDriverKind.make("omp");
const PROVIDER_ID = ProviderInstanceId.make("omp");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pt-telemetry-1");
const THREAD_REF = scopeThreadRef(ENV_ID, THREAD_ID);
const BASE_NOW_MINUTE = "2026-11-26T12:00";

const EMPTY_SETTINGS_ATOM = Atom.make(null).pipe(Atom.keepAlive);
const EMPTY_CHILD_ATOM = Atom.make<EnvironmentThreadStructure | null>(null).pipe(Atom.keepAlive);
const EMPTY_PROVIDERS_MAP: ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>> = new Map();
const EMPTY_CONFIGS_MAP = new Map();

function utc(iso: string) {
  return DateTime.makeUnsafe(iso);
}

function makeRichStructure(): EnvironmentThreadStructure {
  const base = makeThreadProjectionFixture();
  const run1Start = utc("2026-11-26T11:57:00.000Z");
  const run1End = utc("2026-11-26T11:57:20.000Z");
  const run2Start = utc("2026-11-26T11:58:00.000Z");
  const run2End = utc("2026-11-26T11:58:10.000Z");

  return {
    environmentId: ENV_ID,
    projection: {
      ...base,
      thread: {
        ...base.thread,
        id: THREAD_ID,
        projectId: PROJECT_ID,
        title: "Telemetry test thread",
        providerInstanceId: PROVIDER_ID,
        activeProviderThreadId: PROVIDER_THREAD_ID,
        modelSelection: {
          instanceId: PROVIDER_ID,
          model: "anthropic/claude-sonnet-4-6",
        },
      },
      runs: [
        {
          id: RunId.make("run-1"),
          threadId: THREAD_ID,
          ordinal: 1,
          providerInstanceId: PROVIDER_ID,
          modelSelection: { instanceId: PROVIDER_ID, model: "anthropic/claude-sonnet-4-6" },
          providerThreadId: PROVIDER_THREAD_ID,
          userMessageId: MessageId.make("msg-1"),
          rootNodeId: NodeId.make("node-root-1"),
          activeAttemptId: null,
          status: "completed",
          requestedAt: run1Start,
          startedAt: run1Start,
          workStartedAt: run1Start,
          completedAt: run1End,
          checkpointId: null,
          contextHandoffId: null,
        },
        {
          id: RunId.make("run-2"),
          threadId: THREAD_ID,
          ordinal: 2,
          providerInstanceId: PROVIDER_ID,
          modelSelection: { instanceId: PROVIDER_ID, model: "anthropic/claude-sonnet-4-6" },
          providerThreadId: PROVIDER_THREAD_ID,
          userMessageId: MessageId.make("msg-2"),
          rootNodeId: NodeId.make("node-root-2"),
          activeAttemptId: null,
          status: "completed",
          requestedAt: run2Start,
          startedAt: run2Start,
          workStartedAt: run2Start,
          completedAt: run2End,
          checkpointId: null,
          contextHandoffId: null,
        },
      ],
      providerTurns: [
        {
          id: ProviderTurnId.make("turn-1"),
          providerThreadId: PROVIDER_THREAD_ID,
          nodeId: NodeId.make("node-root-1"),
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal: 1,
          status: "completed",
          startedAt: run1Start,
          completedAt: run1End,
          model: "anthropic/claude-sonnet-4-6",
          tokenUsage: {
            usedTokens: 120_000,
            maxTokens: 512_000,
            inputTokens: 118_000,
            cachedInputTokens: 90_000,
            outputTokens: 2_000,
            reasoningOutputTokens: 400,
            updatedAt: "2026-11-26T11:57:20.000Z",
          },
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 118_000,
            cachedInputTokens: 90_000,
            cacheCreationTokens: 8_000,
            outputTokens: 2_000,
            reasoningTokens: 400,
            requestCount: 3,
            costUsd: 0.42,
            hasSubagents: true,
            models: ["anthropic/claude-sonnet-4-6"],
          },
        },
        {
          id: ProviderTurnId.make("turn-2"),
          providerThreadId: PROVIDER_THREAD_ID,
          nodeId: NodeId.make("node-root-2"),
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal: 2,
          status: "completed",
          startedAt: run2Start,
          completedAt: run2End,
          model: "anthropic/claude-sonnet-4-6",
          tokenUsage: {
            usedTokens: 180_900,
            maxTokens: 512_000,
            inputTokens: 180_900,
            cachedInputTokens: 178_800,
            outputTokens: 1_500,
            reasoningOutputTokens: 300,
            updatedAt: "2026-11-26T11:58:10.000Z",
          },
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 180_900,
            cachedInputTokens: 178_800,
            cacheCreationTokens: 0,
            outputTokens: 1_500,
            reasoningTokens: 300,
            requestCount: 2,
            costUsd: 0.25,
            hasSubagents: true,
            models: ["anthropic/claude-sonnet-4-6"],
          },
        },
      ],
      turnItems: [
        {
          id: TurnItemId.make("item-user-1"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          nodeId: null,
          providerThreadId: PROVIDER_THREAD_ID,
          providerTurnId: ProviderTurnId.make("turn-1"),
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: null,
          startedAt: run1Start,
          completedAt: run1Start,
          updatedAt: run1Start,
          type: "user_message",
          messageId: MessageId.make("msg-1"),
          text: "Analyze architecture across modules.",
          attachments: [],
          inputIntent: "turn_start",
          createdBy: "user",
          creationSource: "web",
        },
        {
          id: TurnItemId.make("item-tool-1"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          nodeId: null,
          providerThreadId: PROVIDER_THREAD_ID,
          providerTurnId: ProviderTurnId.make("turn-1"),
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "completed",
          title: "Shell",
          startedAt: utc("2026-11-26T11:57:02.000Z"),
          completedAt: utc("2026-11-26T11:57:08.000Z"),
          updatedAt: utc("2026-11-26T11:57:08.000Z"),
          type: "command_execution",
          input: "git status",
          output: "clean workspace output".repeat(40),
          exitCode: 0,
        },
        {
          id: TurnItemId.make("item-mcp-1"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          nodeId: null,
          providerThreadId: PROVIDER_THREAD_ID,
          providerTurnId: ProviderTurnId.make("turn-1"),
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 3,
          status: "completed",
          title: "MCP search",
          startedAt: utc("2026-11-26T11:57:04.000Z"),
          completedAt: utc("2026-11-26T11:57:10.000Z"),
          updatedAt: utc("2026-11-26T11:57:10.000Z"),
          type: "dynamic_tool",
          toolName: "find",
          toolSource: { key: "mcp:openviking", name: "OpenViking", kind: "integration" },
          input: { query: "architecture" },
          output: { summary: "found notes".repeat(30) },
        },
        {
          id: TurnItemId.make("item-subagent-1"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          nodeId: NodeId.make("sub-native-1"),
          providerThreadId: PROVIDER_THREAD_ID,
          providerTurnId: ProviderTurnId.make("turn-1"),
          nativeItemRef: { driver: PROVIDER_DRIVER, nativeId: "scout-1", strength: "strong" },
          parentItemId: null,
          ordinal: 4,
          status: "completed",
          title: "ServerView (scout)",
          startedAt: run1Start,
          completedAt: run1End,
          updatedAt: run1End,
          type: "subagent",
          subagentId: NodeId.make("sub-native-1"),
          origin: "provider_native",
          driver: PROVIDER_DRIVER,
          providerInstanceId: PROVIDER_ID,
          childThreadId: null,
          prompt: "Inspect server runtime architecture across modules",
          result: "Detailed server runtime findings".repeat(30),
        },
        {
          id: TurnItemId.make("item-assistant-2"),
          threadId: THREAD_ID,
          runId: RunId.make("run-2"),
          nodeId: null,
          providerThreadId: PROVIDER_THREAD_ID,
          providerTurnId: ProviderTurnId.make("turn-2"),
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 5,
          status: "completed",
          title: null,
          startedAt: utc("2026-11-26T11:58:02.000Z"),
          completedAt: run2End,
          type: "assistant_message",
          messageId: MessageId.make("msg-a2"),
          streaming: false,
        },
      ],
      messages: [
        {
          id: MessageId.make("msg-a2"),
          threadId: THREAD_ID,
          runId: RunId.make("run-2"),
          nodeId: null,
          role: "assistant",
          text: "Architecture report complete.".repeat(60),
          attachments: [],
          streaming: false,
          createdBy: "agent",
          creationSource: "provider",
          createdAt: utc("2026-11-26T11:58:02.000Z"),
          updatedAt: run2End,
        },
      ],
      subagents: [
        {
          id: NodeId.make("sub-native-1"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          parentNodeId: NodeId.make("node-root-1"),
          origin: "provider_native",
          createdBy: "agent",
          driver: PROVIDER_DRIVER,
          providerInstanceId: PROVIDER_ID,
          providerThreadId: PROVIDER_THREAD_ID,
          childThreadId: null,
          nativeTaskRef: { driver: PROVIDER_DRIVER, nativeId: "scout-1", strength: "strong" },
          prompt: "Inspect server runtime",
          title: "ServerView (scout)",
          model: "anthropic/claude-sonnet-4-6",
          status: "completed",
          result: "Detailed server runtime findings".repeat(30),
          usage: {
            totalTokens: 61_400,
            inputTokens: 58_000,
            cachedInputTokens: 52_000,
            outputTokens: 3_400,
            contextTokens: 204_400,
            contextWindow: 512_000,
            requests: 6,
            toolUses: 9,
            durationMs: 25_000,
            costUsd: 0.18,
          },
          startedAt: run1Start,
          completedAt: run1End,
          updatedAt: run1End,
        },
        {
          id: NodeId.make("sub-child-1"),
          threadId: THREAD_ID,
          runId: RunId.make("run-2"),
          parentNodeId: NodeId.make("node-root-2"),
          origin: "app_owned",
          createdBy: "agent",
          driver: PROVIDER_DRIVER,
          providerInstanceId: PROVIDER_ID,
          providerThreadId: PROVIDER_THREAD_ID,
          childThreadId: CHILD_THREAD_ID,
          nativeTaskRef: null,
          prompt: "Verify UI",
          title: "UI Verifier",
          model: "gpt-5.4",
          status: "completed",
          result: "Verified UI",
          usage: {
            totalTokens: 12_000,
            requests: 2,
            toolUses: 4,
            durationMs: 8_000,
            costUsd: 0.05,
          },
          startedAt: run2Start,
          completedAt: run2End,
          updatedAt: run2End,
        },
      ],
    },
  };
}

function makeContextWindow(): ContextWindowSnapshot {
  return {
    usedTokens: 180_900,
    totalProcessedTokens: null,
    maxTokens: 512_000,
    remainingTokens: 331_100,
    usedPercentage: (180_900 / 512_000) * 100,
    remainingPercentage: (331_100 / 512_000) * 100,
    inputTokens: 180_900,
    cachedInputTokens: 178_800,
    outputTokens: 1_500,
    reasoningOutputTokens: 300,
    lastUsedTokens: null,
    lastInputTokens: 180_900,
    lastCachedInputTokens: 178_800,
    lastOutputTokens: 1_500,
    lastReasoningOutputTokens: 300,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: true,
    autoCompactThreshold: 400_000,
    cost: null,
    updatedAt: "2026-11-26T11:58:10.000Z",
  };
}

function setupTelemetryTestEnv(): Disposable {
  window.localStorage.removeItem(HUD_OPTIONS_STORAGE_KEY);
  useHudOptionsStore.getState().resetHudOptions();
  useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  vi.mocked(useNowMinute).mockReturnValue(BASE_NOW_MINUTE);
  vi.mocked(useEnvironmentProviders).mockReturnValue(EMPTY_PROVIDERS_MAP);
  vi.mocked(useServerConfigs).mockReturnValue(EMPTY_CONFIGS_MAP);
  vi.mocked(serverEnvironment.settingsValueAtom).mockReturnValue(EMPTY_SETTINGS_ATOM as never);
  vi.mocked(environmentThreadDetails.quietThreadAtom).mockReturnValue(EMPTY_CHILD_ATOM as never);
  vi.mocked(openSideThread).mockReset();
  return {
    [Symbol.dispose]: () => {
      window.localStorage.removeItem(HUD_OPTIONS_STORAGE_KEY);
      useHudOptionsStore.getState().resetHudOptions();
      useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
    },
  };
}

describe("ComposerTelemetryControl", () => {
  it("renders the ring trigger, switches between Context window and Session stats, opens subagents, and omits middle dots", async () => {
    using _env = setupTelemetryTestEnv();
    vi.mocked(useQuietThreadProjection).mockReturnValue(makeRichStructure());
    const onCompact = vi.fn();

    await using screen = await render(
      <AppAtomRegistryProvider>
        <ComposerTelemetryControl
          threadRef={THREAD_REF}
          requestedModel="anthropic/claude-sonnet-4-6"
          contextWindow={makeContextWindow()}
          compactContext={{ onCompact, disabled: false, disabledReason: null }}
        />
      </AppAtomRegistryProvider>,
    );

    const trigger = screen.getByTestId("composer-telemetry-trigger");
    await expect.element(trigger).toBeVisible();
    await expect.element(trigger).toHaveTextContent("35.3%");

    await userEvent.click(trigger);

    const popover = page.getByTestId("composer-telemetry-popover");
    await expect.element(popover).toBeVisible();
    await expect.element(page.getByTestId("composer-context-used")).toHaveTextContent("Used 35.3%");
    await expect.element(page.getByTestId("composer-context-row-messages")).toBeVisible();
    await expect.element(page.getByTestId("composer-context-row-systemBase")).toBeVisible();
    await expect.element(page.getByTestId("composer-context-row-tools")).toBeVisible();
    await expect.element(page.getByTestId("composer-context-row-mcpTools")).toBeVisible();
    await expect.element(page.getByTestId("composer-context-row-subagents")).toBeVisible();
    await expect.element(page.getByTestId("composer-context-row-remaining")).toBeVisible();
    await expect
      .element(page.getByTestId("composer-context-step-cache"))
      .toMatchTextContent(/98\.8%/);
    await expect
      .element(page.getByTestId("composer-telemetry-subagents"))
      .toMatchTextContent(/ServerView \(scout\)/);
    expect(popover.element().textContent ?? "").not.toContain("·");

    // Switch to Session stats tab and verify cumulative stats, expandable details, timing, and subagent summary.
    await userEvent.click(page.getByTestId("composer-telemetry-tab-session"));
    await expect.element(page.getByTestId("composer-telemetry-session-panel")).toBeVisible();
    await expect
      .element(page.getByTestId("composer-session-stat-turns"))
      .toMatchTextContent(/2 \/ 5/);
    await expect
      .element(page.getByTestId("composer-session-stat-cost"))
      .toMatchTextContent(/\$0\.67/);
    await expect
      .element(page.getByTestId("composer-session-stat-tool-time"))
      .toMatchTextContent(/8s/);
    await expect
      .element(page.getByTestId("composer-session-stat-model-time"))
      .toMatchTextContent(/22s/);
    await expect
      .element(page.getByTestId("composer-telemetry-subagent-summary"))
      .toMatchTextContent(/\$0\.23/);
    await expect
      .element(page.getByTestId("composer-telemetry-combined-cost"))
      .toMatchTextContent(/\$0\.90/);

    await userEvent.click(page.getByTestId("composer-session-more-toggle"));
    await expect.element(page.getByTestId("composer-session-more")).toBeVisible();
    await expect
      .element(page.getByTestId("composer-session-stat-requests"))
      .toMatchTextContent(/5/);
    await expect.element(page.getByTestId("composer-session-stat-tools")).toMatchTextContent(/2/);
    expect(popover.element().textContent ?? "").not.toContain("·");

    // Switch back to Context tab and click native subagent -> opens right-panel native inspector and closes popover.
    await userEvent.click(page.getByTestId("composer-telemetry-tab-context"));
    await userEvent.click(page.getByRole("button", { name: /ServerView \(scout\)/ }));
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, THREAD_REF),
    ).toMatchObject({
      kind: "subagent",
      subagentId: NodeId.make("sub-native-1"),
      title: "ServerView (scout)",
    });

    // Reopen and click child-thread subagent -> calls openSideThread.
    await userEvent.click(trigger);
    await userEvent.click(page.getByRole("button", { name: /UI Verifier/ }));
    expect(openSideThread).toHaveBeenCalledTimes(1);
  });

  it("drops the previous provider's context after a provider switch but keeps session stats", async () => {
    using _env = setupTelemetryTestEnv();
    vi.mocked(useQuietThreadProjection).mockReturnValue(makeRichStructure());

    await using screen = await render(
      <AppAtomRegistryProvider>
        <ComposerTelemetryControl
          threadRef={THREAD_REF}
          requestedModel="gpt-5.4"
          contextWindow={makeContextWindow()}
          contextWindowStale
        />
      </AppAtomRegistryProvider>,
    );

    const trigger = screen.getByTestId("composer-telemetry-trigger");
    await expect.element(trigger).toMatchTextContent(/^\d+ turns$/);
    await userEvent.click(trigger);
    await expect.element(page.getByTestId("composer-telemetry-context-panel")).toBeVisible();
    await expect.element(page.getByTestId("composer-context-used")).not.toBeInTheDocument();
    await userEvent.click(page.getByTestId("composer-telemetry-tab-session"));
    await expect
      .element(page.getByTestId("composer-session-stat-cost"))
      .toMatchTextContent(/\$0\.67/);
  });

  it("hides immediately via popover toggle, persists preference, and restores when re-enabled", async () => {
    using _env = setupTelemetryTestEnv();
    vi.mocked(useQuietThreadProjection).mockReturnValue(makeRichStructure());

    await using screen = await render(
      <AppAtomRegistryProvider>
        <ComposerTelemetryControl
          threadRef={THREAD_REF}
          requestedModel="anthropic/claude-sonnet-4-6"
          contextWindow={makeContextWindow()}
        />
      </AppAtomRegistryProvider>,
    );

    await userEvent.click(screen.getByTestId("composer-telemetry-trigger"));
    await userEvent.click(page.getByTestId("composer-telemetry-hide"));

    expect(useHudOptionsStore.getState().showComposerRing).toBe(false);
    expect(
      JSON.parse(window.localStorage.getItem(HUD_OPTIONS_STORAGE_KEY) ?? "{}").showComposerRing,
    ).toBe(false);
    await expect.element(screen.getByTestId("composer-telemetry-trigger")).not.toBeInTheDocument();

    await act(() => {
      useHudOptionsStore.getState().setCardVisible("showComposerRing", true);
    });
    await expect.element(screen.getByTestId("composer-telemetry-trigger")).toBeVisible();
  });

  it("renders nothing on a fresh thread without context usage or turns", async () => {
    using _env = setupTelemetryTestEnv();
    vi.mocked(useQuietThreadProjection).mockReturnValue({
      environmentId: ENV_ID,
      projection: makeThreadProjectionFixture(),
    });

    await using screen = await render(
      <AppAtomRegistryProvider>
        <ComposerTelemetryControl
          threadRef={THREAD_REF}
          requestedModel="anthropic/claude-sonnet-4-6"
          contextWindow={null}
        />
      </AppAtomRegistryProvider>,
    );

    await expect.element(screen.getByTestId("composer-telemetry-trigger")).not.toBeInTheDocument();
  });

  it("renders rich Antigravity context breakdown, speed dial sparkline, and account quota controls together", async () => {
    using _env = setupTelemetryTestEnv();
    const agyInstanceId = ProviderInstanceId.make("antigravity");
    const agyProvider: ServerProvider = {
      instanceId: agyInstanceId,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
      enabled: true,
      installed: true,
      version: "1.5.24",
      status: "ready",
      auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
      checkedAt: "2026-11-26T12:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
      supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      usageLimits: {
        checkedAt: "2026-11-26T12:00:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini 5h",
            scopeLabel: "Gemini Models",
            usedPercent: 3,
            windowDurationMins: 300,
            resetsAt: "2026-11-26T15:42:00.000Z",
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini weekly",
            scopeLabel: "Gemini Models",
            usedPercent: 8,
            windowDurationMins: 10_080,
            resetsAt: "2026-12-01T07:00:00.000Z",
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude/GPT 5h",
            scopeLabel: "Claude and GPT models",
            usedPercent: 0,
            windowDurationMins: 300,
          },
        ],
      },
    };
    const agyTelemetry: AntigravitySessionTelemetryResult = {
      available: true,
      conversationId: "conv-agy-1",
      modelName: "Gemini 4 Neon (High)",
      updatedAt: "2026-11-26T12:00:00.000Z",
      context: {
        usedTokens: 217_900,
        maxTokens: 512_000,
        reportedMaxTokens: 512_000,
        usedPercent: 42.6,
        freePercent: 57.4,
        inputTokens: 2_200,
        cacheReadTokens: 215_800,
        outputTokens: 285,
        compactedPending: false,
        preCompactUsedTokens: null,
        preCompactPercent: null,
        compactions: 0,
        hasOrchestrator: false,
        models: [],
        categories: [
          {
            key: "group-0",
            label: "Chat Messages",
            tokens: 183_200,
            reportedTokens: 183_200,
            percent: 35.8,
            tone: "active",
            children: [],
          },
          {
            key: "skills",
            label: "Skills",
            tokens: 18_200,
            reportedTokens: 18_200,
            percent: 3.6,
            tone: "active",
            children: [],
          },
          {
            key: "group-1",
            label: "Rules",
            tokens: 331,
            reportedTokens: 331,
            percent: 0.1,
            tone: "active",
            children: [{ label: "AGENTS.md", tokens: 331, percent: 0.1 }],
          },
          {
            key: "free",
            label: "Free space",
            tokens: 294_100,
            reportedTokens: 294_100,
            percent: 57.4,
            tone: "free",
            children: [],
          },
        ],
      },
      stats: {
        turnCount: 1,
        stepCount: 147,
        totalTokens: 6_300_000,
        inputTokens: 120_000,
        cacheReadTokens: 6_000_000,
        outputTokens: 180_000,
        thinkingTokens: 45_000,
        cacheHitPercent: 96.1,
        tps: 171.8,
        peakTps: 211.7,
        latestTps: 188.2,
        avgTtftMs: 10_000,
        p50TtftMs: 9_400,
        p90TtftMs: 12_100,
        lastTtftMs: 9_400,
        modelTimeMs: 842_000,
        toolTimeMs: 799_000,
        requestCount: 14,
        errorCount: 0,
        retryCount: 0,
        toolCount: 42,
      },
      recentRequests: [
        {
          id: "req-1",
          index: 1,
          timestampMs: 1_764_158_000_000,
          model: "Gemini 4 Neon (High)",
          role: "",
          kind: "generation",
          inputTokens: 1_500,
          cacheReadTokens: 180_000,
          outputTokens: 400,
          thinkingTokens: 100,
          ttftMs: 8_200,
          streamingMs: 2_300,
          durationMs: 10_500,
          tpsDurationMs: 2_300,
          tps: 173.9,
          wholeTps: 38.1,
          tpsMode: "stream",
          retries: 0,
          retryErrors: [],
          error: "",
        },
        {
          id: "req-2",
          index: 2,
          timestampMs: 1_764_158_060_000,
          model: "Gemini 4 Neon (High)",
          role: "",
          kind: "generation",
          inputTokens: 2_200,
          cacheReadTokens: 215_800,
          outputTokens: 285,
          thinkingTokens: 80,
          ttftMs: 9_400,
          streamingMs: 1_514,
          durationMs: 10_914,
          tpsDurationMs: 1_514,
          tps: 188.2,
          wholeTps: 26.1,
          tpsMode: "stream",
          retries: 0,
          retryErrors: [],
          error: "",
        },
      ],
    };

    const telemetryAtom = Atom.make(AsyncResult.success(agyTelemetry)).pipe(Atom.keepAlive);
    vi.mocked(useEnvironmentProviders).mockReturnValue(new Map([[ENV_ID, [agyProvider]]]));
    vi.mocked(serverEnvironment.antigravitySessionTelemetry).mockReturnValue(
      telemetryAtom as never,
    );
    vi.mocked(useQuietThreadProjection).mockReturnValue(makeRichStructure());

    await using screen = await render(
      <AppAtomRegistryProvider>
        <ComposerTelemetryControl
          threadRef={THREAD_REF}
          environmentId={ENV_ID}
          providerInstanceId={agyInstanceId}
          requestedModel="gemini-4-neon-high"
          contextWindow={null}
        />
      </AppAtomRegistryProvider>,
    );

    // 1. Context Ring trigger shows exact Antigravity 42.6% + expands Rules child
    const ctxTrigger = screen.getByTestId("composer-telemetry-trigger");
    await expect.element(ctxTrigger).toHaveTextContent("42.6%");
    await userEvent.click(ctxTrigger);
    await expect.element(page.getByTestId("composer-context-row-skills")).toBeVisible();
    await userEvent.click(page.getByTestId("composer-context-row-group-1"));
    await expect.element(page.getByTestId("composer-context-children-group-1")).toBeVisible();
    await userEvent.click(ctxTrigger);

    // 2. Speed Dial trigger shows 188.2 tok/s and opens Session stats with ThroughputSparkline
    const speedTrigger = screen.getByTestId("composer-speed-trigger");
    await expect.element(speedTrigger).toHaveTextContent("188.2 tok/s");
    await userEvent.click(speedTrigger);
    await expect.element(page.getByTestId("composer-speed-popover")).toBeVisible();
    await expect.element(page.getByTestId("throughput-sparkline")).toBeVisible();
    await userEvent.click(speedTrigger);

    // 3. Account Quota trigger shows 97% / 92% dual ring and opens grouped quota popover
    const quotaTrigger = screen.getByTestId("composer-quota-trigger");
    await expect.element(quotaTrigger).toHaveTextContent("97% / 92%");
    await userEvent.click(quotaTrigger);
    await expect.element(page.getByTestId("composer-quota-popover")).toBeVisible();
    await expect.element(page.getByTestId("composer-quota-popover")).toMatchTextContent(/Gemini/);
    await expect
      .element(page.getByTestId("composer-quota-popover"))
      .toMatchTextContent(/Claude\/GPT/);
  });
});
