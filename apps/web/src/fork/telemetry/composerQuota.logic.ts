import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { remainingPercent, type LimitPoolWindow } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";

import {
  nextPoolReset,
  resolveThreadDetailsLimits,
  type ThreadDetailsLimits,
} from "~/components/chat/ThreadDetailsUsage.logic";
import { resolveOmpThreadHudLimits } from "~/fork/hud/hudMetrics.logic";

export type ComposerQuotaTone = "normal" | "warning" | "error";
export type ComposerQuotaWindowKey = "5h" | "session" | "weekly" | "monthly" | "other";

export interface ComposerQuotaRow {
  readonly id: string;
  readonly windowKey: ComposerQuotaWindowKey;
  /** The provider's own label, shown for windows without a canonical name. */
  readonly label: string;
  readonly remainingPercent: number;
  readonly tone: ComposerQuotaTone;
  readonly resetsAtMs: number | null;
}

export interface ComposerQuotaGroup {
  readonly key: string;
  readonly label: string;
  readonly isActive: boolean;
  readonly rows: readonly ComposerQuotaRow[];
}

export type ComposerQuotaTrigger =
  | {
      readonly mode: "dual";
      readonly fiveHPercent: number;
      readonly weeklyPercent: number;
      readonly tone: ComposerQuotaTone;
    }
  | {
      readonly mode: "single";
      readonly percent: number;
      readonly windowKey: ComposerQuotaWindowKey;
      readonly windowLabel: string;
      readonly tone: ComposerQuotaTone;
    };

export interface ComposerQuotaState {
  readonly groups: readonly ComposerQuotaGroup[];
  readonly trigger: ComposerQuotaTrigger;
  /** Pooled from limit sources, so a refresh must reread them rather than only the instance. */
  readonly fromPool: boolean;
}

