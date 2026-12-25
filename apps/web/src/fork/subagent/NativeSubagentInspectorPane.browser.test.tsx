import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { NodeId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  answerRpc,
  ENVIRONMENT_ID,
  emitThreadEvent,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

// The app consumes a real detail subscription, with only its connection driver replaced.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("updates an open inspector from live progress to a copyable report with workspace links", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("native-subagent-inspector", 1);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const run = thread.runs[0]!;
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const agent: OrchestrationV2Subagent = {
    id: NodeId.make("architecture-scout"),
    threadId: thread.id,
    runId: run.id,
    parentNodeId: NodeId.make("architecture-parent"),
    origin: "provider_native",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: run.modelSelection.instanceId,
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt:
      "Trace the runtime boundaries.\nCompare the provider adapters.\nIdentify ownership of streamed state.",
    title: "RuntimeView (scout)",
    model: "gpt-5.4",
    usage: {
      toolUses: 7,
      totalTokens: 48_200,
      costUsd: 0.04,
      contextTokens: 180_000,
      contextWindow: 200_000,
    },
    status: "running",
    progress: "Reading the provider adapters",
    result: null,
    startedAt: at,
    completedAt: null,
    updatedAt: at,
  };
  using _environment = installFakeEnvironment([thread]);
  const beforeSettings = getClientSettings();
  const beforePanels = useRightPanelStore.getState();
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    __setClientSettingsForTests(beforeSettings);
    useRightPanelStore.setState(beforePanels);
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(screen.getByText("Answer 0 for native-subagent-inspector.")).toBeVisible();
  await act(() => useRightPanelStore.getState().openSubagent(ref, agent.id, "Architecture scout"));
  await expect.element(screen.getByRole("article", { name: "Architecture scout" })).toBeVisible();
  await expect.element(screen.getByText("This subagent is unavailable.")).toBeVisible();

  await emitThreadEvent(thread.id, { type: "subagent.updated", payload: agent });
  const inspector = screen.getByRole("article", { name: "RuntimeView (scout)" });
  const task = inspector.getByRole("button", { name: "Task" });
  await expect.element(task).toHaveAttribute("aria-expanded", "true");
  await expect.element(inspector.getByText("Reading the provider adapters")).toBeVisible();
  await expect
    .element(inspector.getByText("Waiting for the subagent to return a result."))
    .toBeVisible();
  // fork: collected usage surfaces as a structured strip in the header.
  await expect.element(inspector.getByText("7 tools")).toBeVisible();
  await expect.element(inspector.getByText("48.2k tokens")).toBeVisible();
  await expect.element(inspector.getByText("90% context")).toBeVisible();
  await expect.element(inspector.getByText("$0.04")).toBeVisible();

  const completedAt = DateTime.makeUnsafe("2026-03-17T19:12:33.000Z");
  const settled = { ...agent, status: "completed" as const, completedAt, updatedAt: completedAt };
  await emitThreadEvent(thread.id, { type: "subagent.updated", payload: settled });
  await expect.element(inspector.getByText("This subagent returned no text output.")).toBeVisible();
  await expect
    .element(inspector.getByText("Reading the provider adapters"))
    .not.toBeInTheDocument();

  const result = [
    "# Runtime boundaries",
    "| Layer | Owner |\n| --- | --- |\n| Adapter | Provider |",
    "```ts\nconst boundary = 'adapter';\n```",
    "See [runtime source](/workspace/render/src/runtime.ts:17).",
  ].join("\n\n");
  await emitThreadEvent(thread.id, { type: "subagent.updated", payload: { ...settled, result } });
  await expect
    .element(inspector.getByRole("heading", { name: "Runtime boundaries" }))
    .toBeVisible();
  await expect.element(inspector.getByRole("cell", { name: "Provider" })).toBeVisible();
  await expect.element(task).toHaveAttribute("aria-expanded", "false");
  await task.click();
  await expect.element(task).toHaveAttribute("aria-expanded", "true");

  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await inspector.getByRole("button", { name: "Copy output" }).click();
  await expect.element(inspector.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(clipboard).toHaveBeenCalledExactlyOnceWith(result);
  await inspector.getByRole("link", { name: "runtime source" }).click();
  await vi.waitFor(() => {
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref),
    ).toMatchObject({
      kind: "file",
      relativePath: "src/runtime.ts",
      revealLine: 17,
    });
  });
});
const ALL_OMP_CAPABILITIES = {
  subagentMessages: true,
  steerSubagent: true,
  cancelSubagent: true,
  setTodos: true,
  goal: true,
  btw: true,
} as const;

