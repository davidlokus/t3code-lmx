import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderTurn,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import {
  AcpProviderCapabilities,
  type AcpAdapterFlavor,
  type AcpAdapterRuntimeInput,
  makeAcpAdapter,
} from "@t3tools/provider-acp/server/adapter";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { unknownRecord } from "@t3tools/provider-acp/server/clientPolicy";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import { findModelConfigOption } from "@t3tools/provider-acp/server/runtimeModel";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@t3tools/provider-core/server/adapterDriver";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { sanitizeMcodeEnvironment } from "./paths.ts";
import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation, type SelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { McodeSettings } from "../settings.ts";
import { makeMcodeAcpRuntime, mcodeSessionConfigForPolicy } from "./acpSupport.ts";
import { extractMcodeElicitationForm, extractMcodePermissionQuestion } from "./elicitation.ts";
import {
  MCODE_CONTEXT_WINDOW_CONFIG_ID,
  MCODE_DEFAULT_MODEL_SLUG,
  parseMcodeLiveConfiguration,
} from "./modelCatalog.ts";

export const MCODE_PROVIDER = ProviderDriverKind.make("mcode");
const MCODE_STEER_METHOD = "mcode/session/steer";

export const MCODE_CLIENT_CAPABILITIES_META = {
  "minimax-code/extensions": { version: 1, notifications: true },
} as const;

