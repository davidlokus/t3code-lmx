import { ArrowDownIcon, ArrowUpIcon, MoreVertical, PlusIcon, StarIcon } from "lucide-react";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { memo, useEffect, useId, useRef, useState } from "react";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import {
  customModelPlaceholder,
  customModelSlugProblem,
  supportsCustomModels,
} from "@t3tools/client-runtime/custom-model-editor";
import {
  bulkHideModels,
  describeModelCapabilities,
  foldProviderModels,
  type ListedModel,
  listProviderModels,
  moveProviderModel,
  providerModelCounts,
} from "@t3tools/client-runtime/provider-models";
import type { CustomModelDefinition } from "@t3tools/shared/model";
import { foldSearchText } from "@t3tools/shared/path";

import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { CustomModelEditor } from "./CustomModelEditor";
import { SettingsSection } from "./settingsLayout";
// fork: multi-source grouping, status/source filters and scoped bulk toggles.
import {
  formatModelSlugInGroup,
  groupModelsBySource,
  matchesModelFilters,
  type ModelStatusFilter,
  nextHiddenModelsForScopedBulkToggle,
  resolveExpandedSourceGroups,
} from "../../fork/settings/providerSettingsUx.logic";
import {
  type ModelListViewMode,
  ProviderModelSourceToolbar,
} from "../../fork/settings/ProviderModelSourceToolbar";
import { ProviderModelSourceGroupHeader } from "../../fork/settings/ProviderModelSourceGroupHeader";

const UNDO_TOAST_MS = 10_000;
const NO_SLUGS: ReadonlySet<string> = new Set();

interface ProviderModelsSectionProps {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind | null;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly customModels: ReadonlyArray<CustomModelDefinition>;
  readonly canManageCustomModels: boolean;
  readonly canWritePreferences?: boolean;
  readonly hiddenModels: ReadonlyArray<string>;
  readonly favoriteModels: ReadonlyArray<string>;
  readonly modelOrder: ReadonlyArray<string>;
  /** Resolves true once the custom models are saved. */
  readonly onChange: (next: ReadonlyArray<CustomModelDefinition>) => Promise<boolean>;
  /** May resolve false when the change was not saved, so no success is announced. */
  readonly onHiddenModelsChange: (
    next: ReadonlyArray<string>,
    affectedModels: ReadonlyArray<string>,
  ) => void | Promise<boolean>;
  readonly onFavoriteModelsChange: (next: ReadonlyArray<string>) => void;
  readonly onToggleFavorite: (model: string) => void;
  readonly onModelOrderChange: (next: ReadonlyArray<string>) => void;
}