function ompSubagent(
  threadId: OrchestrationV2Subagent["threadId"],
  runId: OrchestrationV2Subagent["runId"],
): OrchestrationV2Subagent {
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  return {
    id: NodeId.make("omp-scout"),
    threadId,
    runId,
    parentNodeId: NodeId.make("omp-parent"),
    origin: "provider_native",
    createdBy: "agent",
    driver: ProviderDriverKind.make("omp"),
    providerInstanceId: ProviderInstanceId.make("omp"),
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: {
      driver: ProviderDriverKind.make("omp"),
      nativeId: "omp-native-1",
      strength: "strong",
    },
    prompt: "Trace the runtime boundaries.",
    title: "RuntimeView (scout)",
    model: "anthropic/claude-sonnet-4-6",
    status: "running",
    progress: "Reading the provider adapters",
    result: null,
    startedAt: at,
    completedAt: null,
    updatedAt: at,
  };
}

it("adds Result, Steps, and Raw tabs, semantic step outcomes, raw payload, and steer/cancel controls", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("omp-subagent-inspector", 1);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const agent = ompSubagent(thread.id, thread.runs[0]!.id);
  using _environment = installFakeEnvironment([thread]);
  const capabilityCalls: unknown[] = [];
  using _capabilities = answerRpc(WS_METHODS.ompGetCapabilities, (input: unknown) => {
    capabilityCalls.push(input);
    return Effect.succeed({ available: true, capabilities: ALL_OMP_CAPABILITIES });
  });
  const transcriptCalls: unknown[] = [];
  using _transcript = answerRpc(WS_METHODS.ompGetSubagentMessages, (input: unknown) => {
    transcriptCalls.push(input);
    return Effect.succeed({
      available: true,
      fromByte: 0,
      nextByte: 128,
      reset: false,
      messages: [
        { role: "user", text: "Trace the runtime boundaries.", timestamp: 1_000 },
        {
          role: "assistant",
          text: "Reading the adapters.",
          thinking: "Consider the projection layer.",
          timestamp: 2_200,
        },
        {
          role: "toolResult",
          text: "Query timed out after 2.3s",
          toolName: "read",
          isError: true,
          timestamp: 4_500,
        },
        { role: "system", text: "   " },
      ],
    });
  });
  const steers: unknown[] = [];
  using _steer = answerRpc(WS_METHODS.ompSteerSubagent, (input: unknown) => {
    steers.push(input);
    return Effect.succeed({ ok: true });
  });
  const cancels: unknown[] = [];
  using _cancel = answerRpc(WS_METHODS.ompCancelSubagent, (input: unknown) => {
    cancels.push(input);
    return Effect.succeed({ ok: true, cancelled: true });
  });

  const beforeSettings = getClientSettings();
  const beforePanels = useRightPanelStore.getState();
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    __setClientSettingsForTests(beforeSettings);
    useRightPanelStore.setState(beforePanels);
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(screen.getByText("Answer 0 for omp-subagent-inspector.")).toBeVisible();
  await act(() => useRightPanelStore.getState().openSubagent(ref, agent.id, "Architecture scout"));
  await emitThreadEvent(thread.id, { type: "subagent.updated", payload: agent });

  const inspector = screen.getByRole("article", { name: "RuntimeView (scout)" });
  await expect.element(inspector.getByRole("tab", { name: "Result" })).toBeVisible();
  await expect.element(inspector.getByRole("tab", { name: "Steps" })).toBeVisible();
  await expect.element(inspector.getByRole("tab", { name: "Raw" })).toBeVisible();
  await expect
    .element(inspector.getByRole("tab", { name: "Result" }))
    .toHaveAttribute("aria-selected", "true");

  await inspector.getByRole("tab", { name: "Steps" }).click();
  const stepsPanel = inspector.getByRole("tabpanel");
  await expect.element(stepsPanel.getByText("Reading the adapters.")).toBeVisible();
  await expect.element(stepsPanel.getByText("Trace the runtime boundaries.")).toBeVisible();
  await expect.element(stepsPanel.getByText("Tool result")).toBeVisible();
  await expect.element(stepsPanel.getByText("read")).toBeVisible();
  await expect.element(stepsPanel.getByText("Error")).toBeVisible();
  await expect.element(stepsPanel.getByText("Timed out after 2.3s")).toBeVisible();
  // The blank system turn is dropped rather than rendered as an empty bubble.
  await expect.element(stepsPanel.getByText("System")).not.toBeInTheDocument();
  expect(transcriptCalls[0]).toMatchObject({
    threadId: thread.id,
    subagentId: "omp-native-1",
  });

  const thinking = stepsPanel.getByRole("button", { name: "Thinking" });
  await expect.element(thinking).toHaveAttribute("aria-expanded", "false");
  await thinking.click();
  await expect.element(stepsPanel.getByText("Consider the projection layer.")).toBeVisible();

  await inspector.getByRole("tab", { name: "Raw" }).click();
  await expect
    .element(inspector.getByTestId("subagent-raw-json"))
    .toMatchTextContent(/"omp-scout"/u);
  await expect
    .element(inspector.getByTestId("subagent-raw-json"))
    .toMatchTextContent(/"role": "system"/u);

  await inspector.getByRole("tab", { name: "Result" }).click();
  await expect
    .element(inspector.getByText("Waiting for the subagent to return a result."))
    .toBeVisible();

  const steerInput = inspector.getByRole("textbox", { name: "Steer this subagent" });
  await userEvent.fill(steerInput, "Focus on the adapter layer.");
  await inspector.getByRole("button", { name: "Send" }).click();
  await vi.waitFor(() => {
    expect(steers).toHaveLength(1);
  });
  expect(steers[0]).toMatchObject({
    threadId: thread.id,
    subagentId: "omp-native-1",
    message: "Focus on the adapter layer.",
  });
  await expect.element(steerInput).toHaveValue("");

  await inspector.getByRole("button", { name: "Cancel" }).click();
  await vi.waitFor(() => {
    expect(cancels).toHaveLength(1);
  });
  expect(cancels[0]).toMatchObject({ threadId: thread.id, subagentId: "omp-native-1" });
  expect(capabilityCalls.length).toBeGreaterThan(0);
});

