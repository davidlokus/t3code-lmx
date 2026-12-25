import type {
  ProviderUsageLimitsUpdate,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { planUsageWindows } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

const WINDOW_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

export function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

function sortWindows(
  windows: Iterable<ServerProviderUsageWindow>,
): ReadonlyArray<ServerProviderUsageWindow> {
  return [...windows].toSorted(
    (left, right) =>
      WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind] ||
      left.id.localeCompare(right.id),
  );
}

export function makeUsageLimits(input: {
  readonly checkedAt: string;
  readonly windows: Iterable<ServerProviderUsageWindow>;
  // fork: Complete streamed reports may carry optional account-level metadata.
  readonly subscriptionExpiresAt?: ServerProviderUsageLimits["subscriptionExpiresAt"];
  readonly planTier?: ServerProviderUsageLimits["planTier"];
  readonly balances?: ServerProviderUsageLimits["balances"];
  readonly serviceNotice?: ServerProviderUsageLimits["serviceNotice"];
}): ServerProviderUsageLimits {
  return {
    checkedAt: input.checkedAt,
    windows: sortWindows(input.windows),
    ...(input.subscriptionExpiresAt === undefined
      ? {}
      : { subscriptionExpiresAt: input.subscriptionExpiresAt }),
    ...(input.planTier === undefined ? {} : { planTier: input.planTier }),
    ...(input.balances === undefined ? {} : { balances: input.balances }),
    ...(input.serviceNotice === undefined ? {} : { serviceNotice: input.serviceNotice }),
  };
}

export function makeUnavailableUsageLimits(input: {
  readonly checkedAt: string;
  readonly reason: "unsupported" | "probeFailed";
  readonly message?: string;
}): ServerProviderUsageLimits {
  return {
    checkedAt: input.checkedAt,
    windows: [],
    unavailable: {
      reason: input.reason,
      ...(input.message ? { message: input.message } : {}),
    },
  };
}

// A token tick advances the display timestamp for the whole snapshot. Keep
// the actual probe and window times server-side, including across metadata refreshes.
const probes = new WeakMap<
  ServerProviderUsageLimits["windows"],
  ServerProviderUsageLimits | null
>();
const updateTimes = new WeakMap<ServerProviderUsageWindow, string>();
// A usage or health check can omit the workspace id. Its windows are fresh, but
// the retained id still dates from the last probe that supplied it.
const retainedWorkspaceTime = new WeakMap<ServerProviderUsageLimits["windows"], string>();
// A fallback credential can report its own limits after a workspace confirmed no budgets.
export const workspaceUsage = new WeakMap<ServerProviderUsageLimits, ServerProviderUsageLimits>();

export type UsageReport = ServerProvider & { readonly partial?: boolean };

// A probe can confirm a streamed refill without changing any displayed field.
export function usageProbeTime(provider: ServerProvider, field: "usage" | "workspace" = "usage") {
  const limits = provider.usageLimits;
  if (!limits) return;
  const original = probes.get(limits.windows);
  const probe = original === undefined ? limits : original;
  if (!probe) return;
  return field === "workspace"
    ? (retainedWorkspaceTime.get(probe.windows) ?? probe.checkedAt)
    : probe.checkedAt;
}

export function usageReports(provider: ServerProvider): UsageReport[] {
  const limits = provider.usageLimits;
  if (!limits) return [provider];
  const probe = probes.get(limits.windows);
  if (probe === undefined) return [provider];
  const reports: UsageReport[] = probe ? [{ ...provider, usageLimits: probe }] : [];
  for (const [checkedAt, windows] of Map.groupBy(
    planUsageWindows(provider.driver, limits.windows),
    (w) => updateTimes.get(w),
  )) {
    if (checkedAt && (!probe || checkedAt > probe.checkedAt))
      reports.push({ ...provider, partial: true, usageLimits: { checkedAt, windows } });
  }
  return reports;
}