const McodeProviderCapabilities = {
  ...AcpProviderCapabilities,
  sessions: {
    ...AcpProviderCapabilities.sessions,
    supportsModelSwitchInSession: true,
  },
  threads: {
    ...AcpProviderCapabilities.threads,
    canForkThread: true,
    canForkFromTurn: false,
  },
  turns: {
    ...AcpProviderCapabilities.turns,
    supportsActiveSteering: true,
    activeSteeringInterruptsTools: false,
    // `mcode/session/steer` accepts text only; attachments fall back so images are never dropped.
    activeSteeringAcceptsAttachments: false,
  },
  tools: {
    ...AcpProviderCapabilities.tools,
    supportsMcpTools: true,
  },
  planning: {
    ...AcpProviderCapabilities.planning,
    emitsProposedPlan: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

const McodeSteerResultSchema = Schema.Struct({
  turnId: TrimmedNonEmptyString,
  mode: Schema.optional(Schema.String),
});
const decodeMcodeSteerResult = Schema.decodeUnknownOption(McodeSteerResultSchema);

const McodeTurnMetaSchema = Schema.Struct({
  usageIncomplete: Schema.optional(Schema.Boolean),
});
const decodeMcodeTurnMeta = Schema.decodeUnknownOption(McodeTurnMetaSchema);

const McodeExtensionsAdvertSchema = Schema.Struct({
  methods: Schema.optional(Schema.Array(Schema.String)),
});
const decodeMcodeExtensionsAdvert = Schema.decodeUnknownOption(McodeExtensionsAdvertSchema);

const MCODE_STEER_DECLINED_REASONS: Readonly<Record<string, true>> = {
  "prompt-turn-stopping": true,
  "prompt-turn-settling": true,
  "turn-awaiting-decision": true,
};
const MCODE_STEER_DECLINED_MESSAGE_PATTERN =
  /prompt-turn-stopping|prompt-turn-settling|turn is still stopping|still settling|requires an admitted, active acp prompt turn/i;

const MCODE_USAGE_LIMIT_PATTERN =
  /usage[_\s-]?limit|rate[_\s-]?limit|tpm[_\s-]?rate[_\s-]?limit|credits?\s+exhausted|insufficient\s+balance|quota\s+(?:exceeded|reached)/i;
const MCODE_AUTH_ERROR_PATTERN =
  /authentication required|mcode login|not authenticated|unauthorized|invalid api key/i;

function isMcodeResponseUsageIncomplete(response: EffectAcpSchema.PromptResponse): boolean {
  const root = unknownRecord(response._meta);
  const turnMeta = Option.getOrUndefined(decodeMcodeTurnMeta(root?.["minimax-code/turn"]));
  return turnMeta?.usageIncomplete === true;
}

/**
 * Maps MiniMax Code `PromptResponse.usage` to T3's `TurnTokenUsage` contract.
 * Live mcode 0.8.9 sampling verified that `usage.inputTokens` excludes cached read and write
 * tokens (`totalTokens = inputTokens + outputTokens + cachedReadTokens + cachedWriteTokens`),
 * and `_meta["minimax-code/turn"].usageIncomplete` flags partial multi-step usage.
 */
export function mapMcodePromptUsage(
  usage: EffectAcpSchema.Usage | null | undefined,
  promptResponses: ReadonlyArray<EffectAcpSchema.PromptResponse>,
  hasSubagents: boolean,
  terminalStatus: OrchestrationV2ProviderTurn["status"],
): TurnTokenUsage {
  if (usage == null) {
    return { usageScope: "main_agent", usageStatus: "unavailable", hasSubagents };
  }
  const cachedRead = Math.max(0, usage.cachedReadTokens ?? 0);
  const cachedWrite = Math.max(0, usage.cachedWriteTokens ?? 0);
  const inputTokens = Math.max(0, usage.inputTokens) + cachedRead + cachedWrite;
  const outputTokens = Math.max(0, usage.outputTokens);
  const cachedInputTokens =
    usage.cachedReadTokens == null ? undefined : Math.min(cachedRead, inputTokens);
  const cacheCreationTokens =
    usage.cachedWriteTokens == null
      ? undefined
      : Math.min(cachedWrite, inputTokens - (cachedInputTokens ?? 0));
  const reasoningTokens =
    usage.thoughtTokens == null
      ? undefined
      : Math.min(Math.max(0, usage.thoughtTokens), outputTokens);
  const usageIncomplete = promptResponses.some(isMcodeResponseUsageIncomplete);
  return {
    usageScope: "main_agent",
    usageStatus: terminalStatus === "completed" && !usageIncomplete ? "complete" : "partial",
    hasSubagents,
    inputTokens,
    outputTokens,
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(cacheCreationTokens === undefined ? {} : { cacheCreationTokens }),
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
  };
}

function mcodeRequiresSignIn(cause: unknown): boolean {
  if (!isAcpRequestError(cause)) return false;
  return cause.code === -32000 || MCODE_AUTH_ERROR_PATTERN.test(cause.errorMessage);
}

function mcodePromptFailure(cause: unknown) {
  if (!isAcpRequestError(cause)) {
    return makeProviderFailure({ cause, class: "provider_error" });
  }
  const dataText =
    typeof cause.data === "string"
      ? cause.data
      : cause.data !== undefined
        ? JSON.stringify(cause.data)
        : "";
  const isUsageLimit =
    MCODE_USAGE_LIMIT_PATTERN.test(cause.errorMessage) || MCODE_USAGE_LIMIT_PATTERN.test(dataText);
  return makeProviderFailure({
    cause,
    message: cause.errorMessage,
    code: String(cause.code),
    class: isUsageLimit ? "usage_limit" : "provider_error",
  });
}

function isMcodeSteerDeclined(error: EffectAcpErrors.AcpError): boolean {
  if (!isAcpRequestError(error)) return false;
  const reason = unknownRecord(error.data)?.reason;
  if (typeof reason === "string" && Object.hasOwn(MCODE_STEER_DECLINED_REASONS, reason)) {
    return true;
  }
  return (
    (error.code === -32602 || error.code === -32603) &&
    MCODE_STEER_DECLINED_MESSAGE_PATTERN.test(error.errorMessage)
  );
}

function makeMcodeSteering(): NonNullable<AcpAdapterFlavor["steering"]> {
  let steerSequence = 0;
  return {
    supported: (initializeResult) => {
      const root = unknownRecord(initializeResult._meta);
      const advert = Option.getOrUndefined(
        decodeMcodeExtensionsAdvert(root?.["minimax-code/extensions"]),
      );
      return advert?.methods?.includes(MCODE_STEER_METHOD) === true;
    },
    isSteerDeclined: isMcodeSteerDeclined,
    send: (runtime, sessionId, text, images) => {
      if (images.length > 0) {
        return Effect.fail(
          new EffectAcpErrors.AcpRequestError({
            code: -32602,
            errorMessage: "MiniMax Code native steering does not support image attachments.",
            method: MCODE_STEER_METHOD,
          }),
        );
      }
      const clientRequestId = `mcode-steer-${++steerSequence}`;
      return runtime.request(MCODE_STEER_METHOD, { sessionId, text, clientRequestId }).pipe(
        Effect.flatMap((result) =>
          Option.isSome(decodeMcodeSteerResult(result))
            ? // mcode accepts the steer into the running turn immediately upon response.
              Effect.undefined
            : Effect.fail(
                new EffectAcpErrors.AcpRequestError({
                  code: -32603,
                  errorMessage: "MiniMax Code returned an invalid steer response.",
                  method: MCODE_STEER_METHOD,
                  data: result,
                }),
              ),
        ),
      );
    },
  };
}

/**
 * Applies `modelSelection.model` without ever sending the `"default"` sentinel to MiniMax Code.
 * Returning to `"default"` after an in-session switch restores the session's initial native model.
 */
const applyMcodeModelSelection: NonNullable<AcpAdapterFlavor["applyModelSelection"]> = Effect.fn(
  "McodeAdapter.applyModelSelection",
)(function* ({ runtime, startResult, modelSelection }) {
  const requestedModel = modelSelection.model.trim();
  const configOptions = yield* runtime.getConfigOptions;
  const modelOption = findModelConfigOption(configOptions);
  const initialModelId =
    findModelConfigOption(startResult.sessionSetupResult.configOptions)?.currentValue?.trim() ||
    startResult.sessionSetupResult.models?.currentModelId?.trim() ||
    undefined;

  if (requestedModel.length === 0 || requestedModel === MCODE_DEFAULT_MODEL_SLUG) {
    if (modelOption !== undefined) {
      if (initialModelId !== undefined && modelOption.currentValue !== initialModelId) {
        yield* runtime.setConfigOption(modelOption.id, initialModelId, {
          allowUnlistedValue: true,
        });
        return initialModelId;
      }
      return modelOption.currentValue?.trim() || initialModelId;
    }
    return initialModelId;
  }

  if (modelOption !== undefined) {
    if (modelOption.currentValue !== requestedModel) {
      yield* runtime.setConfigOption(modelOption.id, requestedModel, {
        allowUnlistedValue: true,
      });
    }
    return requestedModel;
  }

  if (startResult.sessionSetupResult.models != null) {
    if (startResult.sessionSetupResult.models.currentModelId !== requestedModel) {
      yield* runtime.setSessionModel(requestedModel);
    }
    return requestedModel;
  }

  return requestedModel;
});

function getMcodeModelContextWindow(
  selection: ModelSelection,
  session: AcpSessionRuntime.AcpSessionRuntimeStartResult,
): number | undefined {
  const chosenWindow = selection.options?.find(
    (option) => option.id === MCODE_CONTEXT_WINDOW_CONFIG_ID,
  )?.value;
  if (typeof chosenWindow === "string") {
    const parsedWindow = Number(chosenWindow);
    if (Number.isFinite(parsedWindow) && parsedWindow > 0) {
      return Math.trunc(parsedWindow);
    }
  }
  const live = parseMcodeLiveConfiguration(
    session.sessionSetupResult.configOptions,
    session.sessionSetupResult.models,
  );
  if (live === undefined) return undefined;
  const targetModel =
    selection.model.trim() === "" || selection.model === MCODE_DEFAULT_MODEL_SLUG
      ? live.currentModelId
      : selection.model.trim();
  return targetModel === undefined ? undefined : live.contextLimitsBySlug.get(targetModel);
}

export interface McodeAdapterOptions {
  readonly instanceId: ProviderInstanceId;
  readonly settings: McodeSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly selfInvocation: SelfInvocation;
  readonly makeRuntime?: AcpAdapterFlavor["makeRuntime"];
  readonly onSessionConfigurationUpdate?: AcpAdapterFlavor["onSessionConfigurationUpdate"];
  readonly onAvailableCommandsUpdate?: AcpAdapterFlavor["onAvailableCommandsUpdate"];
  readonly nativeLogging?: Parameters<typeof makeAcpAdapter>[0]["nativeLogging"];
  readonly assertComplete?: Effect.Effect<void, EffectAcpErrors.AcpError>;
  readonly testHooks?: Parameters<typeof makeAcpAdapter>[0]["testHooks"];
}

export const makeMcodeAdapter = Effect.fn("makeMcodeAdapter")(function* (
  options: McodeAdapterOptions,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const makeRuntime: AcpAdapterFlavor["makeRuntime"] =
    options.makeRuntime ??
    ((input: AcpAdapterRuntimeInput) => {
      const { runtimePolicy: _runtimePolicy, processEnvironment, ...runtimeInput } = input;
      return makeMcodeAcpRuntime({
        ...runtimeInput,
        settings: options.settings,
        environment: { ...options.environment, ...processEnvironment },
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      );
    });

  const flavor: AcpAdapterFlavor = {
    driver: MCODE_PROVIDER,
    runtimeHarness: "MiniMax Code",
    capabilities: McodeProviderCapabilities,
    clientCapabilitiesMeta: MCODE_CLIENT_CAPABILITIES_META,
    mcpOverHttp: true,
    compactViaAdvertisedCommand: true,
    mapPromptUsage: mapMcodePromptUsage,
    requiresSignIn: mcodeRequiresSignIn,
    promptFailure: mcodePromptFailure,
    makeRuntime,
    applyModelSelection: applyMcodeModelSelection,
    getModelContextWindow: getMcodeModelContextWindow,
    sessionConfigForPolicy: mcodeSessionConfigForPolicy,
    extractElicitationForm: extractMcodeElicitationForm,
    extractPermissionQuestion: extractMcodePermissionQuestion,
    steering: makeMcodeSteering(),
    ...(options.onSessionConfigurationUpdate === undefined
      ? {}
      : { onSessionConfigurationUpdate: options.onSessionConfigurationUpdate }),
    ...(options.onAvailableCommandsUpdate === undefined
      ? {}
      : { onAvailableCommandsUpdate: options.onAvailableCommandsUpdate }),
    ...(options.assertComplete === undefined ? {} : { assertComplete: options.assertComplete }),
  };

  return yield* makeAcpAdapter({
    instanceId: options.instanceId,
    flavor,
    selfInvocation: options.selfInvocation,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
    ...(options.testHooks === undefined ? {} : { testHooks: options.testHooks }),
  });
});

export type McodeAdapterDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

export const makeMcodeAdapterDriver = (hooks?: {
  readonly onSessionConfigurationUpdate?: AcpAdapterFlavor["onSessionConfigurationUpdate"];
  readonly onAvailableCommandsUpdate?: AcpAdapterFlavor["onAvailableCommandsUpdate"];
}): ProviderAdapterDriver<McodeSettings, McodeAdapterDriverEnv> => ({
  create: Effect.fn("McodeAdapterDriver.create")(
    function* (input: ProviderAdapterDriverCreateInput<McodeSettings>) {
      const hostEnvironment = yield* HostProcess.Environment;
      const selfInvocation = yield* resolveSelfInvocation();
      const providerEventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      const effectiveSettings = { ...input.config, enabled: input.enabled } satisfies McodeSettings;
      return yield* makeMcodeAdapter({
        instanceId: input.instanceId,
        settings: effectiveSettings,
        environment: yield* sanitizeMcodeEnvironment(
          input.environment,
          hostEnvironment,
          effectiveSettings,
        ),
        selfInvocation,
        ...(hooks?.onSessionConfigurationUpdate === undefined
          ? {}
          : { onSessionConfigurationUpdate: hooks.onSessionConfigurationUpdate }),
        ...(hooks?.onAvailableCommandsUpdate === undefined
          ? {}
          : { onAvailableCommandsUpdate: hooks.onAvailableCommandsUpdate }),
        nativeLogging: (threadId) =>
          makeNativeLogger({
            nativeEventLogger: providerEventLoggers.native,
            provider: MCODE_PROVIDER,
            threadId,
          }),
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: MCODE_PROVIDER,
              instanceId: input.instanceId,
              detail: "Failed to create MiniMax Code ACP adapter.",
              cause,
            }),
        ),
      ),
  ),
});
