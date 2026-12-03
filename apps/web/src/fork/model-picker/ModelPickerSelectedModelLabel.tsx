import { useGT } from "gt-react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "~/providerInstances";

/**
 * Names the selected model in the docked options column. The column belongs to that model, so it
 * never follows the Agent being browsed; the full instance and slug sit in the tooltip and the
 * accessible text, where two routes with one name stay apart.
 */
export function ModelPickerSelectedModelLabel(props: {
  readonly label: string;
  readonly entry: ProviderInstanceEntry | null;
  readonly slug: string | null;
  readonly showInstanceBadge: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const identity = [props.label, props.entry?.displayName, props.slug]
    .filter((part): part is string => Boolean(part))
    .join(", ");
  return (
    <SharedTooltipTrigger
      render={
        <span
          data-model-picker-selected-model="true"
          className={cn(
            "flex min-w-0 items-center gap-1 text-muted-foreground text-xs",
            props.className,
          )}
        />
      }
      label={identity}
    >
      <span className="sr-only">{gt`Selected model: ${{ model: identity }}`}</span>
      {props.entry ? (
        <ProviderInstanceIcon
          driverKind={props.entry.driverKind}
          displayName={props.entry.displayName}
          accentColor={props.entry.accentColor}
          acpRegistryAgentId={props.entry.acpRegistryAgentId}
          acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
          showBadge={props.showInstanceBadge}
          className="size-3.5"
          iconClassName="size-3.5"
          indicatorBackground="var(--popover)"
          badgeClassName="right-[-0.125rem] bottom-[-0.125rem] h-2.5 min-w-2.5 px-0.5 text-5xs"
        />
      ) : null}
      <span aria-hidden="true" className="min-w-0 truncate">
        {props.label}
      </span>
    </SharedTooltipTrigger>
  );
}