export function applyUsageLimitsUpdate(input: {
  readonly previous: ServerProviderUsageLimits | undefined;
  readonly update: ProviderUsageLimitsUpdate;
  readonly checkedAt: string;
}): ServerProviderUsageLimits | undefined {
  const { previous, update, checkedAt } = input;
  const { subscriptionExpiresAt, planTier, balances, serviceNotice } = update;
  // fork: Sparse account metadata can update independently of the windows.
  const metadataChanged =
    (subscriptionExpiresAt !== undefined &&
      subscriptionExpiresAt !== previous?.subscriptionExpiresAt) ||
    (planTier !== undefined && planTier !== previous?.planTier) ||
    (balances !== undefined && balances !== previous?.balances) ||
    (serviceNotice !== undefined &&
      (serviceNotice.message !== previous?.serviceNotice?.message ||
        serviceNotice.severity !== previous?.serviceNotice?.severity));
  if (
    previous?.unavailable?.reason === "unsupported" ||
    (update.windows.length === 0 && !metadataChanged)
  ) {
    return previous;
  }
  const merged = new Map(previous?.windows.map((window) => [window.id, window] as const));
  // Codex repeats unchanged limits on token ticks; avoid allocating snapshots for no-ops.
  let changed = false;
  for (const window of update.windows) {
    const existing = merged.get(window.id);
    const normalized: ServerProviderUsageWindow = {
      ...window,
      usedPercent: clampPercent(window.usedPercent),
    };
    // fork: Inherit omitted clock/quantity fields only when kind, duration, unit, capacity,
    // scope, and category are compatible so sparse updates never relabel quantities or borrow
    // clocks from a different plan cadence.
    const next = mergeCompatibleWindowMetadata(normalized, existing, {
      allowAmountsOnPercentDelta: true,
    });
    if (existing === undefined || !usageWindowEquals(existing, next)) {
      updateTimes.set(next, checkedAt);
      merged.set(window.id, next);
      changed = true;
    }
  }
  if (!changed && !metadataChanged && previous !== undefined) {
    return previous;
  }
  const windows =
    !changed && previous !== undefined ? previous.windows : sortWindows(merged.values());
  const unavailable =
    previous === undefined ? { reason: "probeFailed" as const } : previous.unavailable;
  if (windows !== previous?.windows) {
    const probe = previous && probes.get(previous.windows);
    probes.set(windows, probe === undefined ? (previous ?? null) : probe);
  }
  return {
    ...previous,
    checkedAt,
    windows,
    ...(unavailable !== undefined ? { unavailable } : {}),
    ...(subscriptionExpiresAt === undefined ? {} : { subscriptionExpiresAt }),
    ...(planTier === undefined ? {} : { planTier }),
    ...(balances === undefined ? {} : { balances }),
    ...(serviceNotice === undefined ? {} : { serviceNotice }),
  };
}

function usageWindowEquals(a: ServerProviderUsageWindow, b: ServerProviderUsageWindow): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.label === b.label &&
    a.usedPercent === b.usedPercent &&
    a.overageAllowed === b.overageAllowed &&
    (a.modelIds === b.modelIds ||
      (a.modelIds !== undefined &&
        b.modelIds !== undefined &&
        a.modelIds.length === b.modelIds.length &&
        a.modelIds.every((id, index) => id === b.modelIds?.[index]))) &&
    (a.providerIds === b.providerIds ||
      (a.providerIds !== undefined &&
        b.providerIds !== undefined &&
        a.providerIds.length === b.providerIds.length &&
        a.providerIds.every((id, index) => id === b.providerIds?.[index]))) &&
    a.resetsAt === b.resetsAt &&
    a.windowDurationMins === b.windowDurationMins &&
    // fork: Rich metadata can change even when the usage percentage does not.
    a.usedAmount === b.usedAmount &&
    a.limitAmount === b.limitAmount &&
    a.remainingAmount === b.remainingAmount &&
    a.unit === b.unit &&
    a.category === b.category &&
    a.scopeLabel === b.scopeLabel
  );
}

function mergeCompatibleWindowMetadata(
  newer: ServerProviderUsageWindow,
  fallback: ServerProviderUsageWindow | undefined,
  options?: { readonly allowAmountsOnPercentDelta?: boolean },
): ServerProviderUsageWindow {
  if (!fallback) return newer;
  const durationCompatible =
    newer.windowDurationMins === undefined ||
    fallback.windowDurationMins === undefined ||
    newer.windowDurationMins === fallback.windowDurationMins;
  // fork: Codex reuses `primary` across 5-hour and monthly plans; reject clock/quantity carryover
  // when window kind or duration disagree.
  const clockCompatible = newer.kind === fallback.kind && durationCompatible;
  if (!clockCompatible) return newer;

  const newerHasAmounts =
    newer.usedAmount !== undefined ||
    newer.limitAmount !== undefined ||
    newer.remainingAmount !== undefined;
  // Never stitch a currency/unit from one partial report onto unitless amounts from another.
  const unitBundleCompatible =
    newer.unit === fallback.unit ||
    (newer.unit === undefined && fallback.unit !== undefined && !newerHasAmounts);
  const limitCompatible =
    newer.limitAmount === undefined ||
    fallback.limitAmount === undefined ||
    newer.limitAmount === fallback.limitAmount;
  const scopeCompatible =
    newer.scopeLabel === undefined ||
    fallback.scopeLabel === undefined ||
    newer.scopeLabel === fallback.scopeLabel;
  const categoryCompatible =
    newer.category === undefined ||
    fallback.category === undefined ||
    newer.category === fallback.category;
  const quantityCompatible =
    unitBundleCompatible && limitCompatible && scopeCompatible && categoryCompatible;
  const inheritAmounts =
    quantityCompatible &&
    (options?.allowAmountsOnPercentDelta === true || newer.usedPercent === fallback.usedPercent);
  return {
    ...newer,
    ...(newer.resetsAt === undefined && fallback.resetsAt !== undefined
      ? { resetsAt: fallback.resetsAt }
      : {}),
    ...(newer.windowDurationMins === undefined && fallback.windowDurationMins !== undefined
      ? { windowDurationMins: fallback.windowDurationMins }
      : {}),
    ...(newer.category === undefined && fallback.category !== undefined
      ? { category: fallback.category }
      : {}),
    ...(newer.scopeLabel === undefined && fallback.scopeLabel !== undefined
      ? { scopeLabel: fallback.scopeLabel }
      : {}),
    ...(quantityCompatible && newer.limitAmount === undefined && fallback.limitAmount !== undefined
      ? { limitAmount: fallback.limitAmount }
      : {}),
    ...(quantityCompatible && newer.unit === undefined && fallback.unit !== undefined
      ? { unit: fallback.unit }
      : {}),
    ...(inheritAmounts && newer.usedAmount === undefined && fallback.usedAmount !== undefined
      ? { usedAmount: fallback.usedAmount }
      : {}),
    ...(inheritAmounts &&
    newer.remainingAmount === undefined &&
    fallback.remainingAmount !== undefined
      ? { remainingAmount: fallback.remainingAmount }
      : {}),
  };
}

