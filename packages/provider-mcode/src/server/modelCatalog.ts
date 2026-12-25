import type {
  CustomModelSetting,
  ModelCapabilities,
  ProviderOptionDescriptor,
} from "@t3tools/contracts/model";
import type {
  ServerProviderModel,
  ServerProviderSkill,
  ServerProviderSlashCommand,
} from "@t3tools/contracts/server";
import { unknownRecord } from "@t3tools/provider-acp/server/clientPolicy";
import { findModelConfigOption } from "@t3tools/provider-acp/server/runtimeModel";
import { flattenSelectChoices } from "@t3tools/provider-acp/server/sessionConfig";
import {
  COMPACT_SLASH_COMMAND,
  providerModelsFromSettings,
} from "@t3tools/provider-core/server/snapshotProbe";
import { createModelCapabilities } from "@t3tools/shared/model";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const MCODE_DEFAULT_MODEL_SLUG = "default";
export const MCODE_EFFORT_CONFIG_ID = "thinkingEffort";
export const MCODE_CONTEXT_WINDOW_CONFIG_ID = "contextWindow";
export const MCODE_PERMISSION_MODE_CONFIG_ID = "permissionMode";

const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  default: "Default",
  none: "None",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

const CONTEXT_WINDOW_HINT_DESCRIPTIONS: Readonly<Record<string, string>> = {
  higher_usage: "Higher usage with this context window.",
};

const McodeProviderListModelSchema = Schema.Struct({
  modelId: Schema.String,
  displayName: Schema.optional(Schema.NullOr(Schema.String)),
  selected: Schema.optional(Schema.Boolean),
  contextLimit: Schema.optional(Schema.NullOr(Schema.Number)),
  maxOutputTokens: Schema.optional(Schema.NullOr(Schema.Number)),
});

const McodeProviderListEntrySchema = Schema.Struct({
  providerId: Schema.String,
  name: Schema.String,
  kind: Schema.String,
  active: Schema.optional(Schema.Boolean),
  enabled: Schema.optional(Schema.Boolean),
  readOnly: Schema.optional(Schema.Boolean),
  hasApiKey: Schema.optional(Schema.Boolean),
  models: Schema.optional(Schema.Array(McodeProviderListModelSchema)),
});
export type McodeProviderListEntry = typeof McodeProviderListEntrySchema.Type;

const McodeProviderListJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    minimaxModelSource: Schema.optional(Schema.NullOr(Schema.String)),
    providers: Schema.Array(McodeProviderListEntrySchema),
  }),
);
const decodeMcodeProviderListJson = Schema.decodeUnknownOption(McodeProviderListJsonSchema);

