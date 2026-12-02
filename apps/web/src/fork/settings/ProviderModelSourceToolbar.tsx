import { ChevronsDownUpIcon, ChevronsUpDownIcon, LayersIcon, ListIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";

import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";

import { modelSourceLabel } from "./ProviderModelSourceGroupHeader";
import type { ModelSourceSummary, ModelStatusFilter } from "./providerSettingsUx.logic";

export type ModelListViewMode = "grouped" | "flat";

const ALL_SOURCES = "__all_sources__";
const STATUS_FILTERS: ReadonlyArray<ModelStatusFilter> = ["all", "enabled", "hidden", "favorites"];
const isStatusFilter = (value: unknown): value is ModelStatusFilter =>
  STATUS_FILTERS.some((filter) => filter === value);

export function ProviderModelSourceToolbar({
  statusFilter,
  onStatusFilterChange,
  isMultiSource,
  sources,
  sourceFilter,
  onSourceFilterChange,
  viewMode,
  onViewModeChange,
  expandControl,
}: {
  readonly statusFilter: ModelStatusFilter;
  readonly onStatusFilterChange: (next: ModelStatusFilter) => void;
  readonly isMultiSource: boolean;
  readonly sources: ReadonlyArray<ModelSourceSummary>;
  readonly sourceFilter: string | null;
  readonly onSourceFilterChange: (next: string | null) => void;
  readonly viewMode: ModelListViewMode;
  readonly onViewModeChange: (next: ModelListViewMode) => void;
  /** Present in the grouped view while more than one group shows. */
  readonly expandControl:
    | { readonly allExpanded: boolean; readonly onExpandAll: (expanded: boolean) => void }
    | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const selectedSource = sources.find((summary) => summary.source.key === sourceFilter);
  const sourceOptionLabel = (summary: ModelSourceSummary) =>
    `${modelSourceLabel(summary.source, m)} (${summary.enabledCount}/${summary.totalCount})`;
  const allSourcesLabel = gt("All sources ({count})", { count: sources.length });

  return (
    <div
      data-testid="provider-model-source-toolbar"
      className="mt-2 flex flex-wrap items-center gap-2"
    >
      <ToggleGroup
        aria-label={gt("Model status")}
        variant="segmented"
        value={[statusFilter]}
        onValueChange={(next) => {
          if (isStatusFilter(next[0])) onStatusFilterChange(next[0]);
        }}
      >
        <Toggle value="all">
          <T context="model status filter">All</T>
        </Toggle>
        <Toggle value="enabled">
          <T context="model status filter">Enabled</T>
        </Toggle>
        <Toggle value="hidden">
          <T context="model status filter">Hidden</T>
        </Toggle>
        <Toggle value="favorites">
          <T context="model status filter">Favorites</T>
        </Toggle>
      </ToggleGroup>
      {isMultiSource ? (
        <>
          <Select
            value={sourceFilter ?? ALL_SOURCES}
            onValueChange={(value) => {
              if (typeof value !== "string") return;
              onSourceFilterChange(value === ALL_SOURCES ? null : value);
            }}
          >
            <SelectTrigger
              aria-label={gt("Model source")}
              size="compact"
              variant="ghost"
              className="w-auto min-w-0 max-w-56"
            >
              <SelectValue>
                {selectedSource ? sourceOptionLabel(selectedSource) : allSourcesLabel}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value={ALL_SOURCES}>{allSourcesLabel}</SelectItem>
              {sources.map((summary) => (
                <SelectItem key={summary.source.key} value={summary.source.key}>
                  {sourceOptionLabel(summary)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <ToggleGroup
            aria-label={gt("Model list layout")}
            variant="segmented"
            className="ml-auto"
            value={[viewMode]}
            onValueChange={(next) => {
              if (next[0] === "grouped" || next[0] === "flat") onViewModeChange(next[0]);
            }}
          >
            <Toggle value="grouped">
              <LayersIcon aria-hidden className="size-3.5" />
              <T context="model list layout">Grouped</T>
            </Toggle>
            <Toggle value="flat">
              <ListIcon aria-hidden className="size-3.5" />
              <T context="model list layout">Flat</T>
            </Toggle>
          </ToggleGroup>
          {expandControl ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              className="-me-2"
              onClick={() => expandControl.onExpandAll(!expandControl.allExpanded)}
            >
              {expandControl.allExpanded ? (
                <>
                  <ChevronsDownUpIcon aria-hidden />
                  <T>Collapse all</T>
                </>
              ) : (
                <>
                  <ChevronsUpDownIcon aria-hidden />
                  <T>Expand all</T>
                </>
              )}
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
