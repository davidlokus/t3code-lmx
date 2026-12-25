import { assert, describe, it } from "@effect/vitest";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { AcpScript } from "@t3tools/provider-acp/testing";
import { McodeSettings } from "@t3tools/provider-mcode/settings";
import { makeMcodeAdapter, MCODE_PROVIDER } from "@t3tools/provider-mcode/testing";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import type { ProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  decodeAcpReplayTranscript,
  makeAcpReplayCompletenessAssertion,
  makeAcpReplayRuntime,
} from "../src/orchestration-v2/Adapters/AcpAdapter.testkit.ts";

const ENABLED_MCODE_SETTINGS = Schema.decodeSync(McodeSettings)({ enabled: true });

// Real wire shapes sampled from mcode 0.8.9 (`@minimax-ai/code`).
const MCODE_INITIALIZE_RESULT = {
  protocolVersion: 1,
  agentInfo: { name: "minimax-code", title: "MiniMax Code", version: "0.8.9" },
  agentCapabilities: {
    loadSession: true,
    mcpCapabilities: { http: true, sse: true },
    promptCapabilities: { image: true, audio: false, embeddedContext: false },
    sessionCapabilities: { list: {}, fork: {}, resume: {}, close: {} },
  },
  _meta: {
    "minimax-code/profile": "default",
    promptQueueing: { supported: true },
    sideQuestion: { supported: true },
    "minimax-code/extensions": {
      version: 1,
      methods: ["session/activate", "mcode/session/activate", "mcode/session/steer"],
      notifications: ["mcode/session/delegation_update"],
    },
  },
};

const MCODE_MODES = {
  currentModeId: "default",
  availableModes: [
    { id: "default", name: "Default", description: "Work normally with configured tools." },
    { id: "plan", name: "Plan", description: "Research and prepare an implementation plan." },
  ],
};

const MCODE_MODEL_OPTION = {
  id: "model",
  type: "select",
  name: "Model",
  category: "model",
  currentValue: "minimax/MiniMax-M4",
  options: [
    {
      value: "minimax/MiniMax-M4",
      name: "M4",
      _meta: {
        "minimax-code/model": {
          providerId: "minimax",
          modelId: "MiniMax-M4",
          providerName: "MiniMax",
          variant: "thinking",
          contextLimit: 400_000,
          contextWindowOptions: [400_000, 1_000_000],
          contextWindowOptionHints: { "1000000": "higher_usage" },
          thinking: {
            mode: "forced_on",
            defaultEffort: "default",
            effortOptions: ["low", "medium", "high", "xhigh", "max", "default"],
          },
        },
      },
    },
  ],
};

const makePermissionOption = (currentValue: string) => ({
  id: "permissionMode",
  type: "select",
  name: "Permission mode",
  category: "_permission",
  currentValue,
  _meta: { "minimax-code/scope": "process" },
  options: [
    { value: "default", name: "Ask" },
    { value: "auto", name: "Auto" },
    { value: "bypassPermissions", name: "Full access" },
  ],
});

const makeEffortOption = (currentValue: string) => ({
  id: "thinkingEffort",
  type: "select",
  name: "Thinking effort",
  category: "thought_level",
  currentValue,
  options: [
    { value: "low", name: "Low" },
    { value: "medium", name: "Medium" },
    { value: "high", name: "High" },
    { value: "xhigh", name: "Xhigh" },
    { value: "max", name: "Max" },
    { value: "default", name: "Default" },
  ],
});

const makeContextWindowOption = (currentValue: string) => ({
  id: "contextWindow",
  type: "select",
  name: "Context window",
  category: "model_config",
  currentValue,
  options: [
    { value: "400000", name: "400K" },
    { value: "1000000", name: "1M", description: "Higher usage with this context window." },
  ],
});

const makeConfigSnapshot = (
  permissionMode: string,
  thinkingEffort = "default",
  contextWindow = "400000",
) => [
  makePermissionOption(permissionMode),
  MCODE_MODEL_OPTION,
  makeEffortOption(thinkingEffort),
  makeContextWindowOption(contextWindow),
];

const replayLayer = AdapterHarness.testLayer();

