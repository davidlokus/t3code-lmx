import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderSubProvider } from "@t3tools/contracts/server";

import {
  modelPickerModelKey,
  modelPickerSubProviderSectionKey,
} from "~/components/chat/modelPickerKeys";
import { getDisplayModelName } from "~/components/chat/providerIconUtils";
import { type ModelSourceDescriptor, resolveModelSourceGroup } from "~/fork/models/modelSource";

/** `browsed` searches the browsed Agent instance, or only favorites while Favorites is browsed. */
export type ModelPickerSearchScope = "browsed" | "all";

export interface ModelPickerSourceSummary {
  /**
   * Opaque identity for choosing and filtering by this source. A provider named `custom`,
   * `default` or `other` stays apart from the fallback group of the same key.
   */
  readonly id: string;
  readonly source: ModelSourceDescriptor;
  /** Catalog-visible model rows of the source, selectable or not; never group headers. */
  readonly count: number;
  /** Only reported sub-provider metadata carries a status; an inferred source claims none. */
  readonly unavailableReason?: string | undefined;
}

interface SourceItem {
  readonly instanceId: ProviderInstanceId;
  readonly slug: string;
  readonly subProvider?: string | undefined;
  readonly isCustom?: boolean | undefined;
}

interface IdentityItem extends SourceItem {
  readonly name: string;
  readonly instanceDisplayName: string;
}

interface SourceBucket<T> {
  readonly source: ModelSourceDescriptor;
  readonly unavailableReason?: string | undefined;
  readonly models: T[];
}

const NON_PROVIDER_KEYS = ["default", "custom", "other"] as const;

// The kind is one of four fixed words without a colon, so kind plus key never collide.
function sourceIdOf(source: ModelSourceDescriptor): string {
  return `${source.kind}:${source.key}`;
}

/** All Agents lasts for one search; Favorites searches every Agent unless narrowed. */
export function resolveModelPickerSearchScope(
  browsed: ProviderInstanceId | "favorites",
  override: ModelPickerSearchScope | null,
): ModelPickerSearchScope {
  return override ?? (browsed === "favorites" ? "all" : "browsed");
}

/** The models a search ranks; a source filter only ever narrows the browsed instance. */
export function modelPickerSearchCandidates<T extends SourceItem>(input: {
  readonly models: ReadonlyArray<T>;
  readonly browsed: ProviderInstanceId | "favorites";
  readonly scope: ModelPickerSearchScope;
  /** A source summary's `id`. */
  readonly sourceFilter: string | null;
  readonly isFavorite: (model: T) => boolean;
}): ReadonlyArray<T> {
  if (input.scope === "all") return input.models;
  if (input.browsed === "favorites") return input.models.filter(input.isFavorite);
  return input.models.filter(
    (model) =>
      model.instanceId === input.browsed &&
      (input.sourceFilter === null ||
        sourceIdOf(resolveModelSourceGroup(model)) === input.sourceFilter),
  );
}

function compareSourceLabels(left: SourceBucket<unknown>, right: SourceBucket<unknown>): number {
  return (left.source.rawLabel ?? left.source.key).localeCompare(
    right.source.rawLabel ?? right.source.key,
    undefined,
    { sensitivity: "base" },
  );
}

/**
 * One pass over the browsed instance's catalog-visible models, in list order. Every model counts
 * toward exactly one source, so the counts add up to the catalog and a source filter lists exactly
 * its count. Groups appear for reported sub-providers or for two or more provider sources.
 */
