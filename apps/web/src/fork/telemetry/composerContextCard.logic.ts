import type { deriveComposerContextBreakdown } from "~/fork/hud/hudMetrics.logic";
import { formatContextWindowTokens } from "~/lib/contextWindow";

import type {
  AntigravityContextCategoryChild,
  AntigravityContextTelemetry,
  AntigravityModelContextEntry,
} from "./antigravityTelemetryTypes";

export type ComposerContextFallbackBreakdown = ReturnType<typeof deriveComposerContextBreakdown>;

export type ComposerContextCategoryKind =
  | "messages"
  | "systemPrompt"
  | "systemBase"
  | "compactionBase"
  | "tools"
  | "skills"
  | "subagents"
  | "rules"
  | "mcpTools"
  | "plugins"
  | "memories"
  | "custom"
  | "unspecified"
  | "free";

export interface ComposerContextRow {
  readonly key: string;
  readonly kind: ComposerContextCategoryKind;
  readonly rawLabel: string;
  readonly tokens: number | null;
  readonly percent: number | null;
  readonly segmentPercent: number;
  readonly approximate: boolean;
  readonly children: ReadonlyArray<ComposerContextChildRow>;
}

export interface ComposerContextChildRow extends AntigravityContextCategoryChild {
  readonly key: string;
}

export interface ComposerStepCacheSplit {
  readonly cachedTokens: number;
  readonly newTokens: number;
  readonly cachedPercent: number;
  readonly newPercent: number;
}

export interface ComposerContextCardModel {
  readonly source: "antigravity" | "estimated";
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly usedPercent: number | null;
  readonly compactedPending: boolean;
  readonly preCompactPercent: number | null;
  readonly compactions: number;
  readonly over200k: boolean;
  readonly autoCompactTickPercent: number | null;
  readonly autoCompactThresholdTokens: number | null;
  readonly rows: ReadonlyArray<ComposerContextRow>;
  readonly stepCache: ComposerStepCacheSplit | null;
  readonly models: ReadonlyArray<AntigravityModelContextEntry>;
}

export const CONTEXT_WAFFLE_COLUMNS = 20;
export const CONTEXT_WAFFLE_ROWS = 8;

export interface ContextWaffleCellData {
  readonly index: number;
  readonly key: string;
  readonly tone: ComposerContextCategoryKind;
  readonly pastThreshold: boolean;
  readonly isFirstOfBucket: boolean;
}

export interface ContextWaffleGridData {
  readonly columns: number;
  readonly rows: number;
  readonly cells: ReadonlyArray<ContextWaffleCellData>;
  readonly thresholdRowPercent: number | null;
}

// Antigravity reports categories by display label; keys from other sources use snake case.
const CATEGORY_ALIASES: Readonly<Record<string, ComposerContextCategoryKind>> = {
  chat_messages: "messages",
  messages: "messages",
  input_context: "messages",
  输入上下文: "messages",
  system_prompt: "systemPrompt",
  tools: "tools",
  system_tools: "tools",
  mcp_tools: "mcpTools",
  skills: "skills",
  subagents: "subagents",
  plugins: "plugins",
  rules: "rules",
  memories: "memories",
  memory_files: "memories",
  unspecified: "unspecified",
  other: "unspecified",
  other_overhead: "unspecified",
  free: "free",
  free_space: "free",
  remaining: "free",
  remaining_space: "free",
  剩余空间: "free",
};

const CATEGORY_RANK: Readonly<Record<ComposerContextCategoryKind, number>> = {
  messages: 0,
  systemPrompt: 1,
  systemBase: 1,
  compactionBase: 1,
  tools: 2,
  skills: 3,
  subagents: 4,
  rules: 5,
  mcpTools: 6,
  plugins: 7,
  memories: 8,
  custom: 9,
  unspecified: 10,
  free: 99,
};

const MIN_SEGMENT_PERCENT = 0.4;

function normalizeCategoryName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/gu, "_");
}

function aliasFor(value: string): ComposerContextCategoryKind | null {
  const normalized = normalizeCategoryName(value);
  return Object.hasOwn(CATEGORY_ALIASES, normalized) ? CATEGORY_ALIASES[normalized]! : null;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return value !== null && value !== undefined && Number.isFinite(value) ? value : null;
}

function nonNegative(value: number | null | undefined): number {
  const finite = finiteOrNull(value);
  return finite !== null && finite > 0 ? finite : 0;
}