const runMcodeReplay = Effect.fn("McodeReplay.run")(function* <E>(input: {
  readonly scenario: string;
  readonly frames: ReadonlyArray<unknown>;
  readonly settings?: McodeSettings;
  readonly environment?: NodeJS.ProcessEnv;
  readonly runtimeMode?: "approval-required" | "auto-accept-edits" | "full-access";
  readonly interactionMode?: "default" | "plan";
  readonly model?: string;
  readonly options?: ModelSelection["options"];
  readonly replayGate?: ProviderReplayGate;
  readonly drive: (ctx: {
    readonly harness: AdapterHarness.AdapterHarness;
    readonly thread: AdapterHarness.ThreadHandle;
    readonly selection: ModelSelection;
  }) => Effect.Effect<void, E>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const replayDir = yield* fileSystem.makeTempDirectoryScoped({
    prefix: `t3-mcode-replay-${input.scenario}-`,
  });
  const statusPath = path.join(replayDir, "status.json");
  const scriptPath = yield* path.fromFileUrl(
    new URL("../scripts/acp-replay-agent.ts", import.meta.url),
  );
  const transcript = yield* decodeAcpReplayTranscript(
    {
      provider: MCODE_PROVIDER,
      protocol: "acp.ndjson-jsonrpc",
      version: "1",
      scenario: input.scenario,
      entries: input.frames as never,
    },
    MCODE_PROVIDER,
  );
  const instanceId = ProviderInstanceId.make(`mcode-${input.scenario}`);
  const replayRuntimeFactory = makeAcpReplayRuntime({
    transcript,
    statusPath,
    scriptPath,
    childProcessSpawner,
    fileSystem,
    ...(input.replayGate === undefined ? {} : { replayGate: input.replayGate }),
  });
  let observedClientCapabilitiesMeta: unknown;
  const adapter = yield* makeMcodeAdapter({
    instanceId,
    settings: input.settings ?? ENABLED_MCODE_SETTINGS,
    environment: input.environment ?? {},
    selfInvocation: yield* resolveSelfInvocation(),
    makeRuntime: (runtimeInput) => {
      observedClientCapabilitiesMeta = runtimeInput.clientCapabilities?._meta;
      return replayRuntimeFactory(runtimeInput);
    },
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => input.replayGate?.releaseAll()));

  const selection: ModelSelection = {
    instanceId,
    model: input.model ?? "default",
    ...(input.options === undefined ? {} : { options: input.options }),
  };
  yield* Effect.gen(function* () {
    const harness = yield* AdapterHarness.open(adapter, {
      cwd: replayDir,
      runtimeMode: input.runtimeMode ?? "approval-required",
      interactionMode: input.interactionMode ?? "default",
      modelSelection: selection,
    });
    const thread = yield* harness.ensureThread({ modelSelection: selection });
    yield* input.drive({ harness, thread, selection });
  }).pipe(Effect.scoped);

  assert.deepEqual(observedClientCapabilitiesMeta, {
    "minimax-code/extensions": { version: 1, notifications: true },
  });
  yield* makeAcpReplayCompletenessAssertion(fileSystem, statusPath, transcript);
});

describe("MiniMax Code ACP real-frame replay contract", () => {
  it.live(
    "replays initialize, session/new configOptions, set_mode(plan), plan_update, usage_update, cache-inclusive PromptResponse.usage, and session/fork",
    () =>
      runMcodeReplay({
        scenario: "plan-usage-fork",
        runtimeMode: "full-access",
        interactionMode: "plan",
        model: "default",
        options: [{ id: "thinkingEffort", value: "high" }],
        frames: [
          AcpScript.outbound("initialize"),
          AcpScript.answer("initialize", MCODE_INITIALIZE_RESULT),
          AcpScript.outbound("session/new", { cwd: "<workspace>", mcpServers: "<any>" }),
          AcpScript.answer("session/new", {
            sessionId: "mvs_replay_1",
            modes: MCODE_MODES,
            configOptions: makeConfigSnapshot("default"),
          }),
          ...AcpScript.setConfig(
            "mvs_replay_1",
            "thinkingEffort",
            "high",
            makeConfigSnapshot("default", "high"),
          ),
          ...AcpScript.setConfig(
            "mvs_replay_1",
            "permissionMode",
            "bypassPermissions",
            makeConfigSnapshot("bypassPermissions", "high"),
          ),
          AcpScript.outbound("session/set_mode", {
            sessionId: "mvs_replay_1",
            modeId: "plan",
          }),
          AcpScript.answer("session/set_mode", {
            _meta: { "minimax-code/transition": "next_prompt" },
          }),
          AcpScript.outbound("session/prompt", {
            sessionId: "mvs_replay_1",
            prompt: "<any>",
          }),
          AcpScript.update("mvs_replay_1", {
            sessionUpdate: "plan_update",
            plan: {
              type: "markdown",
              planId: "plan-1",
              content: "# Plan\n\n1. Inspect code\n2. Implement mcode driver",
            },
          }),
          AcpScript.update("mvs_replay_1", {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "Planning steps..." },
          }),
          AcpScript.update("mvs_replay_1", {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Plan is ready." },
          }),
          AcpScript.update("mvs_replay_1", {
            sessionUpdate: "usage_update",
            used: 24_560,
            size: 400_000,
            cost: { amount: 0, currency: "USD" },
          }),
          AcpScript.answer("session/prompt", {
            stopReason: "end_turn",
            usage: {
              totalTokens: 25_059,
              inputTokens: 21_470,
              outputTokens: 17,
              cachedReadTokens: 3_072,
              cachedWriteTokens: 500,
            },
            _meta: {
              "minimax-code/turn": {
                runId: "run-mcode-1",
                turnId: "turn-mcode-1",
                usageIncomplete: false,
              },
            },
          }),
          AcpScript.outbound("session/fork", {
            sessionId: "mvs_replay_1",
            cwd: "<workspace>",
            mcpServers: "<any>",
          }),
          AcpScript.answer("session/fork", {
            sessionId: "mvs_replay_fork_2",
            modes: MCODE_MODES,
            configOptions: makeConfigSnapshot("bypassPermissions", "high"),
          }),
          AcpScript.outbound("session/close", { sessionId: "mvs_replay_fork_2" }),
          AcpScript.answer("session/close", {}),
        ],
        drive: ({ harness, thread, selection }) =>
          Effect.gen(function* () {
            const { terminal } = yield* thread.turn("Draft a plan", { modelSelection: selection });
            assert.equal(terminal.status, "completed");
            assert.include(harness.assistantText(), "Plan is ready.");

            const planItem = harness.turnItems().find((item) => item.type === "proposed_plan");
            assert.isDefined(planItem);
            if (planItem?.type === "proposed_plan") {
              assert.include(planItem.markdown, "Implement mcode driver");
            }

            const contextUsageEvent = harness
              .eventsOf("provider_thread.updated")
              .findLast((event) => event.providerThread.contextUsage?.usedTokens === 24_560);
            assert.isDefined(contextUsageEvent);
            assert.equal(contextUsageEvent?.providerThread.contextUsage?.maxTokens, 400_000);

            const completedTurn = harness
              .eventsOf("provider_turn.updated")
              .findLast((event) => event.providerTurn.status === "completed")?.providerTurn;
            assert.deepEqual(completedTurn?.turnTokenUsage, {
              usageScope: "main_agent",
              usageStatus: "complete",
              hasSubagents: false,
              inputTokens: 25_042,
              outputTokens: 17,
              cachedInputTokens: 3_072,
              cacheCreationTokens: 500,
            });

            const forked = yield* thread.fork();
            assert.equal(forked.nativeThreadRef?.nativeId, "mvs_replay_fork_2");
          }),
      }).pipe(Effect.scoped, Effect.provide(replayLayer)),
  );

  it.live(
    "replays mcode/session/steer, elicitation/create __other consolidation, and usageIncomplete -> partial",
    () =>
      runMcodeReplay({
        scenario: "steer-elicitation-incomplete",
        runtimeMode: "approval-required",
        model: "minimax/MiniMax-M4",
        frames: [
          AcpScript.outbound("initialize"),
          AcpScript.answer("initialize", MCODE_INITIALIZE_RESULT),
          AcpScript.outbound("session/new", { cwd: "<workspace>", mcpServers: "<any>" }),
          AcpScript.answer("session/new", {
            sessionId: "mvs_replay_2",
            modes: MCODE_MODES,
            configOptions: makeConfigSnapshot("default"),
          }),
          AcpScript.outbound("session/prompt", {
            sessionId: "mvs_replay_2",
            prompt: "<any>",
          }),
          AcpScript.update("mvs_replay_2", {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Working on it..." },
          }),
          {
            type: "emit_inbound",
            label: "elicitation/create",
            frame: {
              kind: "request",
              method: "elicitation/create",
              params: {
                sessionId: "mvs_replay_2",
                mode: "form",
                message: "Need clarification",
                requestedSchema: {
                  type: "object",
                  properties: {
                    env: {
                      type: "string",
                      title: "Target environment?",
                      oneOf: [
                        { const: "staging", title: "Staging" },
                        { const: "prod", title: "Production" },
                      ],
                    },
                    env__other: {
                      type: "string",
                      title: "Target environment? — Other",
                    },
                  },
                  required: ["env"],
                },
              },
            },
          },
          {
            type: "expect_outbound",
            label: "elicitation/create.response",
            frame: {
              kind: "response",
              method: "elicitation/create",
              result: {
                action: "accept",
                content: { env__other: "canary" },
              },
            },
          },
          AcpScript.outbound("mcode/session/steer", {
            sessionId: "mvs_replay_2",
            text: "Use canary flags",
            clientRequestId: "mcode-steer-1",
          }),
          AcpScript.answer("mcode/session/steer", {
            turnId: "turn-mcode-2",
            mode: "steered",
          }),
          AcpScript.outbound("mcode/session/steer", {
            sessionId: "mvs_replay_2",
            text: "Queued after settling",
            clientRequestId: "mcode-steer-2",
          }),
          AcpScript.errorAnswer("mcode/session/steer", {
            code: -32603,
            message:
              "MiniMax Code Runtime failed: Session already has an active Turn. The Runtime is still settling the last ACP prompt Turn; nothing was queued.",
            data: {
              code: "local_session_busy",
              retryable: true,
              reason: "prompt-turn-settling",
            },
          }),
          AcpScript.answer("session/prompt", {
            stopReason: "end_turn",
            usage: {
              totalTokens: 1200,
              inputTokens: 1000,
              outputTokens: 50,
              cachedReadTokens: 150,
            },
            _meta: {
              "minimax-code/turn": {
                runId: "run-mcode-2",
                turnId: "turn-mcode-2",
                usageIncomplete: true,
              },
            },
          }),
          AcpScript.outbound("session/close", { sessionId: "mvs_replay_2" }),
          AcpScript.answer("session/close", {}),
        ],
        drive: ({ harness, thread, selection }) =>
          Effect.gen(function* () {
            const turn = yield* thread.startTurn("Deploy service", { modelSelection: selection });
            const request = yield* turn.awaitRequest(
              (candidate) => candidate.kind === "user_input" && candidate.status === "pending",
            );
            assert.equal(request.kind, "user_input");
            yield* turn.respond({
              requestId: request.id,
              answers: { env: "canary" },
            });
            yield* turn.steer("Use canary flags");
            const declined = yield* turn.steer("Queued after settling").pipe(Effect.flip);
            assert.equal(declined._tag, "ProviderAdapterSteerDeclinedError");
            const terminal = yield* turn.awaitTerminal();
            assert.equal(terminal.status, "completed");

            const completedTurn = harness
              .eventsOf("provider_turn.updated")
              .findLast((event) => event.providerTurn.status === "completed")?.providerTurn;
            assert.deepEqual(completedTurn?.turnTokenUsage, {
              usageScope: "main_agent",
              usageStatus: "partial",
              hasSubagents: false,
              inputTokens: 1150,
              outputTokens: 50,
              cachedInputTokens: 150,
            });
          }),
      }).pipe(Effect.scoped, Effect.provide(replayLayer)),
  );
});