const McodeModelMetaSchema = Schema.Struct({
  providerId: Schema.optional(Schema.String),
  modelId: Schema.optional(Schema.String),
  providerName: Schema.optional(Schema.String),
  variant: Schema.optional(Schema.String),
  contextLimit: Schema.optional(Schema.Number),
  contextWindowOptions: Schema.optional(Schema.Array(Schema.Number)),
  contextWindowOptionHints: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  thinking: Schema.optional(
    Schema.Struct({
      mode: Schema.optional(Schema.String),
      defaultEffort: Schema.optional(Schema.String),
      effortOptions: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
});
type McodeModelMeta = typeof McodeModelMetaSchema.Type;
const decodeMcodeModelMeta = Schema.decodeUnknownOption(McodeModelMetaSchema);

export interface ParsedMcodeProviderList {
  readonly minimaxModelSource: string | null;
  readonly providers: ReadonlyArray<McodeProviderListEntry>;
  readonly passiveModels: ReadonlyArray<ServerProviderModel>;
  readonly contextLimitsBySlug: ReadonlyMap<string, number>;
}

export interface ParsedMcodeLiveConfiguration {
  readonly currentModelId: string | undefined;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly contextLimitsBySlug: ReadonlyMap<string, number>;
  readonly catalogKey: string;
}

function nonEmpty(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function formatContextWindowLabel(tokens: number): string {
  if (tokens >= 1_000_000 && tokens % 1_000_000 === 0) {
    return `${tokens / 1_000_000}M`;
  }
  if (tokens >= 1_000 && tokens % 1_000 === 0) {
    return `${tokens / 1_000}K`;
  }
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K`;
  }
  return String(tokens);
}

function readMcodeModelMeta(meta: unknown): McodeModelMeta | undefined {
  const root = unknownRecord(meta);
  const raw = root?.["minimax-code/model"];
  if (raw === undefined) return undefined;
  return Option.getOrUndefined(decodeMcodeModelMeta(raw));
}

function buildEffortDescriptorFromMeta(meta: McodeModelMeta): ProviderOptionDescriptor | undefined {
  const rawEfforts = meta.thinking?.effortOptions ?? [];
  const seen = new Set<string>();
  const efforts: Array<string> = [];
  for (const effort of rawEfforts) {
    const trimmed = nonEmpty(effort);
    if (trimmed === undefined || seen.has(trimmed)) continue;
    seen.add(trimmed);
    efforts.push(trimmed);
  }
  if (efforts.length === 0) return undefined;
  const defaultEffort = nonEmpty(meta.thinking?.defaultEffort);
  const resolvedDefault =
    defaultEffort !== undefined && seen.has(defaultEffort) ? defaultEffort : efforts[0];
  return {
    id: MCODE_EFFORT_CONFIG_ID,
    label: "Thinking effort",
    type: "select",
    role: "reasoning",
    options: efforts.map((value) => ({
      id: value,
      label: EFFORT_LABELS[value] ?? value.charAt(0).toUpperCase() + value.slice(1),
      ...(value === resolvedDefault ? { isDefault: true } : {}),
    })),
    ...(resolvedDefault !== undefined ? { currentValue: resolvedDefault } : {}),
  };
}

function buildContextWindowDescriptorFromMeta(
  meta: McodeModelMeta,
): ProviderOptionDescriptor | undefined {
  const rawOptions = meta.contextWindowOptions ?? [];
  const seen = new Set<number>();
  const windows: Array<number> = [];
  for (const value of rawOptions) {
    if (!Number.isFinite(value) || value <= 0 || seen.has(value)) continue;
    seen.add(value);
    windows.push(Math.trunc(value));
  }
  if (windows.length < 2) return undefined;
  const defaultLimit =
    typeof meta.contextLimit === "number" && seen.has(meta.contextLimit)
      ? Math.trunc(meta.contextLimit)
      : windows[0];
  const hints = meta.contextWindowOptionHints ?? {};
  return {
    id: MCODE_CONTEXT_WINDOW_CONFIG_ID,
    label: "Context window",
    type: "select",
    options: windows.map((tokens) => {
      const id = String(tokens);
      const hint = hints[id];
      const description =
        hint !== undefined ? (CONTEXT_WINDOW_HINT_DESCRIPTIONS[hint] ?? nonEmpty(hint)) : undefined;
      return {
        id,
        label: formatContextWindowLabel(tokens),
        ...(description !== undefined ? { description } : {}),
        ...(tokens === defaultLimit ? { isDefault: true } : {}),
      };
    }),
    ...(defaultLimit !== undefined ? { currentValue: String(defaultLimit) } : {}),
  };
}

function descriptorFromSelectConfigOption(
  option: Extract<EffectAcpSchema.SessionConfigOption, { readonly type: "select" }>,
  input: { readonly id: string; readonly label: string; readonly role?: "reasoning" },
): ProviderOptionDescriptor | undefined {
  const choices = flattenSelectChoices(option.options);
  if (choices.length === 0) return undefined;
  if (input.id === MCODE_CONTEXT_WINDOW_CONFIG_ID && choices.length < 2) return undefined;
  const current = nonEmpty(option.currentValue);
  return {
    id: input.id,
    label: input.label,
    type: "select",
    ...(input.role !== undefined ? { role: input.role } : {}),
    options: choices.map((choice) => {
      const description = nonEmpty(choice.description);
      return {
        id: choice.value,
        label: nonEmpty(choice.name) ?? choice.value,
        ...(description !== undefined ? { description } : {}),
        ...(choice.value === current ? { isDefault: true } : {}),
      };
    }),
    ...(current !== undefined && choices.some((choice) => choice.value === current)
      ? { currentValue: current }
      : {}),
  };
}

function buildModelCapabilities(
  meta: McodeModelMeta | undefined,
  fallbackDescriptors: ReadonlyArray<ProviderOptionDescriptor>,
): ModelCapabilities {
  if (meta === undefined) {
    return fallbackDescriptors.length === 0
      ? EMPTY_CAPABILITIES
      : createModelCapabilities({ optionDescriptors: fallbackDescriptors });
  }
  const descriptors: Array<ProviderOptionDescriptor> = [];
  const effort = buildEffortDescriptorFromMeta(meta);
  if (effort !== undefined) descriptors.push(effort);
  const contextWindow = buildContextWindowDescriptorFromMeta(meta);
  if (contextWindow !== undefined) descriptors.push(contextWindow);
  return descriptors.length === 0
    ? EMPTY_CAPABILITIES
    : createModelCapabilities({ optionDescriptors: descriptors });
}

/**
 * Parses `mcode provider list --json` output into provider metadata and passively discoverable
 * custom-provider models without invoking ACP sessions or reading secrets.
 */
export function parseMcodeProviderListJson(stdout: string): ParsedMcodeProviderList | undefined {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return undefined;
  const decoded = Option.getOrUndefined(decodeMcodeProviderListJson(trimmed));
  if (decoded === undefined) return undefined;

  const passiveModels: Array<ServerProviderModel> = [];
  const contextLimitsBySlug = new Map<string, number>();
  const seenSlugs = new Set<string>();

  for (const provider of decoded.providers) {
    if (provider.enabled === false) continue;
    const providerId = nonEmpty(provider.providerId);
    if (providerId === undefined) continue;
    const subProvider = nonEmpty(provider.name) ?? providerId;

    for (const model of provider.models ?? []) {
      const modelId = nonEmpty(model.modelId);
      if (modelId === undefined) continue;
      const slug = `${providerId}/${modelId}`;
      if (seenSlugs.has(slug)) continue;
      seenSlugs.add(slug);

      if (typeof model.contextLimit === "number" && model.contextLimit > 0) {
        contextLimitsBySlug.set(slug, Math.trunc(model.contextLimit));
      }

      passiveModels.push({
        slug,
        name: nonEmpty(model.displayName) ?? modelId,
        subProvider,
        isCustom: false,
        supportsTextGeneration: false,
        capabilities: EMPTY_CAPABILITIES,
      });
    }
  }

  return {
    minimaxModelSource: nonEmpty(decoded.minimaxModelSource) ?? null,
    providers: decoded.providers,
    passiveModels,
    contextLimitsBySlug,
  };
}

/**
 * Extracts MiniMax Code's rich model catalog (including `subProvider` from
 * `_meta["minimax-code/model"].providerName`, `thinkingEffort`, and `contextWindow`)
 * from ACP `session/new`, `session/load`, or `config_option_update` payloads.
 */
export function parseMcodeLiveConfiguration(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
  modelState?: EffectAcpSchema.SessionModelState | null | undefined,
): ParsedMcodeLiveConfiguration | undefined {
  const options = configOptions ?? [];
  const modelOption = findModelConfigOption(options);
  const effortOption = options.find(
    (option): option is Extract<EffectAcpSchema.SessionConfigOption, { readonly type: "select" }> =>
      option.type === "select" &&
      (option.id === MCODE_EFFORT_CONFIG_ID || option.category === "thought_level"),
  );
  const contextWindowOption = options.find(
    (option): option is Extract<EffectAcpSchema.SessionConfigOption, { readonly type: "select" }> =>
      option.type === "select" && option.id === MCODE_CONTEXT_WINDOW_CONFIG_ID,
  );

  const fallbackCurrentDescriptors: Array<ProviderOptionDescriptor> = [];
  if (effortOption !== undefined) {
    const desc = descriptorFromSelectConfigOption(effortOption, {
      id: MCODE_EFFORT_CONFIG_ID,
      label: "Thinking effort",
      role: "reasoning",
    });
    if (desc !== undefined) fallbackCurrentDescriptors.push(desc);
  }
  if (contextWindowOption !== undefined) {
    const desc = descriptorFromSelectConfigOption(contextWindowOption, {
      id: MCODE_CONTEXT_WINDOW_CONFIG_ID,
      label: "Context window",
    });
    if (desc !== undefined) fallbackCurrentDescriptors.push(desc);
  }

  const currentModelId =
    nonEmpty(modelOption?.currentValue) ?? nonEmpty(modelState?.currentModelId);
  const models: Array<ServerProviderModel> = [];
  const contextLimitsBySlug = new Map<string, number>();
  const seenSlugs = new Set<string>();

  const pushEntry = (entry: {
    readonly slug: string;
    readonly name: string;
    readonly meta: unknown;
  }) => {
    const slug = nonEmpty(entry.slug);
    if (slug === undefined || seenSlugs.has(slug)) return;
    seenSlugs.add(slug);

    const meta = readMcodeModelMeta(entry.meta);
    const subProvider = nonEmpty(meta?.providerName) ?? nonEmpty(meta?.providerId);
    if (typeof meta?.contextLimit === "number" && meta.contextLimit > 0) {
      contextLimitsBySlug.set(slug, Math.trunc(meta.contextLimit));
    }

    const capabilities = buildModelCapabilities(
      meta,
      slug === currentModelId ? fallbackCurrentDescriptors : [],
    );

    models.push({
      slug,
      name: nonEmpty(entry.name) ?? slug,
      ...(subProvider !== undefined ? { subProvider } : {}),
      isCustom: false,
      supportsTextGeneration: false,
      capabilities,
    });
  };

  if (modelOption !== undefined) {
    for (const choice of flattenSelectChoices(modelOption.options)) {
      pushEntry({ slug: choice.value, name: choice.name, meta: choice._meta });
    }
  }
  if (models.length === 0 && modelState?.availableModels !== undefined) {
    for (const model of modelState.availableModels) {
      pushEntry({ slug: model.modelId, name: model.name, meta: model._meta });
    }
  }

  if (models.length === 0) return undefined;

  const catalogKey = JSON.stringify({
    currentModelId: currentModelId ?? null,
    models: models.map((model) => ({
      slug: model.slug,
      name: model.name,
      subProvider: model.subProvider ?? null,
      options: (model.capabilities?.optionDescriptors ?? []).map((descriptor) => ({
        id: descriptor.id,
        currentValue: descriptor.currentValue ?? null,
        choices:
          descriptor.type === "select" ? descriptor.options.map((choice) => choice.id) : null,
      })),
    })),
  });

  return {
    currentModelId,
    models,
    contextLimitsBySlug,
    catalogKey,
  };
}

/**
 * Merges the always-present `"default"` sentinel, live/refreshed ACP models, passively
 * discovered custom-provider models, and user-configured `customModels`.
 */
export function mergeMcodeProviderModels(input: {
  readonly liveModels?: ReadonlyArray<ServerProviderModel>;
  readonly passiveModels?: ReadonlyArray<ServerProviderModel>;
  readonly customModels: ReadonlyArray<CustomModelSetting>;
  readonly currentModelId?: string | undefined;
}): ReadonlyArray<ServerProviderModel> {
  const defaultModel: ServerProviderModel = {
    slug: MCODE_DEFAULT_MODEL_SLUG,
    name: "MiniMax Code default",
    ...(input.currentModelId ? { aliases: [input.currentModelId] } : {}),
    isCustom: false,
    isDefault: true,
    supportsTextGeneration: false,
    capabilities: EMPTY_CAPABILITIES,
  };

  const builtIn: Array<ServerProviderModel> = [defaultModel];
  const seen = new Set<string>([MCODE_DEFAULT_MODEL_SLUG]);

  for (const model of input.liveModels ?? []) {
    if (seen.has(model.slug)) continue;
    seen.add(model.slug);
    builtIn.push(model);
  }

  for (const model of input.passiveModels ?? []) {
    if (seen.has(model.slug)) continue;
    seen.add(model.slug);
    builtIn.push(model);
  }

  return providerModelsFromSettings(builtIn, input.customModels, EMPTY_CAPABILITIES).map((model) =>
    model.supportsTextGeneration === false ? model : { ...model, supportsTextGeneration: false },
  );
}

/**
 * Splits `available_commands_update` entries from `mcode acp` into slash commands and skills
 * while guaranteeing `/compact` remains available.
 */
export function partitionMcodeAvailableCommands(
  commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>,
): {
  readonly slashCommands: ReadonlyArray<ServerProviderSlashCommand>;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
} {
  const slashCommands: Array<ServerProviderSlashCommand> = [];
  const skills: Array<ServerProviderSkill> = [];
  const seenSlash = new Set<string>();
  const seenSkills = new Set<string>();

  for (const command of commands) {
    const rawName = nonEmpty(command.name);
    if (rawName === undefined) continue;
    const normalizedName = rawName.startsWith("/") ? rawName.slice(1) : rawName;
    if (normalizedName.length === 0) continue;
    const description = nonEmpty(command.description);
    const inputHint = nonEmpty(command.input?.hint);
    const meta = unknownRecord(command._meta);
    const hasSkillPrefix =
      description === "[Skill]" ||
      (description !== undefined && description.startsWith("[Skill] "));
    const isSkill =
      hasSkillPrefix || meta?.["minimax-code/kind"] === "skill" || meta?.kind === "skill";

    if (isSkill) {
      if (seenSkills.has(normalizedName)) continue;
      seenSkills.add(normalizedName);
      const skillDescription = hasSkillPrefix
        ? nonEmpty(description.slice("[Skill]".length))
        : description;
      const skillPath =
        nonEmpty(
          typeof meta?.["minimax-code/path"] === "string" ? meta["minimax-code/path"] : undefined,
        ) ??
        nonEmpty(typeof meta?.path === "string" ? meta.path : undefined) ??
        `acp://skill/${encodeURIComponent(normalizedName)}`;
      skills.push({
        name: normalizedName,
        path: skillPath,
        enabled: true,
        ...(skillDescription !== undefined ? { description: skillDescription } : {}),
      });
      continue;
    }

    if (seenSlash.has(normalizedName)) continue;
    seenSlash.add(normalizedName);
    slashCommands.push({
      name: normalizedName,
      ...(description !== undefined ? { description } : {}),
      ...(inputHint !== undefined ? { input: { hint: inputHint } } : {}),
    });
  }

  if (!seenSlash.has("compact")) {
    slashCommands.push(COMPACT_SLASH_COMMAND);
  }

  return { slashCommands, skills };
}
