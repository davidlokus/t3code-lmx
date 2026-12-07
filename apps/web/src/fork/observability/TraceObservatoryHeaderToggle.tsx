import { ChartNoAxesGanttIcon } from "lucide-react";
import { useGT } from "gt-react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle } from "~/components/ui/toggle";

import { useTraceObservatoryStore } from "./traceObservatoryStore";

export function TraceObservatoryHeaderToggle(props: { readonly threadKey: string }) {
  const gt = useGT();
  const isOpen = useTraceObservatoryStore((state) => state.openThreadKey === props.threadKey);
  const toggle = useTraceObservatoryStore((state) => state.toggle);
  const label = gt({ context: "header button tooltip" })`Toggle run trace`;

  return (
    <SharedTooltipTrigger render={<span className="flex shrink-0" />} label={label} side="bottom">
      <Toggle
        className="shrink-0 [-webkit-app-region:no-drag]"
        pressed={isOpen}
        onPressedChange={() => toggle(props.threadKey)}
        aria-label={label}
        data-testid="trace-observatory-header-toggle"
        variant="ghost"
        size="sm"
      >
        <ChartNoAxesGanttIcon className="size-4" />
      </Toggle>
    </SharedTooltipTrigger>
  );
}