export function ProviderModelsSection({
  instanceId,
  driverKind,
  models,
  customModels,
  canManageCustomModels,
  canWritePreferences = true,
  hiddenModels,
  favoriteModels,
  modelOrder,
  onChange,
  onHiddenModelsChange,
  onFavoriteModelsChange,
  onToggleFavorite,
  onModelOrderChange,
}: ProviderModelsSectionProps) {
  const gt = useGT();
  const m = useMessages();
  const [input, setInput] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const addAttemptRef = useRef(0);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const inputId = useId();
  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const editAttemptRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollToSlugRef = useRef<string | null>(null);
  const addFormRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [isBulkSaving, setIsBulkSaving] = useState(false);
  const [showAll, setShowAll] = useState(false);
  // A row that was just moved or unstarred stays on screen even if it lands below the fold.
  const [keptSlugs, setKeptSlugs] = useState(NO_SLUGS);
  // A row toggled on its own keeps its placement until a bulk toggle or remount regroups the list.
  const [heldPlacements, setHeldPlacements] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  // fork: view state; group clicks made while filtering live apart and drop with the filter.
  const [statusFilter, setStatusFilter] = useState<ModelStatusFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<string | null>(null);
  const [viewModeChoice, setViewModeChoice] = useState<ModelListViewMode | null>(null);
  const [expandedOverrides, setExpandedOverrides] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const [filteredExpansion, setFilteredExpansion] = useState<{
    readonly signature: string;
    readonly overrides: ReadonlyMap<string, boolean>;
  }>(() => ({ signature: "", overrides: new Map() }));
  const listing = listProviderModels(
    { models, hiddenModels, favoriteModels, modelOrder },
    heldPlacements,
    filter,
  );
  const {
    rows,
    favoriteCount,
    flagMissingReasoning,
    filterable: showFilter,
    filtering: isTextFiltering,
  } = listing;
  // fork: status, source and grouped views are derived from the listing's rows.
  const hiddenModelSet = new Set(hiddenModels);
  const favoriteModelSet = new Set(favoriteModels);
  const reportedSlugs = new Set(models.map((model) => model.slug));
  const rowBySlug = new Map(rows.map((row) => [row.model.slug, row]));
  const listedModels = rows.map((row) => row.model);
  const placedHiddenSet = new Set(
    listedModels
      .filter((model) => heldPlacements.get(model.slug) ?? hiddenModelSet.has(model.slug))
      .map((model) => model.slug),
  );
  const normalizedFilter = foldSearchText(filter.trim());
  const grouping = groupModelsBySource({
    listedModels,
    visibleModels: [],
    hiddenModelSet,
    favoriteModelSet,
  });
  // A source filter can outlive its source when the provider stops reporting it.
  const activeSourceFilter = grouping.allSources.some(
    (summary) => summary.source.key === sourceFilter,
  )
    ? sourceFilter
    : null;
  const isFiltering = isTextFiltering || statusFilter !== "all" || activeSourceFilter !== null;
  const shown = isFiltering
    ? rows.filter(({ model }) =>
        matchesModelFilters(model, {
          statusFilter,
          sourceFilter: activeSourceFilter,
          query: isTextFiltering ? normalizedFilter : "",
          hiddenModelSet: placedHiddenSet,
          favoriteModelSet,
        }),
      )
    : rows;
  const viewMode = grouping.isMultiSource ? (viewModeChoice ?? "grouped") : "flat";
  const visibleGrouping =
    viewMode === "grouped"
      ? groupModelsBySource({
          listedModels,
          visibleModels: shown.map((row) => row.model),
          hiddenModelSet,
          favoriteModelSet,
        })
      : null;
  const forceExpanded = isTextFiltering || activeSourceFilter !== null || statusFilter === "hidden";
  const filterSignature = `${normalizedFilter}\u0000${statusFilter}\u0000${activeSourceFilter ?? ""}`;
  const filteredOverrides =
    filteredExpansion.signature === filterSignature ? filteredExpansion.overrides : new Map();
  const expandedGroups = visibleGrouping
    ? resolveExpandedSourceGroups({
        sourceGroups: visibleGrouping.sourceGroups,
        overrides: forceExpanded ? filteredOverrides : expandedOverrides,
        forceExpanded,
      })
    : new Set<string>();
  const setGroupsExpanded = (keys: ReadonlyArray<string>, expanded: boolean) => {
    const apply = (current: ReadonlyMap<string, boolean>) => {
      const next = new Map(current);
      for (const key of keys) next.set(key, expanded);
      return next;
    };
    if (forceExpanded) {
      setFilteredExpansion({ signature: filterSignature, overrides: apply(filteredOverrides) });
    } else {
      setExpandedOverrides(apply);
    }
  };
  // Rows reorder among the rows they are listed with: the whole list, or one source group.
  const movePeersBySlug = new Map<string, ReadonlyArray<ServerProviderModel>>();
  for (const group of visibleGrouping?.sourceGroups ?? []) {
    for (const model of group.models) movePeersBySlug.set(model.slug, group.models);
  }
  const clearFilters = () => {
    setFilter("");
    setStatusFilter("all");
    setSourceFilter(null);
  };
  const bulk = bulkHideModels({ ...listing, shown });
  const folded = foldProviderModels(shown, keptSlugs);
  // fork: a source group folds as a whole instead.
  const canFold = visibleGrouping === null && folded.length < shown.length;
  const visibleRows = showAll ? shown : folded;
  const positions = new Map(rows.map((row, index) => [row, index]));

  // An added model lands in a later commit, so each commit looks for the pending row.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the pending model's DOM row into view once a later commit renders it
  useEffect(() => {
    const slug = scrollToSlugRef.current;
    if (slug === null) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-model-slug="${CSS.escape(slug)}"]`,
    );
    if (!row) return;
    scrollToSlugRef.current = null;
    row.scrollIntoView({ block: "nearest" });
  });

  // Not from the listing: the editor's option-array cache needs it derived after the effect.
  const builtInModels = models.filter((model) => !model.isCustom);
  const canAddModels = canManageCustomModels && supportsCustomModels(driverKind);

  const keepOnScreen = (slug: string) =>
    setKeptSlugs((current) => (current.has(slug) ? current : new Set(current).add(slug)));

  const closeAdd = () => {
    if (addFormRef.current?.contains(document.activeElement)) {
      addButtonRef.current?.focus({ preventScroll: true });
    }
    setInput("");
    setError(null);
    setIsAdding(false);
  };

  const handleAdd = async () => {
    if (!canAddModels || isSaving) return;
    const normalized = input.trim();
    const problem = customModelSlugProblem(normalized, models, customModels, m);
    if (problem !== null) {
      setError(problem);
      return;
    }

    addAttemptRef.current += 1;
    const attempt = addAttemptRef.current;
    setIsSaving(true);
    const saved = await onChange([
      ...customModels,
      { slug: normalized, name: normalized, capabilities: null },
    ]);
    setIsSaving(false);
    // Cancel bumps the attempt, so a late save cannot close the draft opened after it.
    if (!saved || attempt !== addAttemptRef.current) return;
    scrollToSlugRef.current = normalized;
    clearFilters();
    setHeldPlacements(new Map());
    closeAdd();
  };

  const cancelAdd = () => {
    addAttemptRef.current += 1;
    closeAdd();
  };

  // Stable because both run after an await and must act on the lists as they are by then.
  const forgetModel = useStableCallback((slug: string) => {
    if (!canWritePreferences) return;
    if (modelOrder.includes(slug)) {
      onModelOrderChange(modelOrder.filter((model) => model !== slug));
    }
    if (favoriteModels.includes(slug)) {
      onFavoriteModelsChange(favoriteModels.filter((model) => model !== slug));
    }
  });
  const removeModel = useStableCallback(async (slug: string) => {
    if (!canManageCustomModels) return;
    if (editingSlug === slug) {
      editAttemptRef.current += 1;
      setEditingSlug(null);
    }
    if (await onChange(customModels.filter((entry) => entry.slug !== slug))) forgetModel(slug);
  });

  const handleRemove = async (slug: string) => {
    const name = customModels.find((entry) => entry.slug === slug)?.name ?? slug;
    const question = gt`Remove ${{ name }}?`;
    const consequence = gt`This also removes its options, favorite and place in the list.`;
    const confirmed = await ensureLocalApi().dialogs.confirm(`${question}\n${consequence}`, {
      variant: "destructive",
    });
    if (confirmed) await removeModel(slug);
  };

  const handleBulk = async () => {
    const { hidden, slugs } = bulk;
    const changed = new Set(slugs);
    const count = slugs.length;
    setHeldPlacements(new Map());
    setIsBulkSaving(true);
    const saved = await onHiddenModelsChange(
      hidden ? [...hiddenModels, ...slugs] : hiddenModels.filter((model) => !changed.has(model)),
      slugs,
    );
    setIsBulkSaving(false);
    if (saved === false) return;
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "success",
        title: hidden
          ? gt`${plural({ count }, { one: part`${{ count }} model hidden from the model picker`, other: part`${{ count }} models hidden from the model picker` })}`
          : gt`${plural({ count }, { one: part`${{ count }} model shown in the model picker`, other: part`${{ count }} models shown in the model picker` })}`,
        timeout: UNDO_TOAST_MS,
        actionProps: {
          children: gt`Undo`,
          onClick: () => {
            toastManager.close(toastId);
            void onHiddenModelsChange(hiddenModels, slugs);
          },
        },
      }),
    );
  };

  // fork: a source group's switch covers every reported model of that source.
  const toggleSourceGroup = (slugs: ReadonlyArray<string>) => {
    if (!canWritePreferences) return;
    const { nextHidden, affectedSlugs } = nextHiddenModelsForScopedBulkToggle(
      slugs.filter((slug) => reportedSlugs.has(slug)).map((slug) => ({ slug, isCustom: false })),
      hiddenModels,
    );
    if (affectedSlugs.length === 0) return;
    setHeldPlacements(new Map());
    void onHiddenModelsChange(nextHidden, affectedSlugs);
  };

  const handleSaveEdit = async (next: CustomModelDefinition) => {
    if (!canManageCustomModels) return;
    const attempt = ++editAttemptRef.current;
    const saved = await onChange(
      customModels.map((entry) => (entry.slug === next.slug ? next : entry)),
    );
    if (saved && attempt === editAttemptRef.current) setEditingSlug(null);
  };

  const setHidden = (slug: string, hidden: boolean) => {
    const wasHidden = hiddenModels.includes(slug);
    if (!canWritePreferences || hidden === wasHidden) return;
    setHeldPlacements((current) =>
      current.has(slug) ? current : new Map(current).set(slug, wasHidden),
    );
    onHiddenModelsChange(
      hidden ? [...hiddenModels, slug] : hiddenModels.filter((model) => model !== slug),
      [slug],
    );
  };

  const handleToggleFavorite = (slug: string) => {
    if (!canWritePreferences) return;
    keepOnScreen(slug);
    onToggleFavorite(slug);
  };

  // fork: inside a source group a row swaps with its neighbor there, not in the whole list.
  const moveAmongPeers = (
    peers: ReadonlyArray<ServerProviderModel>,
    slug: string,
    direction: -1 | 1,
  ): ReadonlyArray<string> | null => {
    const neighbor = peers[peers.findIndex((model) => model.slug === slug) + direction];
    if (neighbor === undefined) return null;
    if (rowBySlug.get(slug)?.group !== rowBySlug.get(neighbor.slug)?.group) return null;
    return listedModels.map((model) =>
      model.slug === slug ? neighbor.slug : model.slug === neighbor.slug ? slug : model.slug,
    );
  };

  const handleMove = (slug: string, direction: -1 | 1) => {
    if (!canWritePreferences) return;
    const peers = movePeersBySlug.get(slug);
    const next =
      peers === undefined
        ? moveProviderModel(rows, slug, direction === -1 ? "up" : "down")
        : moveAmongPeers(peers, slug, direction);
    if (next === null) return;
    keepOnScreen(slug);
    onModelOrderChange(next);
  };

  const handleToggleEdit = useStableCallback((slug: string) => {
    if (!canManageCustomModels) return;
    editAttemptRef.current += 1;
    setEditingSlug((current) => (current === slug ? null : slug));
  });
  const rowHandlers = {
    onToggleFavorite: useStableCallback(handleToggleFavorite),
    onMove: useStableCallback(handleMove),
    onSetHidden: useStableCallback(setHidden),
    onToggleEdit: handleToggleEdit,
    onRemove: useStableCallback(handleRemove),
  };

  const count = bulk.slugs.length;
  const bulkLabel = isFiltering
    ? bulk.hidden
      ? gt`${plural({ count }, { one: part`Hide ${{ count }} match`, other: part`Hide ${{ count }} matches` })}`
      : gt`${plural({ count }, { one: part`Show ${{ count }} match`, other: part`Show ${{ count }} matches` })}`
    : bulk.hidden
      ? gt`Hide all`
      : gt`Show all`;

  const groupLabel = (group: ListedModel["group"] | undefined) =>
    group === "hidden"
      ? gt`Hidden from picker`
      : favoriteCount === 0
        ? null
        : group === "favorite"
          ? gt`Favorites`
          : gt({ context: "group of all visible models" })`All`;

  // fork: `displaySlug` leaves out the prefix a source group's header already shows.
  const renderRow = (row: ListedModel, displaySlug?: string) => {
    const { model, group } = row;
    const peers = movePeersBySlug.get(model.slug);
    const position = peers?.indexOf(model) ?? positions.get(row) ?? -1;
    const groupAt = (index: number) => {
      const slug = peers === undefined ? rows[index]?.model.slug : peers[index]?.slug;
      return slug === undefined ? undefined : rowBySlug.get(slug)?.group;
    };
    const editingEntry =
      canManageCustomModels && model.isCustom && editingSlug === model.slug
        ? customModels.find((entry) => entry.slug === model.slug)
        : undefined;
    return (
      <>
        <ProviderModelRow
          model={model}
          displaySlug={displaySlug}
          isHidden={row.hidden}
          isFavorite={group === "favorite"}
          canMoveUp={groupAt(position - 1) === group}
          canMoveDown={groupAt(position + 1) === group}
          canReorder={canWritePreferences && !isFiltering}
          hasMenuColumn={customModels.length > 0}
          flagMissingReasoning={flagMissingReasoning}
          canWritePreferences={canWritePreferences}
          canManageCustomModels={canManageCustomModels}
          {...rowHandlers}
        />
        {editingEntry ? (
          <CustomModelEditor
            instanceId={instanceId}
            driverKind={driverKind}
            entry={editingEntry}
            builtInModels={builtInModels}
            onSave={handleSaveEdit}
            onDraftChange={() => {
              editAttemptRef.current += 1;
            }}
            onCancel={() => {
              editAttemptRef.current += 1;
              setEditingSlug(null);
            }}
          />
        ) : null}
      </>
    );
  };
  const renderGroupedModel = (model: ServerProviderModel, displaySlug?: string) => {
    const row = rowBySlug.get(model.slug);
    return row === undefined ? null : (
      <div key={`${instanceId}:${model.slug}`}>{renderRow(row, displaySlug)}</div>
    );
  };

  const bulkButton =
    canWritePreferences && builtInModels.length > 1 && count > 0 ? (
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={isBulkSaving}
        onClick={() => void handleBulk()}
      >
        {isBulkSaving ? <Spinner aria-hidden /> : null}
        {bulkLabel}
      </Button>
    ) : null;

  return (
    <SettingsSection
      title={gt`Models`}
      description={
        rows.length === 0 ? (
          <T>No models yet. They appear here once this provider is set up.</T>
        ) : !canWritePreferences ? (
          <T>This connection lacks permission to change settings on the selected environment.</T>
        ) : builtInModels.length > 0 ? (
          <T>Turn a model off to hide it from the model picker.</T>
        ) : null
      }
      headerAction={
        <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
          {showFilter ? null : bulkButton}
          {canAddModels ? (
            <Button
              ref={addButtonRef}
              type="button"
              size="xs-multiline"
              variant="outline"
              className="max-w-full"
              aria-expanded={isAdding}
              onClick={() => {
                if (isAdding) addFormRef.current?.querySelector("input")?.focus();
                else setIsAdding(true);
              }}
            >
              <PlusIcon />
              <T>Add custom model</T>
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="@container/models flex flex-col gap-2 px-3 pb-3 sm:px-4">
        {canAddModels && isAdding ? (
          <div
            ref={addFormRef}
            className="flex flex-col gap-3 rounded-md border border-border bg-muted/20 p-3"
          >
            <div className="flex flex-col gap-1">
              <label htmlFor={inputId} className="text-xs text-muted-foreground">
                <T>Model ID</T>
              </label>
              <Input
                id={inputId}
                aria-invalid={error !== null}
                aria-describedby={error ? errorId : undefined}
                size="sm"
                className="@min-[32rem]/models:w-96"
                autoFocus
                readOnly={isSaving}
                value={input}
                onChange={(event) => {
                  setInput(event.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    cancelAdd();
                    return;
                  }
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  void handleAdd();
                }}
                placeholder={customModelPlaceholder(driverKind)}
                spellCheck={false}
              />
              {error ? (
                <p id={errorId} role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={isSaving} onClick={() => void handleAdd()}>
                {isSaving ? <Spinner aria-hidden /> : null}
                {gt({ context: "verb, adds a custom model" })`Add`}
              </Button>
              <Button size="sm" variant="ghost" onClick={cancelAdd}>
                <T>Cancel</T>
              </Button>
            </div>
          </div>
        ) : null}

        {showFilter ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full @min-[28rem]/models:w-56">
              <Input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key !== "Escape" ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229
                  )
                    return;
                  if (!filter && !event.repeat) return;
                  event.stopPropagation();
                  setFilter("");
                }}
                placeholder={gt`Filter models`}
                size="sm"
                spellCheck={false}
                aria-label={gt`Filter models`}
              />
            </div>
            <span className="text-xs text-muted-foreground">
              {providerModelCounts(models, listing, m)}
            </span>
            {bulkButton ? <div className="ms-auto flex">{bulkButton}</div> : null}
          </div>
        ) : null}

        {showFilter || grouping.isMultiSource ? (
          <ProviderModelSourceToolbar
            statusFilter={statusFilter}
            onStatusFilterChange={(next) => {
              setHeldPlacements(new Map());
              setStatusFilter(next);
            }}
            isMultiSource={grouping.isMultiSource}
            sources={grouping.allSources}
            sourceFilter={activeSourceFilter}
            onSourceFilterChange={setSourceFilter}
            viewMode={viewMode}
            onViewModeChange={setViewModeChoice}
            expandControl={
              visibleGrouping && visibleGrouping.sourceGroups.length > 1
                ? {
                    allExpanded: visibleGrouping.sourceGroups.every((group) =>
                      expandedGroups.has(group.source.key),
                    ),
                    onExpandAll: (expanded) =>
                      setGroupsExpanded(
                        visibleGrouping.sourceGroups.map((group) => group.source.key),
                        expanded,
                      ),
                  }
                : undefined
            }
          />
        ) : null}

        {isFiltering && shown.length === 0 ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted-foreground">
              <T>No models match.</T>
            </p>
            <Button size="sm" variant="outline" onClick={clearFilters}>
              <T>Clear filter</T>
            </Button>
          </div>
        ) : null}

        <div ref={listRef} className="-mx-2">
          {/* fork: grouped view; the flat list below stays as upstream renders it. */}
          {visibleGrouping ? (
            <>
              {visibleGrouping.favoriteModels.length > 0 ? (
                <>
                  <div className="px-2 pt-1 pb-1 text-xs text-muted-foreground">
                    {groupLabel("favorite")}
                  </div>
                  {visibleGrouping.favoriteModels.map((model) => renderGroupedModel(model))}
                </>
              ) : null}
              {visibleGrouping.sourceGroups.map((group, index) => {
                const expanded = expandedGroups.has(group.source.key);
                return (
                  <div
                    key={`${instanceId}:source:${group.source.key}`}
                    className={
                      index > 0 || visibleGrouping.favoriteModels.length > 0 ? "mt-1" : undefined
                    }
                  >
                    <ProviderModelSourceGroupHeader
                      group={group}
                      expanded={expanded}
                      canWritePreferences={canWritePreferences}
                      onToggleExpanded={() => setGroupsExpanded([group.source.key], !expanded)}
                      onToggleGroup={() => toggleSourceGroup(group.builtInSlugs)}
                    />
                    {expanded ? (
                      <div className="ps-4">
                        {group.models.map((model) =>
                          renderGroupedModel(
                            model,
                            formatModelSlugInGroup(model.slug, group.source),
                          ),
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </>
          ) : null}
          {(visibleGrouping ? [] : visibleRows).map((row, index) => {
            const { model, group } = row;
            const label =
              index === 0 || visibleRows[index - 1]?.group !== group ? groupLabel(group) : null;
            return (
              <div key={`${instanceId}:${model.slug}`}>
                {label === null ? null : (
                  <div
                    className={cn(
                      "px-2 pb-1 text-xs text-muted-foreground",
                      index === 0 ? "pt-1" : "pt-4",
                    )}
                  >
                    {label}
                  </div>
                )}
                {renderRow(row)}
              </div>
            );
          })}
        </div>

        {canFold ? (
          <Button
            size="sm"
            variant="outline"
            className="w-full"
            aria-expanded={showAll}
            onClick={() => setShowAll(!showAll)}
          >
            {showAll
              ? gt`Show less`
              : isFiltering
                ? gt`Show all ${{ count: shown.length }} matches`
                : gt`Show all ${{ count: shown.length }} models`}
          </Button>
        ) : null}
      </div>
    </SettingsSection>
  );
}

/** Whether the ID only repeats the name: "Claude Opus 5.6" and "claude-opus-5-6". */
function slugRepeatsName({ name, slug }: Pick<ServerProviderModel, "name" | "slug">) {
  const fold = (text: string) => text.toLowerCase().replaceAll(/[\s._-]+/g, "-");
  return fold(name) === fold(slug);
}

const REVEALED_ON_ROW =
  "opacity-0 group-hover/model:opacity-100 group-has-[:focus-visible]/model:opacity-100 pointer-coarse:opacity-100";

const ProviderModelRow = memo(function ProviderModelRow({
  model,
  displaySlug,
  isHidden,
  isFavorite,
  canMoveUp,
  canMoveDown,
  canReorder,
  hasMenuColumn,
  flagMissingReasoning,
  canWritePreferences,
  canManageCustomModels,
  onToggleFavorite,
  onMove,
  onSetHidden,
  onToggleEdit,
  onRemove,
}: {
  readonly model: ServerProviderModel;
  /** fork: the slug as listed inside a source group, without the group's prefix. */
  readonly displaySlug?: string | undefined;
  readonly isHidden: boolean;
  readonly isFavorite: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly canReorder: boolean;
  /** Another row has a menu, so this one keeps the space and the columns line up. */
  readonly hasMenuColumn: boolean;
  readonly flagMissingReasoning: boolean;
  readonly canWritePreferences: boolean;
  readonly canManageCustomModels: boolean;
  readonly onToggleFavorite: (slug: string) => void;
  readonly onMove: (slug: string, direction: -1 | 1) => void;
  readonly onSetHidden: (slug: string, hidden: boolean) => void;
  readonly onToggleEdit: (slug: string) => void;
  readonly onRemove: (slug: string) => Promise<void>;
}) {
  const gt = useGT();
  const m = useMessages();
  const capLabels = describeModelCapabilities(model, flagMissingReasoning, m);
  const shownSlug = displaySlug ?? model.slug; // fork:
  const pickerTooltip = model.isCustom
    ? gt`Custom models are always shown in the picker`
    : isHidden
      ? gt`Hidden from picker`
      : gt`Shown in picker`;

  return (
    <div
      data-model-slug={model.slug}
      className={cn(
        "group/model flex min-h-8 items-center gap-1 @min-[28rem]/models:gap-2 rounded-md px-2 py-0.5 transition-colors hover:bg-muted/30 pointer-coarse:min-h-11",
        // fork: 500+ model catalogs skip layout for rows scrolled out of view.
        "[content-visibility:auto] [contain-intrinsic-size:auto_--spacing(8)]",
      )}
    >
      <SharedTooltipTrigger
        render={
          <span
            tabIndex={0}
            className="flex min-w-0 flex-1 flex-col rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @min-[28rem]/models:flex-row @min-[28rem]/models:items-baseline @min-[28rem]/models:gap-2"
          />
        }
        label={<span className="select-all">{model.slug}</span>}
        variant="code"
        align="start"
        selectable
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            dir="auto"
            className={cn(
              "text-sm [overflow-wrap:anywhere] @min-[28rem]/models:truncate",
              isHidden ? "text-muted-foreground" : "text-foreground/90",
            )}
          >
            {model.name}
          </span>
          {model.isCustom ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              {gt({ context: "badge, user-added model" })`custom`}
            </span>
          ) : null}
        </span>
        {/* A narrow row wraps the slug. A wide one cuts it before the name: the tooltip has it. */}
        {slugRepeatsName({ name: model.name, slug: shownSlug }) ? null : (
          <code className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere] @min-[28rem]/models:shrink-99 @min-[28rem]/models:truncate">
            {shownSlug}
          </code>
        )}
        {capLabels.length > 0 ? (
          <span className="hidden shrink-0 text-xs text-muted-foreground @min-[28rem]/models:inline">
            {capLabels.join(" · ")}
          </span>
        ) : null}
      </SharedTooltipTrigger>
      {canReorder ? (
        <span className={cn("flex shrink-0", isHidden ? "invisible" : REVEALED_ON_ROW)}>
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={!canMoveUp}
                onClick={() => onMove(model.slug, -1)}
                aria-label={gt`Move ${{ name: model.name }} up`}
              />
            }
            label={gt`Move up`}
          >
            <ArrowUpIcon />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={!canMoveDown}
                onClick={() => onMove(model.slug, 1)}
                aria-label={gt`Move ${{ name: model.name }} down`}
              />
            }
            label={gt`Move down`}
          >
            <ArrowDownIcon />
          </SharedTooltipTrigger>
        </span>
      ) : null}
      {model.isCustom && canManageCustomModels ? (
        <Menu>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt`More actions for ${{ name: model.name }}`}
                  />
                }
              />
            }
            label={gt`More actions`}
          >
            <MoreVertical />
          </SharedTooltipTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => onToggleEdit(model.slug)}>
              <T>Edit name and options</T>
            </MenuItem>
            <MenuItem variant="destructive" onClick={() => void onRemove(model.slug)}>
              {gt({ context: "verb, removes a custom model" })`Remove`}
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : hasMenuColumn && canManageCustomModels ? (
        <span aria-hidden className="hidden size-8 shrink-0 sm:size-7 @min-[28rem]/models:block" />
      ) : null}
      <span
        className={cn(
          "flex shrink-0",
          !isFavorite && (canWritePreferences ? REVEALED_ON_ROW : "invisible"),
        )}
      >
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={!canWritePreferences}
              onClick={() => onToggleFavorite(model.slug)}
              aria-label={
                isFavorite
                  ? gt`Remove ${{ name: model.name }} from favorites`
                  : gt`Add ${{ name: model.name }} to favorites`
              }
            />
          }
          label={isFavorite ? gt`Remove from favorites` : gt`Add to favorites`}
        >
          <StarIcon className={cn(isFavorite && "fill-current text-warning")} />
        </SharedTooltipTrigger>
      </span>
      {/* Disabled switches receive no pointer events; wrap the tooltip trigger. */}
      <SharedTooltipTrigger
        render={<span className="flex shrink-0 items-center" />}
        label={pickerTooltip}
      >
        <Switch
          size="sm"
          checked={!isHidden}
          disabled={!canWritePreferences || model.isCustom}
          onCheckedChange={(checked) => onSetHidden(model.slug, !checked)}
          aria-label={gt`Show ${{ name: model.name }} in the model picker`}
        />
      </SharedTooltipTrigger>
    </div>
  );
});
