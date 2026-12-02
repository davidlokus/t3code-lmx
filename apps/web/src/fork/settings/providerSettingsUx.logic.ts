import {
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";

export interface ModelSourceDescriptor {
  /** Lowercased grouping key; `default`, `custom` and `other` are reserved for the non-provider kinds. */
  readonly key: string;
  readonly kind: "default" | "provider" | "custom" | "other";
  /** The source as the provider spelled it; null for kinds the UI labels itself. */
  readonly rawLabel: string | null;
}

interface SourceModel {
  readonly slug: string;
  readonly name: string;
  readonly subProvider?: string | undefined;
  readonly isCustom: boolean;
}

export type ModelStatusFilter = "all" | "enabled" | "hidden" | "favorites";

export interface ModelSourceSummary {
  readonly source: ModelSourceDescriptor;
  readonly totalCount: number;
  readonly enabledCount: number;
  /** Every built-in slug of the source, favorites and filtered-out rows included. */
  readonly builtInSlugs: ReadonlyArray<string>;
  readonly allBuiltInHidden: boolean;
}

export interface ModelSourceGroup<T> extends ModelSourceSummary {
  /** The source's visible, non-favorite rows in display order. */
  readonly models: ReadonlyArray<T>;
}

const ALIAS_SLUGS = new Set(["default", "auto"]);

const DEFAULT_SOURCE: ModelSourceDescriptor = { key: "default", kind: "default", rawLabel: null };
const CUSTOM_SOURCE: ModelSourceDescriptor = { key: "custom", kind: "custom", rawLabel: null };
const OTHER_SOURCE: ModelSourceDescriptor = { key: "other", kind: "other", rawLabel: null };

export function resolveModelSourceGroup(
  model: Pick<SourceModel, "slug" | "subProvider" | "isCustom">,
): ModelSourceDescriptor {
  if (ALIAS_SLUGS.has(model.slug)) return DEFAULT_SOURCE;
  const subProvider = model.subProvider?.trim();
  if (subProvider) {
    return { key: subProvider.toLowerCase(), kind: "provider", rawLabel: subProvider };
  }
  const slashIndex = model.slug.indexOf("/");
  const prefix = slashIndex > 0 ? model.slug.slice(0, slashIndex).trim() : "";
  if (prefix) return { key: prefix.toLowerCase(), kind: "provider", rawLabel: prefix };
  return model.isCustom ? CUSTOM_SOURCE : OTHER_SOURCE;
}

/** Inside a source group the `<source>/` prefix repeats the header, so it is dropped. */
export function formatModelSlugInGroup(slug: string, source: ModelSourceDescriptor): string {
  if (source.kind !== "provider") return slug;
  const prefix = `${source.key}/`;
  return slug.toLowerCase().startsWith(prefix) && slug.length > prefix.length
    ? slug.slice(prefix.length)
    : slug;
}

const isModelHidden = (model: SourceModel, hiddenModelSet: ReadonlySet<string>) =>
  !model.isCustom && hiddenModelSet.has(model.slug);

export function matchesModelFilters(
  model: SourceModel,
  filters: {
    readonly statusFilter: ModelStatusFilter;
    readonly sourceFilter: string | null;
    /** Already trimmed and lowercased; empty matches everything. */
    readonly query: string;
    readonly hiddenModelSet: ReadonlySet<string>;
    readonly favoriteModelSet: ReadonlySet<string>;
  },
): boolean {
  switch (filters.statusFilter) {
    case "enabled":
      if (isModelHidden(model, filters.hiddenModelSet)) return false;
      break;
    case "hidden":
      if (!isModelHidden(model, filters.hiddenModelSet)) return false;
      break;
    case "favorites":
      if (!filters.favoriteModelSet.has(model.slug)) return false;
      break;
    case "all":
      break;
  }
  const source = resolveModelSourceGroup(model);
  if (filters.sourceFilter !== null && source.key !== filters.sourceFilter) return false;
  if (!filters.query) return true;
  return [model.name, model.slug, model.subProvider ?? "", source.rawLabel ?? ""].some((field) =>
    field.toLowerCase().includes(filters.query),
  );
}

const KIND_RANK: Record<ModelSourceDescriptor["kind"], number> = {
  default: 0,
  provider: 1,
  custom: 1,
  other: 1,
};

function compareSources(left: ModelSourceSummary, right: ModelSourceSummary): number {
  const kindOrder = KIND_RANK[left.source.kind] - KIND_RANK[right.source.kind];
  if (kindOrder !== 0) return kindOrder;
  const enabledOrder = Number(right.enabledCount > 0) - Number(left.enabledCount > 0);
  if (enabledOrder !== 0) return enabledOrder;
  return (left.source.rawLabel ?? left.source.key).localeCompare(
    right.source.rawLabel ?? right.source.key,
    undefined,
    { sensitivity: "base" },
  );
}

/**
 * Groups rows by source. Stats and `builtInSlugs` cover every listed model so a group switch acts
 * on the whole source; `models` holds only the rows the current filters show. Favorites go to their
 * own block, as in the flat list, so they are never shown twice.
 */
export function groupModelsBySource<T extends SourceModel>(input: {
  readonly listedModels: ReadonlyArray<T>;
  readonly visibleModels: ReadonlyArray<T>;
  readonly hiddenModelSet: ReadonlySet<string>;
  readonly favoriteModelSet: ReadonlySet<string>;
}): {
  readonly allSources: ReadonlyArray<ModelSourceSummary>;
  /** Two or more provider sources; aliases, custom and unprefixed models alone never qualify. */
  readonly isMultiSource: boolean;
  readonly favoriteModels: ReadonlyArray<T>;
  readonly sourceGroups: ReadonlyArray<ModelSourceGroup<T>>;
} {
  const sourceBySlug = new Map<string, ModelSourceDescriptor>();
  const stats = new Map<
    string,
    { source: ModelSourceDescriptor; total: number; enabled: number; builtIn: string[] }
  >();
  for (const model of input.listedModels) {
    const source = resolveModelSourceGroup(model);
    sourceBySlug.set(model.slug, source);
    let entry = stats.get(source.key);
    if (!entry) {
      entry = { source, total: 0, enabled: 0, builtIn: [] };
      stats.set(source.key, entry);
    }
    entry.total += 1;
    if (!isModelHidden(model, input.hiddenModelSet)) entry.enabled += 1;
    if (!model.isCustom) entry.builtIn.push(model.slug);
  }
  const allSources = Array.from(stats.values(), (entry): ModelSourceSummary => ({
    source: entry.source,
    totalCount: entry.total,
    enabledCount: entry.enabled,
    builtInSlugs: entry.builtIn,
    allBuiltInHidden:
      entry.builtIn.length > 0 && entry.builtIn.every((slug) => input.hiddenModelSet.has(slug)),
  })).toSorted(compareSources);

  const favoriteModels: T[] = [];
  const visibleBySource = new Map<string, T[]>();
  for (const model of input.visibleModels) {
    if (input.favoriteModelSet.has(model.slug)) {
      favoriteModels.push(model);
      continue;
    }
    const key = (sourceBySlug.get(model.slug) ?? resolveModelSourceGroup(model)).key;
    const list = visibleBySource.get(key);
    if (list) list.push(model);
    else visibleBySource.set(key, [model]);
  }
  const sourceGroups = allSources.flatMap((summary): ModelSourceGroup<T>[] => {
    const models = visibleBySource.get(summary.source.key);
    return models ? [{ ...summary, models }] : [];
  });

  return {
    allSources,
    isMultiSource: allSources.filter((summary) => summary.source.kind === "provider").length >= 2,
    favoriteModels,
    sourceGroups,
  };
}

/** Groups with at least one enabled model start expanded; all-hidden groups start collapsed. */
function defaultExpandedSourceGroups(
  sourceGroups: ReadonlyArray<Pick<ModelSourceSummary, "source" | "enabledCount">>,
): ReadonlySet<string> {
  return new Set(
    sourceGroups.filter((group) => group.enabledCount > 0).map((group) => group.source.key),
  );
}

/**
 * While a filter is active every group the filter left visible opens, so matches are not hidden
 * behind a click; the caller keeps those clicks in a separate map that clearing the filter drops.
 */
export function resolveExpandedSourceGroups(input: {
  readonly sourceGroups: ReadonlyArray<Pick<ModelSourceSummary, "source" | "enabledCount">>;
  readonly overrides: ReadonlyMap<string, boolean>;
  readonly forceExpanded: boolean;
}): ReadonlySet<string> {
  const defaults = input.forceExpanded ? null : defaultExpandedSourceGroups(input.sourceGroups);
  return new Set(
    input.sourceGroups
      .filter(
        (group) => input.overrides.get(group.source.key) ?? defaults?.has(group.source.key) ?? true,
      )
      .map((group) => group.source.key),
  );
}

/**
 * Toggles only the built-in models in scope: when all of them are hidden they are shown again,
 * otherwise they are all hidden. Hidden models outside the scope are kept as they are.
 */
export function nextHiddenModelsForScopedBulkToggle(
  scopedModels: ReadonlyArray<Pick<SourceModel, "slug" | "isCustom">>,
  hiddenModels: ReadonlyArray<string>,
): {
  readonly nextHidden: ReadonlyArray<string>;
  /** The slugs whose hidden state changes. */
  readonly affectedSlugs: ReadonlyArray<string>;
  /** Whether every scoped built-in model was hidden before the toggle. */
  readonly allHidden: boolean;
} {
  const hiddenSet = new Set(hiddenModels);
  const scopedSlugs = [
    ...new Set(scopedModels.filter((model) => !model.isCustom).map((model) => model.slug)),
  ];
  const allHidden = scopedSlugs.length > 0 && scopedSlugs.every((slug) => hiddenSet.has(slug));
  if (allHidden) {
    const scopedSet = new Set(scopedSlugs);
    return {
      nextHidden: hiddenModels.filter((slug) => !scopedSet.has(slug)),
      affectedSlugs: scopedSlugs,
      allHidden,
    };
  }
  const affectedSlugs = scopedSlugs.filter((slug) => !hiddenSet.has(slug));
  return { nextHidden: [...hiddenModels, ...affectedSlugs], affectedSlugs, allHidden };
}

/** Only explicitly configured, disabled extra instances; default provider slots are never removed. */
export function findRemovableDisabledInstances<
  Row extends {
    readonly instanceId: ProviderInstanceId;
    readonly isDefault: boolean;
    readonly explicitInstance: ProviderInstanceConfig | undefined;
  },
>(rows: ReadonlyArray<Row>): Array<Row & { readonly explicitInstance: ProviderInstanceConfig }> {
  return rows.filter(
    (row): row is Row & { readonly explicitInstance: ProviderInstanceConfig } =>
      !row.isDefault &&
      row.explicitInstance !== undefined &&
      !resolveProviderInstanceEnabled(row.explicitInstance),
  );
}
