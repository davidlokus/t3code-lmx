import { assert, describe, it } from "@effect/vitest";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  acpRequestError,
  defaultAcpInitializeResult,
  makeAcpContractDriver,
  makeFakeAcpRuntime,
} from "@t3tools/provider-acp/testing";
import * as AdapterContract from "@t3tools/provider-testing/adapterContract";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { McodeSettings } from "../settings.ts";
import { mcodePermissionModeValue, mcodeSessionConfigForPolicy } from "./acpSupport.ts";
import { makeMcodeAdapter, mapMcodePromptUsage, MCODE_PROVIDER } from "./adapter.ts";

const ENABLED_MCODE_SETTINGS = Schema.decodeSync(McodeSettings)({ enabled: true });

const MCODE_INITIALIZE_RESULT: EffectAcpSchema.InitializeResponse = defaultAcpInitializeResult({
  agentInfo: { name: "minimax-code", title: "MiniMax Code", version: "0.8.9" },
  agentCapabilities: {
    loadSession: true,
    mcpCapabilities: { http: true, sse: true },
    promptCapabilities: { image: true, audio: false, embeddedContext: false },
    sessionCapabilities: { list: {}, fork: {}, resume: {}, close: {} },
  },
  _meta: {
    "minimax-code/profile": "default",
    "minimax-code/extensions": {
      version: 1,
      methods: ["mcode/session/steer"],
      notifications: ["mcode/session/delegation_update"],
    },
  },
});

const MCODE_CONFIG_OPTIONS: ReadonlyArray<EffectAcpSchema.SessionConfigOption> = [
  {
    id: "permissionMode",
    type: "select",
    name: "Permission mode",
    category: "_permission",
    currentValue: "default",
    _meta: { "minimax-code/scope": "process" },
    options: [
      { value: "default", name: "Ask" },
      { value: "auto", name: "Auto" },
      { value: "bypassPermissions", name: "Full access" },
    ],
  },
  {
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
            contextLimit: 400_000,
            contextWindowOptions: [400_000, 1_000_000],
            thinking: {
              mode: "forced_on",
              defaultEffort: "default",
              effortOptions: ["low", "medium", "high", "xhigh", "max", "default"],
            },
          },
        },
      },
      {
        value: "custom_provider:deepseek/deepseek-v4-pro",
        name: "DeepSeek V4 Pro",
        _meta: {
          "minimax-code/model": {
            providerId: "custom_provider:deepseek",
            modelId: "deepseek-v4-pro",
            providerName: "DeepSeek",
            contextLimit: 1_000_000,
          },
        },
      },
    ],
  },
  {
    id: "thinkingEffort",
    type: "select",
    name: "Thinking effort",
    category: "thought_level",
    currentValue: "default",
    options: [
      { value: "default", name: "Default" },
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
      { value: "max", name: "Max" },
    ],
  },
  {
    id: "contextWindow",
    type: "select",
    name: "Context window",
    category: "model_config",
    currentValue: "400000",
    options: [
      { value: "400000", name: "400K" },
      { value: "1000000", name: "1M" },
    ],
  },
];

const testBaseLayer = AdapterHarness.testLayer();

const mcodeContractDriver = makeAcpContractDriver({
  driver: MCODE_PROVIDER,
  defaultModel: "default",
  runtimeDefaults: {
    initializeResult: MCODE_INITIALIZE_RESULT,
    configOptions: MCODE_CONFIG_OPTIONS,
  },
  makeAdapter: ({ attach }) =>
    Effect.gen(function* () {
      const selfInvocation = yield* resolveSelfInvocation();
      return yield* makeMcodeAdapter({
        instanceId: ProviderInstanceId.make("mcode-contract"),
        settings: ENABLED_MCODE_SETTINGS,
        environment: {},
        selfInvocation,
        makeRuntime: (input) => Effect.succeed(attach(input)),
      });
    }),
});

AdapterContract.suite("McodeAdapter", {
  ...mcodeContractDriver,
  forkThread: mcodeContractDriver.basicTurn,
});