export function resolveUsageLimitsAfterProbe(input: {
  readonly published: ServerProviderUsageLimits | undefined;
  readonly probed: ServerProviderUsageLimits | undefined;
  readonly retainedWorkspace?: ServerProvider | undefined;
}): ServerProviderUsageLimits | undefined {
  const { published, probed, retainedWorkspace } = input;
  if (probed && retainedWorkspace?.auth.workspaceId) {
    retainedWorkspaceTime.set(
      probed.windows,
      usageProbeTime(retainedWorkspace, "workspace") ?? retainedWorkspace.checkedAt,
    );
  }
  if (!published) return probed;
  const previous = probes.get(published.windows);
  if (
    published.unavailable &&
    (published.unavailable.reason !== "probeFailed" || previous === undefined)
  )
    return probed;
  if (probed?.unavailable?.reason === "probeFailed") return published;
  if (
    probed &&
    !probed.unavailable &&
    !probed.needsUsageAccess &&
    Date.parse(published.checkedAt) > Date.parse(probed.checkedAt)
  ) {
    // fork: Newer streamed account metadata (including explicit clears like `balances: []`) wins;
    // only omitted fields fall back to the older probe.
    const accountMetadataOverrides = {
      ...(published.subscriptionExpiresAt !== undefined
        ? { subscriptionExpiresAt: published.subscriptionExpiresAt }
        : {}),
      ...(published.planTier !== undefined ? { planTier: published.planTier } : {}),
      ...(published.balances !== undefined ? { balances: published.balances } : {}),
      ...(published.serviceNotice !== undefined ? { serviceNotice: published.serviceNotice } : {}),
    };
    const probedById = new Map(probed.windows.map((window) => [window.id, window] as const));
    // A tick during a probe only supersedes the windows it updated.
    if (
      previous !== undefined &&
      (!previous || previous.unavailable || previous.checkedAt < probed.checkedAt)
    ) {
      const merged = new Map(probed.windows.map((window) => [window.id, window]));
      for (const window of published.windows) {
        const updatedAt = updateTimes.get(window);
        if ((updatedAt ?? "") > probed.checkedAt) {
          const next = mergeCompatibleWindowMetadata(window, probedById.get(window.id));
          if (updatedAt !== undefined) updateTimes.set(next, updatedAt);
          merged.set(window.id, next);
        }
      }
      const windows = sortWindows(merged.values());
      probes.set(windows, probed);
      return {
        ...probed,
        ...accountMetadataOverrides,
        checkedAt: published.checkedAt,
        windows,
      };
    }
    return {
      ...probed,
      ...accountMetadataOverrides,
      checkedAt: published.checkedAt,
      windows: published.windows.map((window) =>
        mergeCompatibleWindowMetadata(window, probedById.get(window.id)),
      ),
    };
  }
  return probed;
}

/** What a provider reports when its limits need the user's usage access first. */
const needsUsageAccessLimits: Effect.Effect<ServerProviderUsageLimits> = Effect.map(
  DateTime.now,
  (now) => ({ checkedAt: DateTime.formatIso(now), windows: [], needsUsageAccess: true }),
);

/** Runs a limits read that opens the provider's own sign-in files only once the user allows usage access. */
export const withUsageAccess = <E, R>(
  usageAccess: Effect.Effect<boolean>,
  read: Effect.Effect<ServerProviderUsageLimits, E, R>,
): Effect.Effect<ServerProviderUsageLimits, E, R> =>
  Effect.flatMap(usageAccess, (allowed) => (allowed ? read : needsUsageAccessLimits));
