import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";
import { AutoSwarmIcon } from "./AutoSwarmIcon";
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
      ? gt`AutoSwarm (${{ needsYou: counts.needsYou }} waiting, ${{ running: counts.running }} running)`
      : counts.needsYou > 0
        ? gt`AutoSwarm (${{ count: counts.needsYou }} waiting)`
        : counts.running > 0
          ? gt`AutoSwarm (${{ count: counts.running }} running)`
          : gt({ context: "sidebar utility button to open AutoSwarm observer" })`AutoSwarm`;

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
            <AutoSwarmIcon />
          </SidebarMenuButton>
        }
        label={label}
      />
      {badgeCount > 0 ? (
        <span
          aria-hidden
          data-testid="sidebar-autoswarm-badge"
          data-tone={counts.needsYou > 0 ? "warning" : "info"}
          className={cn(
            "pointer-events-none absolute top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-4xs font-semibold leading-none tabular-nums",
            counts.needsYou > 0
              ? "bg-warning text-warning-foreground"
              : "bg-info text-info-foreground",
          )}
        >
          {badgeLabel}
        </span>
      ) : null}
    </SidebarMenuItem>
  );
}

export function SidebarSwarmUtilityItem({ onOpen }: { readonly onOpen: () => void }) {
  const enabledEnvironmentIds = useAutoswarmEnabledEnvironmentIds();
  if (enabledEnvironmentIds.length === 0) return null;
  return <SidebarSwarmUtilityItemButton environmentIds={enabledEnvironmentIds} onOpen={onOpen} />;
}