export function deriveModelPickerSourceView<T extends SourceItem>(input: {
  readonly instanceId: ProviderInstanceId;
  readonly models: ReadonlyArray<T>;
  readonly explicitSubProviders: ReadonlyArray<ServerProviderSubProvider> | undefined;
  /** A source summary's `id`. */
  readonly sourceFilter: string | null;
  readonly expandedSectionKeys: ReadonlySet<string>;
}) {
  const reported = new Map<string, SourceBucket<T>>();
  for (const subProvider of input.explicitSubProviders ?? []) {
    const source = resolveModelSourceGroup({ slug: "", subProvider: subProvider.name });
    if (source.kind !== "provider" || reported.has(source.key)) continue;
    reported.set(source.key, {
      source,
      ...(subProvider.unavailableReason === undefined
        ? {}
        : { unavailableReason: subProvider.unavailableReason }),
      models: [],
    });
  }

  const inferred = new Map<string, SourceBucket<T>>();
  const nonProvider = new Map<string, SourceBucket<T>>();
  const top: T[] = [];
  for (const model of input.models) {
    const source = resolveModelSourceGroup(model);
    if (source.kind !== "provider") {
      top.push(model);
      const bucket = nonProvider.get(source.key);
      if (bucket) bucket.models.push(model);
      else nonProvider.set(source.key, { source, models: [model] });
      continue;
    }
    const bucket = reported.get(source.key) ?? inferred.get(source.key);
    if (bucket) bucket.models.push(model);
    else inferred.set(source.key, { source, models: [model] });
  }

  const providerBuckets = [
    ...reported.values(),
    ...[...inferred.values()].sort(compareSourceLabels),
  ];
  const buckets = [
    ...providerBuckets,
    ...NON_PROVIDER_KEYS.flatMap((key) => nonProvider.get(key) ?? []),
  ];
  const sources = buckets.map((bucket): ModelPickerSourceSummary => ({
    id: sourceIdOf(bucket.source),
    source: bucket.source,
    count: bucket.models.length,
    ...(bucket.unavailableReason === undefined
      ? {}
      : { unavailableReason: bucket.unavailableReason }),
  }));
  const isGroupable = reported.size > 0 || inferred.size >= 2;
  // A filter whose source left the catalog, or a catalog that stopped needing sources, filters nothing.
  const activeSourceFilter =
    isGroupable &&
    input.sourceFilter !== null &&
    buckets.some((bucket) => sourceIdOf(bucket.source) === input.sourceFilter)
      ? input.sourceFilter
      : null;
  const filtered =
    activeSourceFilter === null
      ? null
      : (buckets.find((bucket) => sourceIdOf(bucket.source) === activeSourceFilter)?.models ?? []);
  const grouped =
    !isGroupable || filtered !== null
      ? null
      : {
          top,
          sections: providerBuckets.map((bucket) => {
            const key = modelPickerSubProviderSectionKey(input.instanceId, bucket.source.key);
            return {
              key,
              source: bucket.source,
              unavailableReason: bucket.unavailableReason,
              models: bucket.models,
              isExpanded:
                bucket.unavailableReason === undefined && input.expandedSectionKeys.has(key),
            };
          }),
        };

  return {
    sources,
    totalCount: input.models.length,
    isGroupable,
    activeSourceFilter,
    /** The active source's models in list order, legacy rows included; null without a filter. */
    filtered,
    /** The unfiltered grouped layout; null for a flat list. */
    grouped,
  };
}

/** The groups that hold a selected model start open, whether its source was reported or read. */
export function initialModelPickerExpandedSections(
  selections: ReadonlyArray<SourceItem>,
): Set<string> {
  return new Set(
    selections.flatMap((selection) => {
      const source = resolveModelSourceGroup(selection);
      return source.kind === "provider"
        ? [modelPickerSubProviderSectionKey(selection.instanceId, source.key)]
        : [];
    }),
  );
}

function normalizeDisplayName(name: string): string {
  return name.trim().replace(/\s+/gu, " ").toLowerCase();
}

/**
 * Rows whose display name repeats among the candidates spell out their full route, and their
 * Agent instance when the repeats span instances. `perInstance` compares names only within each
 * instance, as each instance's own tab does.
 */
export function resolveModelPickerRowIdentities<T extends IdentityItem>(
  candidates: ReadonlyArray<T>,
  options: { readonly perInstance?: boolean } = {},
): ReadonlyMap<string, { readonly route: string; readonly instanceLabel?: string }> {
  const rowsByName = new Map<string, T[]>();
  for (const candidate of candidates) {
    const name = normalizeDisplayName(getDisplayModelName(candidate));
    const groupKey = options.perInstance
      ? `${candidate.instanceId.length}:${candidate.instanceId}${name}`
      : name;
    const rows = rowsByName.get(groupKey);
    if (rows) rows.push(candidate);
    else rowsByName.set(groupKey, [candidate]);
  }
  const identities = new Map<string, { readonly route: string; readonly instanceLabel?: string }>();
  for (const rows of rowsByName.values()) {
    if (rows.length < 2) continue;
    const spansInstances = new Set(rows.map((row) => row.instanceId)).size > 1;
    for (const row of rows) {
      identities.set(
        modelPickerModelKey(row.instanceId, row.slug),
        spansInstances
          ? { route: row.slug, instanceLabel: row.instanceDisplayName }
          : { route: row.slug },
      );
    }
  }
  return identities;
}
