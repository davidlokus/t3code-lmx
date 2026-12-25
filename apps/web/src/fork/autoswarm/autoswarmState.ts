import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { useServerConfigs } from "~/state/entities";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { serverEnvironment } from "~/state/server";

export interface AutoswarmAggregateCounts {
  readonly needsYou: number;
  readonly running: number;
  readonly total: number;
  readonly hasActive: boolean;
}

const autoswarmCountsListAtom = environmentAtomList("web-autoswarm-counts-list", (environmentId) =>
  serverEnvironment.autoswarmCounts({ environmentId, input: {} }),
);

type AutoswarmCapableConfig = Pick<ServerConfig, "environment" | "settings">;

export function isAutoswarmServerCapable(
  config: AutoswarmCapableConfig | null | undefined,
): boolean {
  return config?.environment.capabilities.autoswarmObserver === true;
}

export function isAutoswarmServerEnabled(
  config: AutoswarmCapableConfig | null | undefined,
): boolean {
  return isAutoswarmServerCapable(config) && config?.settings.autoswarmObserver.enabled === true;
}

/** Connected environments whose server advertises `capabilities.autoswarmObserver` and has it enabled in Labs. */
export function useAutoswarmEnabledEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  const connectedIds = useConnectedEnvironmentIds();
  const configs = useServerConfigs();
  return connectedIds.filter((id) => isAutoswarmServerEnabled(configs.get(id)));
}

/** Aggregate live sidebar counts across all enabled environments without opening full snapshots. */
export function useAutoswarmAggregateCounts(
  environmentIds: ReadonlyArray<EnvironmentId>,
): AutoswarmAggregateCounts {
  const results = useAtomValue(autoswarmCountsListAtom(environmentIdsKey(environmentIds)));
  let needsYou = 0;
  let running = 0;
  let total = 0;
  for (const result of results) {
    const counts = AsyncResult.getOrElse(result, () => null);
    if (counts === null || !counts.enabled) continue;
    needsYou += counts.needsYou;
    running += counts.running;
    total += counts.total;
  }
  return {
    needsYou,
    running,
    total,
    hasActive: needsYou > 0 || running > 0,
  };
}
