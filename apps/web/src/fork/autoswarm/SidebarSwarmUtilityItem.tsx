import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { NetworkIcon } from "lucide-react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";
import { useAutoswarmAggregateCounts, useAutoswarmEnabledEnvironmentIds } from "./autoswarmState";

function SidebarSwarmUtilityItemButton({
  environmentIds,
  onOpen,
}: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const counts = useAutoswarmAggregateCounts(environmentIds);
  const badgeCount = counts.needsYou > 0 ? counts.needsYou : counts.running;
  const badgeLabel = badgeCount > 99 ? "99+" : String(badgeCount);

  const label =
    counts.needsYou > 0 && counts.running > 0
      ? gt("AutoSwarm ({needsYou} waiting, {running} running)", {
          needsYou: counts.needsYou,
          running: counts.running,
        })
      : counts.needsYou > 0
        ? gt("AutoSwarm ({count} waiting)", { count: counts.needsYou })
        : counts.running > 0
          ? gt("AutoSwarm ({count} running)", { count: counts.running })
          : gt("AutoSwarm", { $context: "sidebar utility button to open AutoSwarm observer" });

  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            data-testid="sidebar-autoswarm-button"
            onClick={onOpen}
            size="icon"
          >
            <span className="relative inline-flex items-center justify-center">
              <NetworkIcon aria-hidden />
              {badgeCount > 0 ? (
                <span
                  aria-hidden
                  data-testid="sidebar-autoswarm-badge"
                  data-tone={counts.needsYou > 0 ? "warning" : "info"}
                  className={cn(
                    "pointer-events-none absolute -top-1.5 -right-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-4xs font-semibold leading-none tabular-nums",
                    counts.needsYou > 0
                      ? "bg-warning text-warning-foreground"
                      : "bg-info text-info-foreground",
                  )}
                >
                  {badgeLabel}
                </span>
              ) : null}
            </span>
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}

export function SidebarSwarmUtilityItem({ onOpen }: { readonly onOpen: () => void }) {
  const enabledEnvironmentIds = useAutoswarmEnabledEnvironmentIds();
  if (enabledEnvironmentIds.length === 0) return null;
  return <SidebarSwarmUtilityItemButton environmentIds={enabledEnvironmentIds} onOpen={onOpen} />;
}
