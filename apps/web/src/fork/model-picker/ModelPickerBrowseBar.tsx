import { ChevronDownIcon, StarIcon, XIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { Button, InlineButton } from "~/components/ui/button";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { modelSourceLabel } from "~/fork/models/modelSource";
import type { ProviderInstanceEntry } from "~/providerInstances";

import type {
  ModelPickerSearchScope,
  ModelPickerSourceSummary,
} from "./modelPickerNavigation.logic";

/**
 * Names what the picker browses (an Agent instance, or Favorites), the scope a search covers, and,
 * for a multi-source instance searched on its own, the source filter.
 */
export function ModelPickerBrowseBar(props: {
  /** Null while Favorites is browsed. */
  readonly browsedEntry: ProviderInstanceEntry | null;
  readonly showInstanceBadge: boolean;
  readonly isSearching: boolean;
  readonly scope: ModelPickerSearchScope;
  readonly onScopeChange: (scope: ModelPickerSearchScope) => void;
  /** Absent outside a multi-source instance's own scope, so a global search shows no filter. */
  readonly sourceControl: {
    readonly activeSource: ModelPickerSourceSummary | null;
    readonly onOpen: () => void;
    readonly onClear: () => void;
  } | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const browsedLabel = props.browsedEntry?.displayName ?? gt`Favorites`;
  const activeSource = props.sourceControl?.activeSource ?? null;

  return (
    // The popup sizes to its content, so the bar takes the column's width instead of setting it;
    // when the scope and the source filter do not fit on one line, the source filter wraps.
    <div
      data-model-picker-browse-bar="true"
      className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 contain-inline-size"
    >
      {props.isSearching ? (
        <ToggleGroup
          aria-label={gt`Search scope`}
          className="min-w-0 max-w-full"
          value={[props.scope]}
          onValueChange={(next) => {
            if (next[0] === "browsed" || next[0] === "all") props.onScopeChange(next[0]);
          }}
        >
          {/* A long Agent name gives way first, so All Agents stays whole. */}
          <Toggle value="browsed" className="min-w-0 shrink">
            <span className="block min-w-0 max-w-28 truncate">{browsedLabel}</span>
          </Toggle>
          <Toggle value="all">
            <span className="min-w-0 truncate">
              <T>All Agents</T>
            </span>
          </Toggle>
        </ToggleGroup>
      ) : (
        <div
          data-model-picker-browsed-target="true"
          className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
        >
          {props.browsedEntry ? (
            <ProviderInstanceIcon
              driverKind={props.browsedEntry.driverKind}
              displayName={props.browsedEntry.displayName}
              accentColor={props.browsedEntry.accentColor}
              acpRegistryAgentId={props.browsedEntry.acpRegistryAgentId}
              acpRegistryIconUrl={props.browsedEntry.acpRegistryIconUrl}
              showBadge={props.showInstanceBadge}
              className="size-3.5"
              iconClassName="size-3.5"
              indicatorBackground="var(--popover)"
              badgeClassName="right-[-0.125rem] bottom-[-0.125rem] h-2.5 min-w-2.5 px-0.5 text-5xs"
            />
          ) : (
            <StarIcon aria-hidden className="size-3.5 shrink-0 fill-current" />
          )}
          <span className="min-w-0 truncate font-medium text-foreground">{browsedLabel}</span>
        </div>
      )}
      {props.sourceControl ? (
        <div className="ms-auto flex min-w-0 max-w-full items-center">
          <Button
            size="xs"
            variant="ghost-muted"
            // Only the label gives way; the clear action beside it keeps its size.
            className="min-w-0 shrink"
            data-model-picker-source-trigger="true"
            onClick={props.sourceControl.onOpen}
          >
            <span className="min-w-0 truncate">
              {activeSource
                ? `${modelSourceLabel(activeSource.source, m)} (${activeSource.count})`
                : gt`All sources`}
            </span>
            <ChevronDownIcon aria-hidden />
          </Button>
          {activeSource ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Clear source filter`}
              onClick={props.sourceControl.onClear}
            >
              <XIcon aria-hidden />
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The one way an empty search widens: drop the source filter first, then reach every Agent. */
export function ModelPickerEmptyAction(props: {
  readonly kind: "clear-source" | "all-agents";
  readonly onAction: () => void;
}) {
  const gt = useGT();
  return (
    <InlineButton onClick={props.onAction}>
      {props.kind === "clear-source" ? gt`Clear source filter` : gt`Search all Agents`}
    </InlineButton>
  );
}