function segmentWidth(kind: ComposerContextCategoryKind, percent: number | null): number {
  if (kind === "free" || percent === null || percent <= 0) return 0;
  return Math.max(MIN_SEGMENT_PERCENT, Math.min(100, percent));
}

function compareRows(left: ComposerContextRow, right: ComposerContextRow): number {
  const rank = CATEGORY_RANK[left.kind] - CATEGORY_RANK[right.kind];
  if (rank !== 0) return rank;
  return (right.tokens ?? 0) - (left.tokens ?? 0);
}

function visibleChildren(
  parentKey: string,
  parentLabel: string,
  children: ReadonlyArray<AntigravityContextCategoryChild>,
): ReadonlyArray<ComposerContextChildRow> {
  const kept = children.filter(
    (child) => child.label.trim().length > 0 && nonNegative(child.tokens) > 0,
  );
  const parent = parentLabel.trim().toLowerCase();
  if (kept.length === 1 && kept[0]!.label.trim().toLowerCase() === parent) return [];
  return kept.map((child, index) => ({ ...child, key: `${parentKey}-${index}` }));
}

function splitStepCache(cachedTokens: number, newTokens: number): ComposerStepCacheSplit | null {
  const total = cachedTokens + newTokens;
  if (total <= 0) return null;
  const cachedPercent = Math.min(100, Math.max(0, (cachedTokens / total) * 100));
  return { cachedTokens, newTokens, cachedPercent, newPercent: 100 - cachedPercent };
}

function resolveRichContext(context: AntigravityContextTelemetry): ComposerContextCardModel {
  const usedTokens = nonNegative(context.usedTokens);
  const maxTokens = nonNegative(context.maxTokens) > 0 ? nonNegative(context.maxTokens) : null;
  const capacity = Math.max(maxTokens ?? usedTokens, usedTokens);
  const usedPercent =
    finiteOrNull(context.usedPercent) ??
    (maxTokens !== null ? Math.min(100, (usedTokens / maxTokens) * 100) : null);
  const seenKeys = new Set<string>();
  const rows: ComposerContextRow[] = context.categories.map((category, index) => {
    const kind: ComposerContextCategoryKind =
      category.tone === "free"
        ? "free"
        : (aliasFor(category.key) ?? aliasFor(category.label) ?? "custom");
    const baseKey = category.key.trim() || category.label.trim() || `category-${index}`;
    const key = seenKeys.has(baseKey) ? `${baseKey}-${index}` : baseKey;
    seenKeys.add(key);
    const tokens = nonNegative(category.tokens);
    const percent =
      finiteOrNull(category.percent) ?? (capacity > 0 ? (tokens / capacity) * 100 : null);
    return {
      key,
      kind,
      rawLabel: category.label,
      tokens,
      percent,
      segmentPercent: segmentWidth(kind, percent),
      approximate: false,
      children: kind === "free" ? [] : visibleChildren(key, category.label, category.children),
    };
  });
  rows.sort(compareRows);
  return {
    source: "antigravity",
    usedTokens,
    maxTokens,
    usedPercent,
    compactedPending: context.compactedPending,
    preCompactPercent: finiteOrNull(context.preCompactPercent),
    compactions: Math.max(0, Math.trunc(nonNegative(context.compactions))),
    over200k: usedTokens >= 200_000,
    autoCompactTickPercent: null,
    autoCompactThresholdTokens: null,
    rows,
    stepCache: context.compactedPending
      ? null
      : splitStepCache(nonNegative(context.cacheReadTokens), nonNegative(context.inputTokens)),
    models: context.hasOrchestrator && context.models.length > 1 ? context.models : [],
  };
}

type FallbackBucketKey = NonNullable<ComposerContextFallbackBreakdown>["buckets"][number]["key"];

function fallbackKind(key: FallbackBucketKey, hasCompaction: boolean): ComposerContextCategoryKind {
  switch (key) {
    case "systemBase":
      return hasCompaction ? "compactionBase" : "systemBase";
    case "remaining":
      return "free";
    default:
      return key;
  }
}