const WINDOW_ORDER: Record<ComposerQuotaWindowKey, number> = {
  "5h": 0,
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

const SESSION_MINS = 5 * 60;

type Resolve = Parameters<typeof formatDuration>[1];

// Model family names, which stay English in every language.
const ANTIGRAVITY_POOLS: Record<string, { readonly label: string; readonly order: number }> = {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- model family name
  gemini: { label: "Gemini", order: 0 },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- model family name
  argon: { label: "Argon", order: 1 },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- model family names
  "claude-gpt": { label: "Claude/GPT", order: 2 },
};

const TONE_RANK: Record<ComposerQuotaTone, number> = { normal: 0, warning: 1, error: 2 };

export function composerQuotaTone(remaining: number): ComposerQuotaTone {
  if (remaining < 10) return "error";
  if (remaining < 25) return "warning";
  return "normal";
}

/** A compact countdown such as `3h 42m` or `4d 19h`; null once the reset has passed. */
export function formatComposerQuotaReset(
  resetsAtMs: number | null,
  nowMs: number,
  resolve?: Resolve,
): string | null {
  if (resetsAtMs === null || !Number.isFinite(resetsAtMs) || resetsAtMs <= nowMs) return null;
  return formatDuration(resetsAtMs - nowMs, resolve);
}

function windowKey(
  kind: ServerProviderUsageWindow["kind"],
  windowDurationMins: number | undefined,
  antigravity: boolean,
): ComposerQuotaWindowKey {
  if (kind === "session") {
    return antigravity || windowDurationMins === SESSION_MINS ? "5h" : "session";
  }
  return kind;
}

function parseResetsAt(resetsAt: string | undefined): number | null {
  if (!resetsAt) return null;
  const parsed = Date.parse(resetsAt);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function instanceRow(window: ServerProviderUsageWindow, antigravity: boolean): ComposerQuotaRow {
  const remaining = remainingPercent(window);
  return {
    id: window.id,
    windowKey: windowKey(window.kind, window.windowDurationMins, antigravity),
    label: window.label,
    remainingPercent: remaining,
    tone: composerQuotaTone(remaining),
    resetsAtMs: parseResetsAt(window.resetsAt),
  };
}

function poolRow(window: LimitPoolWindow, nowMs: number): ComposerQuotaRow {
  const remaining = Math.round(Math.max(0, Math.min(100, window.remainingPercent)));
  return {
    id: window.id,
    windowKey: windowKey(window.kind, window.members[0]?.window.windowDurationMins, false),
    label: window.label,
    remainingPercent: remaining,
    tone: composerQuotaTone(remaining),
    resetsAtMs: nextPoolReset(window, nowMs)?.at ?? null,
  };
}

function sortRows(rows: readonly ComposerQuotaRow[]): readonly ComposerQuotaRow[] {
  return rows.toSorted(
    (left, right) =>
      WINDOW_ORDER[left.windowKey] - WINDOW_ORDER[right.windowKey] ||
      left.id.localeCompare(right.id),
  );
}

function usableLimits(
  limits: ServerProviderUsageLimits | undefined,
): limits is ServerProviderUsageLimits {
  // A failed read keeps its last good windows, so only missing access or no plan hides them.
  return (
    limits !== undefined &&
    limits.needsUsageAccess !== true &&
    limits.unavailable?.reason !== "unsupported" &&
    limits.windows.length > 0
  );
}

function appliesToModel(window: ServerProviderUsageWindow, model: string | null): boolean {
  if (window.modelIds === undefined || window.modelIds.length === 0) return true;
  return model !== null && window.modelIds.includes(model);
}

function antigravityPoolKey(window: ServerProviderUsageWindow): string {
  const id = window.id.toLowerCase();
  if (id.includes("argon")) return "argon";
  if (id.startsWith("gemini")) return "gemini";
  if (id.startsWith("3p") || /claude|gpt/.test(id)) return "claude-gpt";
  return `scope:${(window.scopeLabel ?? window.label).trim().toLowerCase()}`;
}

function antigravityPoolLabel(key: string, window: ServerProviderUsageWindow): string {
  const known = ANTIGRAVITY_POOLS[key];
  if (known) return known.label;
  const scope = window.scopeLabel?.replace(/\s+models?$/i, "").trim();
  return scope || window.label;
}

function antigravityModelPool(model: string | null, pools: ReadonlySet<string>): string | null {
  const base = model?.slice(model.lastIndexOf("/") + 1).toLowerCase() ?? "";
  if (!base) return null;
  if (base.includes("argon") && pools.has("argon")) return "argon";
  if (base.startsWith("gemini")) return "gemini";
  if (/^(claude|gpt|o\d)/.test(base)) return "claude-gpt";
  return null;
}

function antigravityGroups(
  limits: ServerProviderUsageLimits,
  model: string | null,
): readonly ComposerQuotaGroup[] {
  const pools = new Map<
    string,
    { label: string; windows: ServerProviderUsageWindow[]; order: number }
  >();
  for (const window of limits.windows) {
    if (!appliesToModel(window, model)) continue;
    const key = antigravityPoolKey(window);
    const pool = pools.get(key);
    if (pool) {
      pool.windows.push(window);
    } else {
      pools.set(key, {
        label: antigravityPoolLabel(key, window),
        windows: [window],
        order: ANTIGRAVITY_POOLS[key]?.order ?? 3,
      });
    }
  }
  const active = antigravityModelPool(model, new Set(pools.keys()));
  return [...pools.entries()]
    .toSorted(
      ([leftKey, left], [rightKey, right]) =>
        left.order - right.order || leftKey.localeCompare(rightKey),
    )
    .map(([key, pool]) => ({
      key,
      label: pool.label,
      isActive: key === active,
      rows: sortRows(pool.windows.map((window) => instanceRow(window, true))),
    }));
}

function singleGroup(
  provider: ServerProvider,
  limits: ThreadDetailsLimits,
  model: string | null,
  nowMs: number,
): readonly ComposerQuotaGroup[] {
  const rows =
    limits.kind === "pool"
      ? limits.windows.map((window) => poolRow(window, nowMs))
      : usableLimits(limits.limits)
        ? limits.limits.windows
            .filter((window) => appliesToModel(window, model))
            .map((window) => instanceRow(window, false))
        : [];
  if (rows.length === 0) return [];
  return [
    {
      key: "provider",
      label: provider.displayName ?? provider.driver,
      isActive: true,
      rows: sortRows(rows),
    },
  ];
}

function worstTone(left: ComposerQuotaTone, right: ComposerQuotaTone): ComposerQuotaTone {
  return TONE_RANK[left] >= TONE_RANK[right] ? left : right;
}

function deriveTrigger(group: ComposerQuotaGroup): ComposerQuotaTrigger | null {
  const short = group.rows.find((row) => row.windowKey === "5h" || row.windowKey === "session");
  const weekly = group.rows.find((row) => row.windowKey === "weekly");
  if (short && weekly) {
    return {
      mode: "dual",
      fiveHPercent: short.remainingPercent,
      weeklyPercent: weekly.remainingPercent,
      tone: worstTone(short.tone, weekly.tone),
    };
  }
  const only = group.rows[0];
  if (!only) return null;
  return {
    mode: "single",
    percent: only.remainingPercent,
    windowKey: only.windowKey,
    windowLabel: only.label,
    tone: only.tone,
  };
}

/** Quota pools for the composer's provider, with the pool its model draws from marked active. */
export function resolveComposerQuota(input: {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null | undefined;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly nowMs: number;
}): ComposerQuotaState | null {
  const { providerInstanceId, providers, sources, nowMs } = input;
  const model = input.model?.trim() || null;
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider) return null;

  let groups: readonly ComposerQuotaGroup[];
  let fromPool = false;
  if (provider.driver === "antigravity" && usableLimits(provider.usageLimits)) {
    groups = antigravityGroups(provider.usageLimits, model);
  } else {
    const resolved =
      provider.driver === "omp"
        ? resolveOmpThreadHudLimits({ provider, model, providers, sources, nowMs })
        : resolveThreadDetailsLimits(provider.instanceId, model, providers, sources, nowMs);
    if (resolved === null) return null;
    fromPool = resolved.kind === "pool";
    groups =
      provider.driver === "antigravity" && resolved.kind === "instance"
        ? usableLimits(resolved.limits)
          ? antigravityGroups(resolved.limits, model)
          : []
        : singleGroup(provider, resolved, model, nowMs);
  }
  groups = groups.filter((group) => group.rows.length > 0);
  const triggerGroup = groups.find((group) => group.isActive) ?? groups[0];
  const trigger = triggerGroup ? deriveTrigger(triggerGroup) : null;
  return trigger ? { groups, trigger, fromPool } : null;
}
