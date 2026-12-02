import { CheckIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";
import { useState, type RefObject } from "react";

import { Badge } from "~/components/ui/badge";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxSearchInput,
} from "~/components/ui/combobox";
import { cn } from "~/lib/utils";
import { modelSourceLabel } from "~/fork/models/modelSource";

import type { ModelPickerSourceSummary } from "./modelPickerNavigation.logic";

// A source id starts with its kind, so it never starts with a NUL.
const ALL_SOURCES = "\u0000all-sources";

/**
 * Lists the browsed instance's sources over the model list, inside the picker rather than in a
 * second popup, with its own search field. Escape returns to the models without changing the filter.
 */
export function ModelPickerSourceChooser({
  sources,
  totalCount,
  activeSourceId,
  besideRail,
  inputRef,
  onChoose,
  onClose,
}: {
  readonly sources: ReadonlyArray<ModelPickerSourceSummary>;
  readonly totalCount: number;
  readonly activeSourceId: string | null;
  /** The rail stays usable beside the list, so the chooser covers only the list column. */
  readonly besideRail: boolean;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onChoose: (sourceId: string | null) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLowerCase();
  const labelBySource = new Map(
    sources.map((summary) => [summary.id, modelSourceLabel(summary.source, m)]),
  );
  const visibleSources = normalizedQuery
    ? sources.filter(
        (summary) =>
          (labelBySource.get(summary.id) ?? "").toLowerCase().includes(normalizedQuery) ||
          summary.source.key.includes(normalizedQuery),
      )
    : sources;
  const itemKeys = [
    ...(normalizedQuery ? [] : [ALL_SOURCES]),
    ...visibleSources.map((summary) => summary.id),
  ];

  return (
    <div
      data-model-picker-source-chooser="true"
      className={cn(
        "absolute inset-y-0 end-0 z-10 flex flex-col bg-popover",
        besideRail ? "start-11 border-l border-border/70" : "start-0",
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col bg-muted/40">
        <Combobox<string>
          inline
          open
          items={[ALL_SOURCES, ...sources.map((summary) => summary.id)]}
          filteredItems={itemKeys}
          filter={null}
          autoHighlight
          value={null}
          onValueChange={(value) => {
            if (typeof value !== "string") return;
            onChoose(value === ALL_SOURCES ? null : value);
          }}
        >
          <ComboboxSearchInput
            ref={inputRef}
            aria-label={gt`Model source`}
            placeholder={gt`Filter sources...`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              const preventBaseUIHandler = (
                event as typeof event & { preventBaseUIHandler?: () => void }
              ).preventBaseUIHandler;
              if (event.nativeEvent.isComposing || event.keyCode === 229) {
                preventBaseUIHandler?.();
                event.stopPropagation();
                return;
              }
              if (event.key === "Escape") {
                preventBaseUIHandler?.();
                event.preventDefault();
                event.stopPropagation();
                onClose();
                return;
              }
              event.stopPropagation();
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onTouchStart={(event) => event.stopPropagation()}
          />
          <ComboboxList aria-label={gt`Model source`} scrollAreaClassName="min-h-0 flex-1">
            {itemKeys.map((key) => {
              const summary = sources.find((candidate) => candidate.id === key);
              const isActive = summary ? activeSourceId === key : activeSourceId === null;
              return (
                <ComboboxItem
                  key={key}
                  value={key}
                  hideIndicator
                  selectedFill={false}
                  disabled={summary?.unavailableReason !== undefined}
                  className="w-full"
                >
                  <div className="min-w-0 flex-1 text-left">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate">
                        {summary ? labelBySource.get(key) : gt`All sources`}
                      </span>
                      {isActive ? <CheckIcon aria-hidden className="size-3.5 shrink-0" /> : null}
                      {summary?.unavailableReason !== undefined ? (
                        <Badge variant="outline" size="sm">
                          {gt({ context: "backend cannot be used right now" })`Unavailable`}
                        </Badge>
                      ) : null}
                    </div>
                    {summary?.unavailableReason !== undefined ? (
                      <div className="mt-0.5 text-xs leading-snug text-muted-foreground">
                        {summary.unavailableReason}
                      </div>
                    ) : null}
                  </div>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {summary ? summary.count : totalCount}
                  </span>
                </ComboboxItem>
              );
            })}
          </ComboboxList>
          <ComboboxEmpty className="empty:h-0">{gt`No sources found`}</ComboboxEmpty>
        </Combobox>
      </div>
    </div>
  );
}