function resolveFallbackContext(
  breakdown: NonNullable<ComposerContextFallbackBreakdown>,
): ComposerContextCardModel {
  const rows: ComposerContextRow[] = [];
  for (const bucket of breakdown.buckets) {
    if (bucket.key === "remaining" && bucket.tokens === null) continue;
    if ((bucket.key === "mcpTools" || bucket.key === "subagents") && (bucket.tokens ?? 0) <= 0) {
      continue;
    }
    const kind = fallbackKind(bucket.key, breakdown.hasCompaction);
    rows.push({
      key: bucket.key,
      kind,
      rawLabel: bucket.key,
      tokens: bucket.tokens,
      percent: bucket.percentOfContext,
      segmentPercent: (bucket.tokens ?? 0) > 0 ? segmentWidth(kind, bucket.percentOfContext) : 0,
      approximate: kind !== "free",
      children: [],
    });
  }
  const split = breakdown.cacheSplit;
  return {
    source: "estimated",
    usedTokens: breakdown.usedTokens,
    maxTokens: breakdown.maxTokens,
    usedPercent: breakdown.usedPercentage,
    compactedPending: false,
    preCompactPercent: null,
    compactions: 0,
    over200k: breakdown.over200k,
    autoCompactTickPercent: breakdown.autoCompactTickPercent,
    autoCompactThresholdTokens:
      breakdown.autoCompactTickPercent === null
        ? null
        : (finiteOrNull(breakdown.autoCompactThreshold) ??
          (breakdown.maxTokens !== null
            ? Math.round((breakdown.maxTokens * breakdown.autoCompactTickPercent) / 100)
            : null)),
    rows,
    stepCache:
      split === null
        ? null
        : {
            cachedTokens: split.cacheReuseTokens,
            newTokens: split.newInputTokens,
            cachedPercent: split.cacheReusePercent,
            newPercent: split.newInputPercent,
          },
    models: [],
  };
}

export function resolveComposerContextCard(input: {
  readonly richContext: AntigravityContextTelemetry | null | undefined;
  readonly fallbackBreakdown: ComposerContextFallbackBreakdown | undefined;
}): ComposerContextCardModel | null {
  if (input.richContext) return resolveRichContext(input.richContext);
  if (input.fallbackBreakdown) return resolveFallbackContext(input.fallbackBreakdown);
  return null;
}

export function modelContextTone(usedPercent: number | null): "normal" | "warning" | "error" {
  if (usedPercent === null) return "normal";
  if (usedPercent >= 95) return "error";
  if (usedPercent >= 80) return "warning";
  return "normal";
}

export function formatTelemetryPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "–";
  if (value > 0 && value < 0.1) return "<0.1%";
  return `${value.toFixed(1)}%`;
}

export function formatTelemetryTokens(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens) || tokens < 0) return "–";
  return formatContextWindowTokens(tokens, undefined);
}

function resolveThresholdRow(
  tickPercent: number | null,
  usedPercent: number | null,
  rows: number,
): number | null {
  if (tickPercent === null || !Number.isFinite(tickPercent) || tickPercent <= 0 || rows <= 1) {
    return null;
  }
  if (tickPercent >= 100) return null;
  const rawRow = (tickPercent / 100) * rows;
  let snapped = Math.round(rawRow);
  // Keep the gutter line consistent with whether usage has actually crossed auto-compaction.
  if (usedPercent !== null && Number.isFinite(usedPercent)) {
    const usedRow = (usedPercent / 100) * rows;
    if (usedPercent < tickPercent && snapped < usedRow) {
      snapped = Math.ceil(rawRow);
    } else if (usedPercent >= tickPercent && snapped > Math.ceil(usedRow)) {
      snapped = Math.floor(rawRow);
    }
  }
  return Math.max(1, Math.min(rows - 1, snapped));
}

interface WeightedBucket {
  readonly key: string;
  readonly tone: ComposerContextCategoryKind;
  readonly weight: number;
  readonly isFree: boolean;
  count: number;
  remainder: number;
}

