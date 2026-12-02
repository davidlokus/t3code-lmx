import { ChevronRightIcon } from "lucide-react";
import { msg, useGT, useMessages } from "gt-react";

import { cn } from "~/lib/utils";
import { Switch } from "~/components/ui/switch";
import type { MessageResolver } from "~/i18n/messages";

import type { ModelSourceDescriptor, ModelSourceSummary } from "./providerSettingsUx.logic";

export function modelSourceLabel(source: ModelSourceDescriptor, resolve: MessageResolver): string {
  switch (source.kind) {
    case "default":
      return resolve(msg("Default", { $context: "group of provider default model aliases" }));
    case "custom":
      return resolve(msg("Custom", { $context: "group of user-added models" }));
    case "other":
      return resolve(msg("Other", { $context: "group of models without a source" }));
    case "provider":
      return source.rawLabel ?? source.key;
  }
}

export function ProviderModelSourceGroupHeader({
  group,
  expanded,
  canWritePreferences,
  onToggleExpanded,
  onToggleGroup,
}: {
  readonly group: ModelSourceSummary;
  readonly expanded: boolean;
  readonly canWritePreferences: boolean;
  readonly onToggleExpanded: () => void;
  readonly onToggleGroup: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const label = modelSourceLabel(group.source, m);
  return (
    <div
      data-model-source={group.source.key}
      className="flex h-7 items-center gap-2 rounded-md px-2 hover:bg-muted/30"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggleExpanded}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            expanded && "rotate-90",
          )}
        />
        <span
          className={cn(
            "truncate text-xs font-medium text-foreground",
            group.source.kind === "provider" && "font-mono",
          )}
        >
          {label}
        </span>
        <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
          {group.enabledCount}/{group.totalCount}
        </span>
      </button>
      {group.builtInSlugs.length > 0 ? (
        <Switch
          size="sm"
          checked={!group.allBuiltInHidden}
          disabled={!canWritePreferences}
          onCheckedChange={onToggleGroup}
          aria-label={gt("Show all models from {source}", { source: label })}
        />
      ) : null}
    </div>
  );
}