describe("McodeAdapter", () => {
  it("maps T3 runtime policies to process-scoped MiniMax Code permissionMode values", () => {
    assert.equal(mcodePermissionModeValue({ runtimeMode: "approval-required" }), "default");
    assert.equal(mcodePermissionModeValue({ runtimeMode: "auto-accept-edits" }), "auto");
    assert.equal(mcodePermissionModeValue({ runtimeMode: "full-access" }), "bypassPermissions");
    assert.equal(
      mcodePermissionModeValue({ runtimeMode: "full-access", approvalPolicy: "on-request" }),
      "default",
    );
    assert.deepEqual(mcodeSessionConfigForPolicy({ runtimeMode: "auto-accept-edits" }), [
      { id: "permissionMode", value: "auto" },
    ]);
  });

  it("normalizes cache-exclusive PromptResponse.usage and marks usageIncomplete as partial", () => {
    const sampleUsage = {
      totalTokens: 25_059,
      inputTokens: 21_470,
      outputTokens: 17,
      cachedReadTokens: 3_072,
      cachedWriteTokens: 500,
    };

    const complete = mapMcodePromptUsage(
      sampleUsage,
      [
        {
          stopReason: "end_turn",
          usage: sampleUsage,
          _meta: { "minimax-code/turn": { usageIncomplete: false } },
        },
      ],
      false,
      "completed",
    );
    assert.deepEqual(complete, {
      usageScope: "main_agent",
      usageStatus: "complete",
      hasSubagents: false,
      inputTokens: 25_042,
      outputTokens: 17,
      cachedInputTokens: 3_072,
      cacheCreationTokens: 500,
    });

    const partial = mapMcodePromptUsage(
      sampleUsage,
      [
        {
          stopReason: "end_turn",
          usage: sampleUsage,
          _meta: { "minimax-code/turn": { usageIncomplete: true } },
        },
      ],
      false,
      "completed",
    );
    assert.equal(partial.usageStatus, "partial");
    assert.equal(partial.inputTokens, 25_042);

    const unavailable = mapMcodePromptUsage(null, [], false, "completed");
    assert.deepEqual(unavailable, {
      usageScope: "main_agent",
      usageStatus: "unavailable",
      hasSubagents: false,
    });
  });

  it.effect(
    "never sends the default model sentinel, maps permissionMode and cache-inclusive turn usage end-to-end",
    () =>
      Effect.gen(function* () {
        const instanceId = ProviderInstanceId.make("mcode-test");
        const fake = yield* makeFakeAcpRuntime({
          initializeResult: MCODE_INITIALIZE_RESULT,
          configOptions: MCODE_CONFIG_OPTIONS,
          onPrompt: () =>
            Effect.succeed({
              stopReason: "end_turn" as const,
              usage: {
                totalTokens: 25_059,
                inputTokens: 21_470,
                outputTokens: 17,
                cachedReadTokens: 3_072,
                cachedWriteTokens: 500,
              },
              _meta: { "minimax-code/turn": { usageIncomplete: false } },
            }),
        });
        const selfInvocation = yield* resolveSelfInvocation();
        const adapter = yield* makeMcodeAdapter({
          instanceId,
          settings: ENABLED_MCODE_SETTINGS,
          environment: {},
          selfInvocation,
          makeRuntime: (input) => Effect.succeed(fake.attach(input)),
        });

        const selection: ModelSelection = {
          instanceId,
          model: "default",
          options: [
            { id: "thinkingEffort", value: "high" },
            { id: "contextWindow", value: "1000000" },
          ],
        };
        const harness = yield* AdapterHarness.open(adapter, {
          cwd: "/tmp/mcode-workspace",
          runtimeMode: "full-access",
          modelSelection: selection,
        });
        const thread = yield* harness.ensureThread({ modelSelection: selection });
        const { terminal } = yield* thread.turn("hello", { modelSelection: selection });

        assert.equal(terminal.status, "completed");
        const completedTurn: OrchestrationV2ProviderTurn | undefined = harness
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

        const writes = fake.controller.configWrites();
        // "default" model sentinel MUST NOT be written to session/set_config_option.
        assert.isFalse(writes.some((write) => write.configId === "model"));
        assert.isTrue(
          writes.some(
            (write) => write.configId === "permissionMode" && write.value === "bypassPermissions",
          ),
        );
        assert.isTrue(
          writes.some((write) => write.configId === "thinkingEffort" && write.value === "high"),
        );
        assert.isTrue(
          writes.some((write) => write.configId === "contextWindow" && write.value === "1000000"),
        );

        // Switching to an explicit model and back to "default" in the same session restores the
        // initial native default model without ever sending the "default" sentinel.
        const deepseekSelection: ModelSelection = {
          instanceId,
          model: "custom_provider:deepseek/deepseek-v4-pro",
        };
        yield* thread.turn("use deepseek", { modelSelection: deepseekSelection });
        yield* thread.turn("back to default", { modelSelection: { instanceId, model: "default" } });
        const modelWrites = fake.controller
          .configWrites()
          .filter((write) => write.configId === "model")
          .map((write) => write.value);
        assert.deepEqual(modelWrites, [
          "custom_provider:deepseek/deepseek-v4-pro",
          "minimax/MiniMax-M4",
        ]);
      }).pipe(Effect.scoped, Effect.provide(testBaseLayer)),
  );

  it.effect(
    "steers active turns via mcode/session/steer, translates settlement refusals to typed steer decline, and gates on advertised extensions",
    () =>
      Effect.gen(function* () {
        const instanceId = ProviderInstanceId.make("mcode-steer-test");
        const promptStarted = yield* Deferred.make<void>();
        const promptRelease = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
        const steerCalls: Array<{ readonly method: string; readonly payload: unknown }> = [];
        let failNextSteer = false;

        const fake = yield* makeFakeAcpRuntime({
          initializeResult: MCODE_INITIALIZE_RESULT,
          configOptions: MCODE_CONFIG_OPTIONS,
          onPrompt: () =>
            Deferred.succeed(promptStarted, undefined).pipe(
              Effect.andThen(Deferred.await(promptRelease)),
            ),
          onRequest: (method, payload) => {
            steerCalls.push({ method, payload });
            if (failNextSteer) {
              return Effect.fail(
                acpRequestError({
                  code: -32603,
                  message:
                    "MiniMax Code Runtime failed: Session already has an active Turn. The Runtime is still settling the last ACP prompt Turn; nothing was queued.",
                  method,
                  data: {
                    code: "local_session_busy",
                    retryable: true,
                    reason: "prompt-turn-settling",
                  },
                }),
              );
            }
            return Effect.succeed({ turnId: "turn-1", mode: "steered" });
          },
        });

        const selfInvocation = yield* resolveSelfInvocation();
        const adapter = yield* makeMcodeAdapter({
          instanceId,
          settings: ENABLED_MCODE_SETTINGS,
          environment: {},
          selfInvocation,
          makeRuntime: (input) => Effect.succeed(fake.attach(input)),
        });

        const selection: ModelSelection = { instanceId, model: "minimax/MiniMax-M4" };
        const harness = yield* AdapterHarness.open(adapter, {
          cwd: "/tmp/mcode-workspace",
          runtimeMode: "approval-required",
          modelSelection: selection,
        });
        const thread = yield* harness.ensureThread({ modelSelection: selection });
        const turn = yield* thread.startTurn("first prompt", { modelSelection: selection });
        yield* Deferred.await(promptStarted);

        yield* turn.steer("focus on tests first");

        assert.equal(steerCalls.length, 1);
        assert.equal(steerCalls[0]?.method, "mcode/session/steer");
        assert.deepEqual(steerCalls[0]?.payload, {
          sessionId: fake.controller.sessionId,
          text: "focus on tests first",
          clientRequestId: "mcode-steer-1",
        });

        failNextSteer = true;
        const steerFailure = yield* turn.steer("too late").pipe(Effect.flip);
        assert.equal(steerFailure._tag, "ProviderAdapterSteerDeclinedError");

        yield* Deferred.succeed(promptRelease, { stopReason: "end_turn" });
        const terminal = yield* turn.awaitTerminal();
        assert.equal(terminal.status, "completed");

        // Without advertised mcode/session/steer extension, active steering is disabled cleanly.
        const noSteerInstanceId = ProviderInstanceId.make("mcode-no-steer");
        const noSteerFake = yield* makeFakeAcpRuntime({
          initializeResult: defaultAcpInitializeResult({
            agentInfo: { name: "minimax-code", title: "MiniMax Code", version: "0.8.9" },
            _meta: { "minimax-code/extensions": { version: 1, methods: [] } },
          }),
          configOptions: MCODE_CONFIG_OPTIONS,
        });
        const noSteerAdapter = yield* makeMcodeAdapter({
          instanceId: noSteerInstanceId,
          settings: ENABLED_MCODE_SETTINGS,
          environment: {},
          selfInvocation,
          makeRuntime: (input) => Effect.succeed(noSteerFake.attach(input)),
        });
        const noSteerHarness = yield* AdapterHarness.open(noSteerAdapter, {
          cwd: "/tmp/mcode-workspace",
          runtimeMode: "approval-required",
          modelSelection: { instanceId: noSteerInstanceId, model: "default" },
        });
        assert.equal(noSteerHarness.capabilities.turns.supportsActiveSteering, false);
      }).pipe(Effect.scoped, Effect.provide(testBaseLayer)),
  );

  it.effect("classifies -32000 as requiresSignIn and quota errors as usage_limit", () =>
    Effect.gen(function* () {
      const authInstanceId = ProviderInstanceId.make("mcode-auth-err");
      const authFake = yield* makeFakeAcpRuntime({
        initializeResult: MCODE_INITIALIZE_RESULT,
        configOptions: MCODE_CONFIG_OPTIONS,
        onStart: () =>
          Effect.fail(
            acpRequestError({
              code: -32000,
              message: "Authentication required: Run `mcode login` and try again.",
              method: "session/new",
            }),
          ),
      });
      const selfInvocation = yield* resolveSelfInvocation();
      const authAdapter = yield* makeMcodeAdapter({
        instanceId: authInstanceId,
        settings: ENABLED_MCODE_SETTINGS,
        environment: {},
        selfInvocation,
        makeRuntime: (input) => Effect.succeed(authFake.attach(input)),
      });
      const openError = yield* AdapterHarness.open(authAdapter, {
        cwd: "/tmp/mcode-workspace",
        runtimeMode: "approval-required",
        modelSelection: { instanceId: authInstanceId, model: "default" },
      }).pipe(Effect.flip);
      assert.equal(openError._tag, "ProviderAdapterOpenSessionError");
      if (openError._tag === "ProviderAdapterOpenSessionError") {
        assert.isTrue(openError.requiresSignIn);
      }

      const quotaInstanceId = ProviderInstanceId.make("mcode-quota-err");
      const quotaFake = yield* makeFakeAcpRuntime({
        initializeResult: MCODE_INITIALIZE_RESULT,
        configOptions: MCODE_CONFIG_OPTIONS,
        onPrompt: () =>
          Effect.fail(
            acpRequestError({
              code: -32001,
              message: "LLM usage limit reached for current window",
              method: "session/prompt",
            }),
          ),
      });
      const quotaAdapter = yield* makeMcodeAdapter({
        instanceId: quotaInstanceId,
        settings: ENABLED_MCODE_SETTINGS,
        environment: {},
        selfInvocation,
        makeRuntime: (input) => Effect.succeed(quotaFake.attach(input)),
      });
      const harness = yield* AdapterHarness.open(quotaAdapter, {
        cwd: "/tmp/mcode-workspace",
        runtimeMode: "approval-required",
        modelSelection: { instanceId: quotaInstanceId, model: "default" },
      });
      const thread = yield* harness.ensureThread();
      const { terminal } = yield* thread.turn("trigger quota");
      assert.equal(terminal.status, "failed");
      assert.equal(terminal.failure?.class, "usage_limit");
    }).pipe(Effect.scoped, Effect.provide(testBaseLayer)),
  );
});
