import {
  type ModelCapabilities,
  type ProviderOptionChoice,
  type ProviderOptionDescriptor,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Predicate from "effect/Predicate";

const THINKING_LEVELS = [
  "off",
  "auto",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export const OMP_THINKING_LEVELS: ReadonlySet<string> = new Set(THINKING_LEVELS);

type OmpThinkingLevel = (typeof THINKING_LEVELS)[number];

const LABELS: Record<OmpThinkingLevel, string> = {
  off: "Off",
  auto: "Auto",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

const OMP_SERVICE_TIER_PROVIDERS: ReadonlySet<string> = new Set(["openai", "openai-codex"]);
export const OMP_STANDARD_SERVICE_TIER = "default";
const OMP_SELECTABLE_SERVICE_TIERS = ["default", "priority", "ultrafast"] as const;
export type OmpSelectableServiceTier = (typeof OMP_SELECTABLE_SERVICE_TIERS)[number];

const OMP_SERVICE_TIER_LABELS: Record<OmpSelectableServiceTier, string> = {
  default: "Standard",
  priority: "Fast",
  ultrafast: "Ultrafast",
};

export const EMPTY_OMP_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [],
});

const isOmpThinkingLevel = (value: unknown): value is OmpThinkingLevel =>
  typeof value === "string" && OMP_THINKING_LEVELS.has(value);

export const isOmpSelectableServiceTier = (value: unknown): value is OmpSelectableServiceTier =>
  typeof value === "string" && OMP_SELECTABLE_SERVICE_TIERS.some((tier) => tier === value);

export function isOmpServiceTierModelSlug(slug: string): boolean {
  const slash = slug.indexOf("/");
  return slash > 0 && OMP_SERVICE_TIER_PROVIDERS.has(slug.slice(0, slash));
}

const field = (input: unknown, key: string): unknown =>
  Predicate.isObject(input) ? input[key] : undefined;

function thinkingDescriptor(
  model: unknown,
  currentThinkingLevel: unknown,
): ProviderOptionDescriptor | undefined {
  if (field(model, "reasoning") !== true) return undefined;
  const thinking = field(model, "thinking");
  const efforts = Array.isArray(thinking) ? thinking : field(thinking, "efforts");
  if (!Array.isArray(efforts)) return undefined;
  const supported = new Set<OmpThinkingLevel>(["off", "auto"]);
  for (const level of efforts) {
    if (isOmpThinkingLevel(level)) supported.add(level);
  }
  const levels = THINKING_LEVELS.filter((level) => supported.has(level));
  const defaultLevel = levels.find((level) => level === currentThinkingLevel);
  return {
    id: "thinking",
    label: "Thinking",
    type: "select",
    options: levels.map((level): ProviderOptionChoice => ({
      id: level,
      label: LABELS[level],
      ...(level === defaultLevel ? { isDefault: true } : {}),
    })),
  };
}

// `omp models --json` omits `serviceTiers`, so openai / openai-codex advertise Standard/Fast/Ultrafast
// unless the model payload carries an explicit `serviceTiers` allowlist.
function serviceTierDescriptor(
  model: unknown,
  configuredServiceTier: unknown,
): ProviderOptionDescriptor | undefined {
  const provider = field(model, "provider");
  if (typeof provider !== "string" || !OMP_SERVICE_TIER_PROVIDERS.has(provider)) return undefined;
  const advertised = field(model, "serviceTiers");
  const allowed = Array.isArray(advertised)
    ? new Set(advertised.filter((value): value is string => typeof value === "string"))
    : undefined;
  const tiers = OMP_SELECTABLE_SERVICE_TIERS.filter(
    (tier) => tier === OMP_STANDARD_SERVICE_TIER || allowed === undefined || allowed.has(tier),
  );
  if (tiers.length <= 1) return undefined;
  const defaultTier =
    isOmpSelectableServiceTier(configuredServiceTier) && tiers.includes(configuredServiceTier)
      ? configuredServiceTier
      : OMP_STANDARD_SERVICE_TIER;
  return {
    id: "serviceTier",
    label: "Service Tier",
    type: "select",
    options: tiers.map((tier): ProviderOptionChoice => ({
      id: tier,
      label: OMP_SERVICE_TIER_LABELS[tier],
      ...(tier === defaultTier ? { isDefault: true } : {}),
    })),
    currentValue: defaultTier,
  };
}

// Native RPC wraps efforts in an object; `omp models --json` returns the array directly.
export function ompModelCapabilities(
  model: unknown,
  currentThinkingLevel: unknown,
  configuredServiceTier?: unknown,
): ModelCapabilities {
  const optionDescriptors = [
    thinkingDescriptor(model, currentThinkingLevel),
    serviceTierDescriptor(model, configuredServiceTier),
  ].filter(Predicate.isNotUndefined);
  return optionDescriptors.length === 0
    ? EMPTY_OMP_MODEL_CAPABILITIES
    : createModelCapabilities({ optionDescriptors });
}