it("leaves a non-omp subagent with read-only Result/Raw tabs and zero omp RPCs or write controls", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("codex-subagent-isolation", 1);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const agent: OrchestrationV2Subagent = {
    ...ompSubagent(thread.id, thread.runs[0]!.id),
    id: NodeId.make("codex-scout"),
    driver: ProviderDriverKind.make("codex"),
    nativeTaskRef: null,
  };
  using _environment = installFakeEnvironment([thread]);
  const capabilityCalls: unknown[] = [];
  using _capabilities = answerRpc(WS_METHODS.ompGetCapabilities, (input: unknown) => {
    capabilityCalls.push(input);
    return Effect.succeed({ available: true, capabilities: ALL_OMP_CAPABILITIES });
  });
  const transcriptCalls: unknown[] = [];
  using _transcript = answerRpc(WS_METHODS.ompGetSubagentMessages, (input: unknown) => {
    transcriptCalls.push(input);
    return Effect.succeed({
      available: true,
      fromByte: 0,
      nextByte: 0,
      reset: false,
      messages: [],
    });
  });

  const beforeSettings = getClientSettings();
  const beforePanels = useRightPanelStore.getState();
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    __setClientSettingsForTests(beforeSettings);
    useRightPanelStore.setState(beforePanels);
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(screen.getByText("Answer 0 for codex-subagent-isolation.")).toBeVisible();
  await act(() => useRightPanelStore.getState().openSubagent(ref, agent.id, "Architecture scout"));
  await emitThreadEvent(thread.id, { type: "subagent.updated", payload: agent });

  const inspector = screen.getByRole("article", { name: "RuntimeView (scout)" });
  await expect
    .element(inspector.getByText("Waiting for the subagent to return a result."))
    .toBeVisible();
  await expect.element(inspector.getByRole("tab", { name: "Result" })).toBeVisible();
  await expect.element(inspector.getByRole("tab", { name: "Raw" })).toBeVisible();
  await expect.element(inspector.getByRole("tab", { name: "Steps" })).not.toBeInTheDocument();
  await inspector.getByRole("tab", { name: "Raw" }).click();
  await expect
    .element(inspector.getByTestId("subagent-raw-json"))
    .toMatchTextContent(/"codex-scout"/u);
  await expect
    .element(inspector.getByRole("textbox", { name: "Steer this subagent" }))
    .not.toBeInTheDocument();
  await expect.element(inspector.getByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  expect(capabilityCalls).toEqual([]);
  expect(transcriptCalls).toEqual([]);
});