export function buildContextWaffleGrid(
  model: Pick<
    ComposerContextCardModel,
    "rows" | "maxTokens" | "usedPercent" | "autoCompactTickPercent"
  >,
  columns = CONTEXT_WAFFLE_COLUMNS,
  rows = CONTEXT_WAFFLE_ROWS,
): ContextWaffleGridData {
  const safeColumns = Number.isFinite(columns)
    ? Math.max(1, Math.trunc(columns))
    : CONTEXT_WAFFLE_COLUMNS;
  const safeRows = Number.isFinite(rows) ? Math.max(1, Math.trunc(rows)) : CONTEXT_WAFFLE_ROWS;
  const totalCells = safeColumns * safeRows;

  const activeRows = model.rows.filter(
    (row) => row.kind !== "free" && ((row.tokens ?? 0) > 0 || (row.percent ?? 0) > 0),
  );
  const freeRow = model.rows.find((row) => row.kind === "free");

  const rawWeight = (row: ComposerContextRow): number => {
    if (row.percent !== null && Number.isFinite(row.percent) && row.percent > 0) return row.percent;
    if (row.tokens !== null && Number.isFinite(row.tokens) && row.tokens > 0) return row.tokens;
    return 0;
  };

  const usesPercentScale =
    activeRows.every((row) => row.percent !== null && Number.isFinite(row.percent)) &&
    (freeRow === undefined || (freeRow.percent !== null && Number.isFinite(freeRow.percent)));

  const buckets: WeightedBucket[] = activeRows.map((row) => ({
    key: row.key,
    tone: row.kind,
    weight: rawWeight(row),
    isFree: false,
    count: 0,
    remainder: 0,
  }));

  const activeSum = buckets.reduce((sum, bucket) => sum + bucket.weight, 0);
  const explicitFreeWeight = freeRow ? rawWeight(freeRow) : 0;
  const inferredFreeWeight =
    freeRow === undefined && model.maxTokens !== null && usesPercentScale && activeSum < 100
      ? Math.max(0, 100 - activeSum)
      : 0;
  const freeWeight = explicitFreeWeight > 0 ? explicitFreeWeight : inferredFreeWeight;
  if (freeWeight > 0 || buckets.length === 0) {
    buckets.push({
      key: freeRow?.key ?? "free",
      tone: "free",
      weight: buckets.length === 0 ? 1 : freeWeight,
      isFree: true,
      count: 0,
      remainder: 0,
    });
  }

  const totalWeight = buckets.reduce((sum, bucket) => sum + bucket.weight, 0);
  if (totalWeight <= 0) {
    return {
      columns: safeColumns,
      rows: safeRows,
      cells: Array.from({ length: totalCells }, (_, index) => ({
        index,
        key: freeRow?.key ?? "free",
        tone: "free",
        pastThreshold: false,
        isFirstOfBucket: index === 0,
      })),
      thresholdRowPercent: null,
    };
  }

  let allocated = 0;
  for (const bucket of buckets) {
    const exact = (bucket.weight / totalWeight) * totalCells;
    bucket.count = Math.floor(exact);
    bucket.remainder = exact - bucket.count;
    allocated += bucket.count;
  }

  // Reserve 1 visible cell for tiny non-zero active buckets before distributing remainders.
  for (const bucket of buckets) {
    if (!bucket.isFree && bucket.weight > 0 && bucket.count === 0) {
      if (allocated < totalCells) {
        bucket.count = 1;
        bucket.remainder = 0;
        allocated++;
      } else {
        const donor = buckets
          .filter((candidate) => candidate.count > (candidate.isFree ? 0 : 1))
          .sort(
            (left, right) => Number(right.isFree) - Number(left.isFree) || right.count - left.count,
          )[0];
        if (donor) {
          donor.count--;
          bucket.count = 1;
          bucket.remainder = 0;
        }
      }
    }
  }

  let remaining = totalCells - allocated;
  if (remaining > 0) {
    const byRemainder = buckets
      .map((bucket, order) => ({ bucket, order }))
      .sort(
        (left, right) => right.bucket.remainder - left.bucket.remainder || left.order - right.order,
      );
    let cursor = 0;
    while (remaining > 0 && byRemainder.length > 0) {
      byRemainder[cursor % byRemainder.length]!.bucket.count++;
      remaining--;
      cursor++;
    }
  }

  const thresholdRow = resolveThresholdRow(
    model.autoCompactTickPercent,
    model.usedPercent,
    safeRows,
  );
  const thresholdRowPercent = thresholdRow === null ? null : (thresholdRow / safeRows) * 100;

  const cells: ContextWaffleCellData[] = [];
  for (const bucket of buckets) {
    for (let offset = 0; offset < bucket.count; offset++) {
      const index = cells.length;
      if (index >= totalCells) break;
      const rowIndex = Math.floor(index / safeColumns);
      cells.push({
        index,
        key: bucket.key,
        tone: bucket.tone,
        pastThreshold: thresholdRow !== null && rowIndex >= thresholdRow,
        isFirstOfBucket: offset === 0,
      });
    }
  }

  return {
    columns: safeColumns,
    rows: safeRows,
    cells,
    thresholdRowPercent,
  };
}
