// oxlint-disable effecttsgo/global-date -- pure aggregation that formats record timestamps with Date and Intl; it never reads the current time
import type {
  UsageBucket,
  UsageCategoryCost,
  UsageDay,
  UsageModelFilter,
  UsageModelSelector,
  UsageProjectBucket,
  UsageProjectFilter,
  UsageResolution,
  UsageSessionSummary,
  UsageTokenTotals,
} from "@t3tools/contracts/usage";

import { EMPTY_TOTALS, totalTokens, type UsageRecord } from "@t3tools/provider-core/server/usage";
import { formatUsageDay } from "@t3tools/shared/usageFormat";
import {
  lookupRate,
  priceUsageWithCacheSavings,
  type PricedUsageWithSavings,
  type RateTable,
} from "./usagePricing.ts";
import type { UsageProjectResolution } from "./usageProjectResolution.ts";

function makeDayFormatter(timeZone: string): (timestampMs: number) => string | null {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }
  // Cache quarter-hour slots to avoid per-record Intl calls; fixed-offset midnight can split slots and needs exact formatting.
  // UTC midnight always aligns with whole epoch days.
  const slotMs = timeZone === "UTC" ? 24 * HOUR_MS : QUARTER_HOUR_MS;
  const days = new Map<number, string | null>();
  let wallClock: Intl.DateTimeFormat | undefined;
  const offsetAt = (timestampMs: number) => {
    wallClock ??= new Intl.DateTimeFormat("en-CA", {
      timeZone: format.resolvedOptions().timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    const parts: Record<string, number> = {};
    for (const part of wallClock.formatToParts(new Date(timestampMs))) {
      parts[part.type] = Number(part.value);
    }
    const { year = NaN, month = NaN, day = NaN, hour = NaN, minute = NaN, second = NaN } = parts;
    // Callers pass whole seconds, which the wall clock reproduces exactly.
    const offsetMs = Date.UTC(year, month - 1, day, hour, minute, second) - timestampMs;
    return { year, month, day, offsetMs };
  };
  // Fills every slot of the local day containing the slot when the UTC offset is the same at the
  // day's first second, the slot and its last second. Any offset change (DST, a rollback that
  // re-enters the previous date) falls back to the exact slot check for that day.
  let unverifiedDay = { start: 0, end: 0 };
  const fillLocalDay = (slot: number): string | undefined => {
    const slotStart = slot * slotMs;
    if (unverifiedDay.start <= slotStart && slotStart < unverifiedDay.end) return undefined;
    const { year, month, day, offsetMs } = offsetAt(slotStart);
    const start = Date.UTC(year, month - 1, day) - offsetMs;
    const end = Date.UTC(year, month - 1, day + 1) - offsetMs;
    if (!(start >= -MAX_DATE_MS && end <= MAX_DATE_MS && slotStart + slotMs <= end))
      return undefined;
    if (offsetAt(start).offsetMs !== offsetMs || offsetAt(end - 1000).offsetMs !== offsetMs) {
      unverifiedDay = { start, end };
      return undefined;
    }
    const label = formatUsageDay(format, start);
    for (let s = Math.ceil(start / slotMs); (s + 1) * slotMs <= end; s++) days.set(s, label);
    return label;
  };
  return (timestampMs) => {
    if (!Number.isFinite(timestampMs) || Math.abs(timestampMs) > MAX_DATE_MS) {
      return null;
    }
    const slot = Math.floor(timestampMs / slotMs);
    let day = days.get(slot);
    if (day === undefined && slotMs === QUARTER_HOUR_MS) {
      day = fillLocalDay(slot);
    }
    if (day === undefined) {
      const first = formatUsageDay(format, Math.max(-MAX_DATE_MS, slot * slotMs));
      const last = formatUsageDay(format, Math.min(MAX_DATE_MS, (slot + 1) * slotMs - 1));
      day = first === last ? first : null;
      days.set(slot, day);
    }
    return day ?? formatUsageDay(format, timestampMs);
  };
}

const MAX_DATE_MS = 8_640_000_000_000_000;
const QUARTER_HOUR_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

type ExactWindow = { readonly sinceTimeMs: number; readonly untilTimeMs: number };

interface MutableSpend {
  totals: { -readonly [K in keyof UsageTokenTotals]: number };
  costUsd: number;
  providerReportedCostUsd: number;
  records: number;
  unpricedRecords: number;
}

interface MutableBucket extends MutableSpend {
  t3CostUsd: number;
  cacheSavingsUsd: number;
  pricedCachedInputTokens: number;
  categoryCostUsd: UsageCategoryCost | null;
  fastCostUsd: number;
  ultrafastCostUsd: number;
  speedPremiumUsd: number;
  unpricedTokens: number;
  providerReportedRecords: number;
  sessions: Set<string>;
}

interface ModelSpend {
  readonly model: string;
  costUsd: number;
  totalTokens: number;
}

interface MutableProject extends MutableSpend {
  readonly project: UsageProjectResolution["project"];
  readonly provider: UsageRecord["provider"];
  readonly source: string;
  readonly sessions: Set<string>;
  readonly worktrees: Set<string>;
  readonly models: Map<string, ModelSpend>;
  cacheSavingsUsd: number;
}

interface MutableSession extends MutableSpend {
  readonly sessionId: string;
  readonly provider: UsageRecord["provider"];
  readonly source: string;
  readonly models: Map<string, ModelSpend>;
  firstTimestampMs: number;
  lastTimestampMs: number;
  lastAttributionOrder: number;
  totalTokens: number;
  attribution: UsageProjectResolution;
  nativeTitle: string | undefined;
}

function emptySpend(): MutableSpend {
  return {
    totals: { ...EMPTY_TOTALS },
    costUsd: 0,
    providerReportedCostUsd: 0,
    records: 0,
    unpricedRecords: 0,
  };
}

function accumulateSpend(
  spend: MutableSpend,
  tokens: UsageTokenTotals,
  priced: PricedUsageWithSavings,
): void {
  const totals = spend.totals;
  totals.uncachedInputTokens += tokens.uncachedInputTokens;
  totals.cachedInputTokens += tokens.cachedInputTokens;
  totals.cacheCreationTokens += tokens.cacheCreationTokens;
  totals.outputTokens += tokens.outputTokens;
  totals.reasoningTokens += tokens.reasoningTokens;
  spend.costUsd += priced.costUsd;
  spend.records += 1;
  if (priced.costSource === "providerReported") spend.providerReportedCostUsd += priced.costUsd;
  if (priced.costSource === "unpriced") spend.unpricedRecords += 1;
}

function mergeSpend(
  spend: MutableSpend,
  entry: Pick<
    MutableSpend,
    "totals" | "costUsd" | "providerReportedCostUsd" | "records" | "unpricedRecords"
  >,
): void {
  const totals = spend.totals;
  totals.uncachedInputTokens += entry.totals.uncachedInputTokens;
  totals.cachedInputTokens += entry.totals.cachedInputTokens;
  totals.cacheCreationTokens += entry.totals.cacheCreationTokens;
  totals.outputTokens += entry.totals.outputTokens;
  totals.reasoningTokens += entry.totals.reasoningTokens;
  spend.costUsd += entry.costUsd;
  spend.providerReportedCostUsd += entry.providerReportedCostUsd;
  spend.records += entry.records;
  spend.unpricedRecords += entry.unpricedRecords;
}

function accumulateModel(
  models: Map<string, ModelSpend>,
  model: string,
  cost: number,
  tokens: number,
) {
  const held = models.get(model);
  if (held === undefined) models.set(model, { model, costUsd: cost, totalTokens: tokens });
  else {
    held.costUsd += cost;
    held.totalTokens += tokens;
  }
}

function rankModels(models: ReadonlyMap<string, ModelSpend>) {
  return [...models.values()].sort(
    (a, b) =>
      b.costUsd - a.costUsd || b.totalTokens - a.totalTokens || a.model.localeCompare(b.model),
  );
}

export interface AggregateOptions {
  readonly timeZone: string;
  readonly sinceDay: string;
  readonly untilDay: string;
  readonly rates: RateTable;
  readonly priceOverrides?: RateTable;
  readonly modelAliases?: ReadonlyMap<string, string>;
  readonly rateModel?: (provider: UsageRecord["provider"], model: string) => string | undefined;
  readonly modelFilter?: UsageModelFilter;
  readonly projectFilter?: UsageProjectFilter;
  readonly providers?: ReadonlySet<UsageRecord["provider"]>;
  readonly resolveProject?: (
    record: Pick<UsageRecord, "provider" | "sessionId" | "cwd">,
  ) => UsageProjectResolution;
  readonly resolution?: UsageResolution;
  readonly sinceTimeMs?: number;
  readonly untilTimeMs?: number;
  /** Sessions T3 Code ran, by the provider's own id. Claude's subagents carry their parent's. */
  readonly t3Sessions?: ReadonlySet<string>;
  /** Ids derived from what T3 Code stores. They count only for their own provider's records. */
  readonly t3ProviderSessions?: ReadonlyMap<UsageRecord["provider"], ReadonlySet<string>>;
}

export function usageTimestampFilter(
  options: Pick<
    AggregateOptions,
    "timeZone" | "sinceDay" | "untilDay" | "sinceTimeMs" | "untilTimeMs"
  >,
) {
  const toDay = makeDayFormatter(options.timeZone);
  return (timestampMs: number) => {
    if (options.sinceTimeMs !== undefined && options.untilTimeMs !== undefined) {
      return timestampMs >= options.sinceTimeMs && timestampMs < options.untilTimeMs;
    }
    const day = toDay(timestampMs);
    return day !== null && day >= options.sinceDay && day <= options.untilDay;
  };
}

export function resolveModelAliases(
  aliases: Readonly<Record<string, string>>,
): ReadonlyMap<string, string> {
  const models = Object.keys(aliases);
  const memo = new Map<string, string | null>();
  for (const model of models) {
    if (memo.has(model)) continue;
    const path: string[] = [];
    let target = model;
    while (Object.hasOwn(aliases, target) && !memo.has(target)) {
      path.push(target);
      // Null marks both the active walk and paths that end in a cycle.
      memo.set(target, null);
      target = aliases[target]!;
    }
    const terminal = Object.hasOwn(aliases, target) ? (memo.get(target) ?? null) : target;
    for (const alias of path) memo.set(alias, terminal);
  }

  const resolved = new Map<string, string>();
  for (const model of models) {
    const target = memo.get(model);
    if (target !== null && target !== undefined) resolved.set(model, target);
  }
  return resolved;
}

/** Matches original IDs, so an alias cannot pull excluded usage into a kept model. */
function keepsUsageRecord(filter: UsageModelFilter | undefined, record: UsageRecord): boolean {
  if (filter === undefined) return true;
  const model = record.model.trim();
  const matches = (selector: UsageModelSelector) =>
    selector.model === model &&
    (selector.provider === undefined || selector.provider === record.provider);
  return (filter.include?.some(matches) ?? true) && !(filter.exclude?.some(matches) ?? false);
}

const selectorKey = (selector: UsageModelSelector) =>
  JSON.stringify([selector.provider ?? null, selector.model]);

const canonicalSelectors = (selectors: readonly UsageModelSelector[]) =>
  [...new Map(selectors.map((selector) => [selectorKey(selector), selector]))]
    // Code-unit order, so servers in different locales echo the same form.
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, selector]) => selector);

/** Equal filters get one form, so they share scans and clients can compare echoed filters. */
export function canonicalModelFilter(
  filter: UsageModelFilter | undefined,
): UsageModelFilter | undefined {
  if (filter === undefined) return undefined;
  const exclude = filter.exclude?.length ? canonicalSelectors(filter.exclude) : undefined;
  if (filter.include === undefined && exclude === undefined) return undefined;
  return {
    ...(filter.include === undefined ? {} : { include: canonicalSelectors(filter.include) }),
    ...(exclude === undefined ? {} : { exclude }),
  };
}

export interface PreAggregatedDayBucket {
  readonly day: UsageDay;
  readonly provider: UsageRecord["provider"];
  readonly model: string;
  readonly totals: UsageTokenTotals;
  readonly costUsd: number;
  readonly providerReportedCostUsd: number;
  readonly cacheSavingsUsd: number;
  readonly pricedCachedInputTokens: number;
  readonly categoryCostUsd: UsageCategoryCost | null;
  readonly fastCostUsd: number;
  readonly ultrafastCostUsd: number;
  readonly speedPremiumUsd: number;
  readonly records: number;
  readonly unpricedRecords: number;
  readonly unpricedTokens: number;
  readonly providerReportedRecords: number;
  readonly sessionIds: readonly string[];
}

export interface PreAggregatedAttributionBucket {
  readonly day: UsageDay;
  readonly provider: UsageRecord["provider"];
  readonly model: string;
  readonly sessionId: string;
  readonly cwd?: string;
  readonly totals: UsageTokenTotals;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly providerReportedCostUsd: number;
  readonly cacheSavingsUsd: number;
  readonly records: number;
  readonly unpricedRecords: number;
  readonly firstTimestampMs: number;
  readonly lastTimestampMs: number;
  readonly lastOrder: number;
}

export interface PreAggregatedFileRollup {
  readonly buckets: readonly PreAggregatedDayBucket[];
  readonly attributions: readonly PreAggregatedAttributionBucket[];
  /** Distinct days of all raw records in the file, before modelFilter, for exact scannedFiles counts. */
  readonly rawDays: readonly string[];
}

export type PreAggregateOptions = Pick<
  AggregateOptions,
  "timeZone" | "rates" | "priceOverrides" | "modelAliases" | "rateModel" | "modelFilter"
>;

/**
 * Pre-aggregates an isolated file's records into per-(day, provider, model) buckets independent of
 * the date window, so repeated scans across windows or unchanged historical files skip per-record pricing.
 */
export function preAggregateFileRecords(
  records: readonly UsageRecord[],
  options: PreAggregateOptions,
  toDay: (timestampMs: number) => string | null = makeDayFormatter(options.timeZone),
  fileSessionId?: string,
): PreAggregatedFileRollup {
  const buckets = new Map<
    string,
    {
      readonly day: UsageDay;
      readonly provider: UsageRecord["provider"];
      readonly model: string;
      readonly bucket: MutableBucket;
    }
  >();
  const attributions = new Map<
    string,
    MutableSpend & {
      readonly day: UsageDay;
      readonly provider: UsageRecord["provider"];
      readonly model: string;
      readonly sessionId: string;
      readonly cwd?: string;
      totalTokens: number;
      cacheSavingsUsd: number;
      firstTimestampMs: number;
      lastTimestampMs: number;
      lastOrder: number;
    }
  >();
  const rawDays = new Set<string>();
  let previous: ReturnType<typeof buckets.get>;
  for (const [recordIndex, input] of records.entries()) {
    const day = toDay(input.timestampMs);
    if (day === null) continue;
    rawDays.add(day);
    if (!keepsUsageRecord(options.modelFilter, input)) continue;
    const aliasedModel = options.modelAliases?.get(input.model);
    let record = input;
    if (aliasedModel !== undefined) {
      const { rateModel: _rateModel, ...rest } = input;
      const rateModel =
        lookupRate(options.rates, aliasedModel) === null
          ? options.rateModel?.(input.provider, aliasedModel)
          : undefined;
      record =
        rateModel === undefined
          ? { ...rest, model: aliasedModel }
          : { ...rest, model: aliasedModel, rateModel };
    }
    let entry = previous;
    if (
      entry === undefined ||
      entry.day !== day ||
      entry.provider !== record.provider ||
      entry.model !== record.model
    ) {
      const key = `${day}\u0000${record.provider}\u0000${record.model}`;
      entry = buckets.get(key);
      if (entry === undefined) {
        entry = {
          day: day as UsageDay,
          provider: record.provider,
          model: record.model,
          bucket: {
            ...emptySpend(),
            t3CostUsd: 0,
            cacheSavingsUsd: 0,
            pricedCachedInputTokens: 0,
            categoryCostUsd: null,
            fastCostUsd: 0,
            ultrafastCostUsd: 0,
            speedPremiumUsd: 0,
            unpricedTokens: 0,
            providerReportedRecords: 0,
            sessions: new Set<string>(),
          },
        };
        buckets.set(key, entry);
      }
      previous = entry;
    }
    const priced = accumulateRecord(entry.bucket, record, options.rates, options.priceOverrides);
    const sessionId = fileSessionId ?? record.sessionId;
    if (sessionId.length > 0) entry.bucket.sessions.add(sessionId);
    const cwdKey = record.cwd === undefined ? "" : `\u0001${record.cwd}`;
    const attributionKey = `${day}\u0000${record.provider}\u0000${record.model}\u0000${sessionId}\u0000${cwdKey}`;
    let attribution = attributions.get(attributionKey);
    if (attribution === undefined) {
      attribution = {
        ...emptySpend(),
        day: day as UsageDay,
        provider: record.provider,
        model: record.model,
        sessionId,
        ...(record.cwd === undefined ? {} : { cwd: record.cwd }),
        totalTokens: 0,
        cacheSavingsUsd: 0,
        firstTimestampMs: record.timestampMs,
        lastTimestampMs: record.timestampMs,
        lastOrder: recordIndex,
      };
      attributions.set(attributionKey, attribution);
    } else {
      if (record.timestampMs < attribution.firstTimestampMs) {
        attribution.firstTimestampMs = record.timestampMs;
      }
      if (record.timestampMs >= attribution.lastTimestampMs) {
        attribution.lastTimestampMs = record.timestampMs;
        attribution.lastOrder = recordIndex;
      }
    }
    accumulateSpend(attribution, record.totals, priced);
    attribution.totalTokens += totalTokens(record.totals);
    attribution.cacheSavingsUsd += priced.cacheSavingsUsd ?? 0;
  }
  const result: PreAggregatedDayBucket[] = [];
  for (const { day, provider, model, bucket } of buckets.values()) {
    result.push({
      day,
      provider,
      model,
      totals: { ...bucket.totals },
      costUsd: bucket.costUsd,
      providerReportedCostUsd: bucket.providerReportedCostUsd,
      cacheSavingsUsd: bucket.cacheSavingsUsd,
      pricedCachedInputTokens: bucket.pricedCachedInputTokens,
      categoryCostUsd: bucket.categoryCostUsd,
      fastCostUsd: bucket.fastCostUsd,
      ultrafastCostUsd: bucket.ultrafastCostUsd,
      speedPremiumUsd: bucket.speedPremiumUsd,
      records: bucket.records,
      unpricedRecords: bucket.unpricedRecords,
      unpricedTokens: bucket.unpricedTokens,
      providerReportedRecords: bucket.providerReportedRecords,
      sessionIds: [...bucket.sessions],
    });
  }
  const attributionResult: PreAggregatedAttributionBucket[] = [];
  for (const slice of attributions.values()) {
    attributionResult.push({
      day: slice.day,
      provider: slice.provider,
      model: slice.model,
      sessionId: slice.sessionId,
      ...(slice.cwd === undefined ? {} : { cwd: slice.cwd }),
      totals: { ...slice.totals },
      totalTokens: slice.totalTokens,
      costUsd: slice.costUsd,
      providerReportedCostUsd: slice.providerReportedCostUsd,
      cacheSavingsUsd: slice.cacheSavingsUsd,
      records: slice.records,
      unpricedRecords: slice.unpricedRecords,
      firstTimestampMs: slice.firstTimestampMs,
      lastTimestampMs: slice.lastTimestampMs,
      lastOrder: slice.lastOrder,
    });
  }
  return { buckets: result, attributions: attributionResult, rawDays: [...rawDays] };
}

export function makeUsageDayFormatter(timeZone: string): (timestampMs: number) => string | null {
  return makeDayFormatter(timeZone);
}

function accumulateRecord(
  bucket: MutableBucket,
  record: UsageRecord,
  rates: RateTable,
  priceOverrides?: RateTable,
): PricedUsageWithSavings {
  const priced = priceUsageWithCacheSavings(rates, record, priceOverrides);
  accumulateSpend(bucket, record.totals, priced);
  if (priced.categoryCostUsd !== null) {
    const sum = bucket.categoryCostUsd;
    const add = priced.categoryCostUsd;
    bucket.categoryCostUsd =
      sum === null
        ? add
        : {
            input: sum.input + add.input,
            cacheRead: sum.cacheRead + add.cacheRead,
            cacheWrite: sum.cacheWrite + add.cacheWrite,
            output: sum.output + add.output,
          };
  }
  if (record.speed === "fast") bucket.fastCostUsd += priced.costUsd;
  if (record.speed === "ultrafast") bucket.ultrafastCostUsd += priced.costUsd;
  bucket.speedPremiumUsd += priced.speedPremiumUsd;
  if (priced.cacheSavingsUsd !== null) {
    bucket.cacheSavingsUsd += priced.cacheSavingsUsd;
    bucket.pricedCachedInputTokens += record.totals.cachedInputTokens;
  }
  if (priced.costSource === "unpriced") bucket.unpricedTokens += totalTokens(record.totals);
  if (priced.costSource === "providerReported") bucket.providerReportedRecords += 1;
  return priced;
}

export interface AggregateResult {
  readonly buckets: readonly UsageBucket[];
  readonly projects: readonly UsageProjectBucket[];
  readonly topSessions: readonly UsageSessionSummary[];
}

/**
 * Partial copies share a billed message's key: keep each token channel's maximum and the larger
 * reported cost, and the first copy's time, model, session and speed so it stays in its bucket.
 */
export function mergeUsageCopies(held: UsageRecord, copy: UsageRecord): UsageRecord {
  const a = held.totals;
  const b = copy.totals;
  const reportedCostUsd =
    held.reportedCostUsd === null || copy.reportedCostUsd === null
      ? (held.reportedCostUsd ?? copy.reportedCostUsd)
      : Math.max(held.reportedCostUsd, copy.reportedCostUsd);
  const cwd = held.cwd ?? (held.sessionId === copy.sessionId ? copy.cwd : undefined);
  const heldModelCalls = held.modelCalls ?? 0;
  const copyModelCalls = copy.modelCalls ?? 0;
  const modelCalls = Math.max(heldModelCalls, copyModelCalls);
  if (
    b.uncachedInputTokens <= a.uncachedInputTokens &&
    b.cachedInputTokens <= a.cachedInputTokens &&
    b.cacheCreationTokens <= a.cacheCreationTokens &&
    b.outputTokens <= a.outputTokens &&
    b.reasoningTokens <= a.reasoningTokens &&
    (copy.cacheCreation1hTokens ?? 0) <= (held.cacheCreation1hTokens ?? 0) &&
    copyModelCalls <= heldModelCalls &&
    reportedCostUsd === held.reportedCostUsd &&
    cwd === held.cwd
  ) {
    return held;
  }
  const cacheCreation1hTokens = Math.max(
    held.cacheCreation1hTokens ?? 0,
    copy.cacheCreation1hTokens ?? 0,
  );
  return {
    ...held,
    ...(cwd === undefined ? {} : { cwd }),
    ...(cacheCreation1hTokens > 0 ? { cacheCreation1hTokens } : {}),
    ...(modelCalls > 1 ? { modelCalls } : {}),
    totals: {
      uncachedInputTokens: Math.max(a.uncachedInputTokens, b.uncachedInputTokens),
      cachedInputTokens: Math.max(a.cachedInputTokens, b.cachedInputTokens),
      cacheCreationTokens: Math.max(a.cacheCreationTokens, b.cacheCreationTokens),
      outputTokens: Math.max(a.outputTokens, b.outputTokens),
      reasoningTokens: Math.max(a.reasoningTokens, b.reasoningTokens),
    },
    reportedCostUsd,
  };
}

/**
 * Grok reports each turn once, complete, so real copies are equal. A larger one is a deleted
 * transcript's pre-v17 maximum over turns that shared a prompt id, whichever source it came from.
 */
function smallestGrokCopy(held: UsageRecord, copy: UsageRecord): UsageRecord {
  const a = held.totals;
  const b = copy.totals;
  const reportedCostUsd =
    held.reportedCostUsd === null || copy.reportedCostUsd === null
      ? (held.reportedCostUsd ?? copy.reportedCostUsd)
      : Math.min(held.reportedCostUsd, copy.reportedCostUsd);
  const modelCalls =
    held.modelCalls !== undefined && copy.modelCalls !== undefined
      ? Math.min(held.modelCalls, copy.modelCalls)
      : (held.modelCalls ?? copy.modelCalls);
  return {
    ...held,
    ...(modelCalls !== undefined && modelCalls > 1 ? { modelCalls } : {}),
    totals: {
      uncachedInputTokens: Math.min(a.uncachedInputTokens, b.uncachedInputTokens),
      cachedInputTokens: Math.min(a.cachedInputTokens, b.cachedInputTokens),
      cacheCreationTokens: Math.min(a.cacheCreationTokens, b.cacheCreationTokens),
      outputTokens: Math.min(a.outputTokens, b.outputTokens),
      reasoningTokens: Math.min(a.reasoningTokens, b.reasoningTokens),
    },
    reportedCostUsd,
  };
}

interface Contribution {
  record: UsageRecord;
  readonly bucket: MutableBucket;
  readonly source: string;
  readonly attribution: UsageProjectResolution | undefined;
  nativeTitle: string | undefined;
  /** A fork copies records under its own session, so any copy T3 Code ran counts for all. */
  ranByT3: boolean;
}

/** Deduplicates across the whole scan; Claude copies records into resumed/forked transcripts. */
export class UsageAggregator {
  readonly #buckets = new Map<string, MutableBucket>();
  readonly #seen = new Map<string, Contribution | null>();
  readonly #projects = new Map<string, MutableProject>();
  readonly #sessions = new Map<string, MutableSession>();
  readonly #toDay: (timestampMs: number) => string | null;
  readonly #exactWindow: ExactWindow | null;
  readonly #hourlyWindow: ExactWindow | null;
  readonly #options: AggregateOptions;
  #lastBucket: {
    readonly day: string;
    readonly hourIndex: number;
    readonly provider: string;
    readonly model: string;
    readonly source: string;
    readonly bucket: MutableBucket;
  } | null = null;
  #attributionOrder = 0;

  constructor(options: AggregateOptions) {
    this.#options = options;
    this.#toDay = makeDayFormatter(options.timeZone);
    this.#exactWindow =
      options.sinceTimeMs === undefined || options.untilTimeMs === undefined
        ? null
        : { sinceTimeMs: options.sinceTimeMs, untilTimeMs: options.untilTimeMs };
    this.#hourlyWindow = options.resolution === "hour" ? this.#exactWindow : null;
    if (options.resolution === "hour" && this.#hourlyWindow === null) {
      throw new Error("Hourly usage aggregation requires exact time bounds");
    }
  }

  add(
    input: UsageRecord,
    sourcePath?: string,
    sessionId = input.sessionId,
    nativeTitle?: string,
  ): boolean {
    if (this.#options.providers !== undefined && !this.#options.providers.has(input.provider)) {
      return false;
    }
    if (!keepsUsageRecord(this.#options.modelFilter, input)) return false;
    const mapped = this.#mapModel(input);
    // fork: Claude forks can share one record object. Projects and sessions are attributed by the
    // file's own session, not the one the shared record was first read from.
    const record = mapped.sessionId === sessionId ? mapped : { ...mapped, sessionId };
    if (record.dedupeKey !== null) {
      const held = this.#seen.get(record.dedupeKey);
      if (held !== undefined) {
        if (held !== null) {
          held.ranByT3 ||= this.#ranByT3(record.provider, sessionId);
          held.record =
            record.provider === "grok"
              ? smallestGrokCopy(held.record, record)
              : mergeUsageCopies(held.record, record);
          if (held.record.sessionId === record.sessionId && nativeTitle)
            held.nativeTitle ??= nativeTitle;
        }
        return false;
      }
    }

    const attribution = this.#options.resolveProject?.(record);
    if (
      this.#options.projectFilter !== undefined &&
      this.#options.projectFilter.projectKey !== attribution?.project.projectKey
    ) {
      // Forked copies cannot pull the first copy's usage into a different project.
      if (record.dedupeKey !== null) this.#seen.set(record.dedupeKey, null);
      return false;
    }
    const source = sourcePath ?? "";
    const bucket = this.#placeInWindow(record, source);
    if (bucket === null) {
      if (record.dedupeKey !== null) this.#seen.set(record.dedupeKey, null);
      return false;
    }
    // Keyed usage is counted in finish(), once all its copies are merged.
    const ranByT3 = this.#ranByT3(record.provider, sessionId);
    if (record.dedupeKey === null) {
      this.#accumulate(bucket, record, source, attribution, nativeTitle, ranByT3);
    } else {
      this.#seen.set(record.dedupeKey, {
        record,
        bucket,
        source,
        attribution,
        nativeTitle,
        ranByT3,
      });
    }
    if (sessionId.length > 0) bucket.sessions.add(sessionId);
    return true;
  }

  /**
   * fork: rollups skip project/provider filtering and exact bounds, so a scan that needs any
   * of them feeds records through `add` instead.
   */
  get acceptsPreAggregated(): boolean {
    return (
      this.#exactWindow === null &&
      this.#options.projectFilter === undefined &&
      this.#options.providers === undefined
    );
  }

  /** Another session has this same record. It adds no usage, but T3 Code may have run that one. */
  addCopy(dedupeKey: string, sessionId: string): void {
    const held = this.#seen.get(dedupeKey);
    if (held) held.ranByT3 ||= this.#ranByT3(held.record.provider, sessionId);
  }

  addPreAggregated(entry: PreAggregatedDayBucket, sourcePath?: string): boolean {
    if (
      !this.acceptsPreAggregated ||
      this.#hourlyWindow !== null ||
      entry.day < this.#options.sinceDay ||
      entry.day > this.#options.untilDay
    ) {
      return false;
    }
    const bucket = this.#bucketFor(entry.day, -1, entry.provider, entry.model, sourcePath ?? "");
    const totals = bucket.totals;
    totals.uncachedInputTokens += entry.totals.uncachedInputTokens;
    totals.cachedInputTokens += entry.totals.cachedInputTokens;
    totals.cacheCreationTokens += entry.totals.cacheCreationTokens;
    totals.outputTokens += entry.totals.outputTokens;
    totals.reasoningTokens += entry.totals.reasoningTokens;
    bucket.costUsd += entry.costUsd;
    bucket.providerReportedCostUsd += entry.providerReportedCostUsd;
    // A file holds one session, or forks of one.
    if (entry.sessionIds.some((id) => this.#ranByT3(entry.provider, id))) {
      bucket.t3CostUsd += entry.costUsd;
    }
    if (entry.categoryCostUsd !== null) {
      const sum = bucket.categoryCostUsd;
      const add = entry.categoryCostUsd;
      bucket.categoryCostUsd =
        sum === null
          ? add
          : {
              input: sum.input + add.input,
              cacheRead: sum.cacheRead + add.cacheRead,
              cacheWrite: sum.cacheWrite + add.cacheWrite,
              output: sum.output + add.output,
            };
    }
    bucket.fastCostUsd += entry.fastCostUsd;
    bucket.ultrafastCostUsd += entry.ultrafastCostUsd;
    bucket.speedPremiumUsd += entry.speedPremiumUsd;
    bucket.cacheSavingsUsd += entry.cacheSavingsUsd;
    bucket.pricedCachedInputTokens += entry.pricedCachedInputTokens;
    bucket.records += entry.records;
    bucket.unpricedRecords += entry.unpricedRecords;
    bucket.unpricedTokens += entry.unpricedTokens;
    bucket.providerReportedRecords += entry.providerReportedRecords;
    for (const sessionId of entry.sessionIds) bucket.sessions.add(sessionId);
    return true;
  }

  addPreAggregatedAttributions(
    entries: readonly PreAggregatedAttributionBucket[],
    sourcePath?: string,
    sessionTitles?: ReadonlyMap<string, string>,
  ): void {
    const resolveProject = this.#options.resolveProject;
    if (
      resolveProject === undefined ||
      !this.acceptsPreAggregated ||
      this.#hourlyWindow !== null ||
      entries.length === 0
    ) {
      return;
    }
    const source = sourcePath ?? "";
    const baseOrder = this.#attributionOrder;
    let maxOrder = -1;
    for (const entry of entries) {
      if (entry.day < this.#options.sinceDay || entry.day > this.#options.untilDay) continue;
      if (entry.lastOrder > maxOrder) maxOrder = entry.lastOrder;
      const entryOrder = baseOrder + entry.lastOrder;
      const attribution = resolveProject({
        provider: entry.provider,
        sessionId: entry.sessionId,
        ...(entry.cwd === undefined ? {} : { cwd: entry.cwd }),
      });
      const nativeTitle = sessionTitles?.get(entry.sessionId);
      const { project, worktreePath } = attribution;
      const { provider, model } = entry;
      const sessionId = entry.sessionId.trim();
      const projectBucketKey = `${project.projectKey}\u0000${provider}\u0000${source}`;
      let bucket = this.#projects.get(projectBucketKey);
      if (bucket === undefined) {
        bucket = {
          ...emptySpend(),
          project,
          provider,
          source,
          cacheSavingsUsd: 0,
          sessions: new Set(),
          worktrees: new Set(),
          models: new Map(),
        };
        this.#projects.set(projectBucketKey, bucket);
      }
      mergeSpend(bucket, entry);
      bucket.cacheSavingsUsd += entry.cacheSavingsUsd;
      accumulateModel(bucket.models, model, entry.costUsd, entry.totalTokens);
      if (worktreePath !== undefined) {
        bucket.worktrees.add(worktreePath);
      }
      if (!sessionId) continue;
      bucket.sessions.add(sessionId);

      const sessionKey = `${provider}\u0000${sessionId}\u0000${source}`;
      let session = this.#sessions.get(sessionKey);
      if (session === undefined) {
        session = {
          ...emptySpend(),
          sessionId,
          provider,
          source,
          models: new Map(),
          firstTimestampMs: entry.firstTimestampMs,
          lastTimestampMs: entry.lastTimestampMs,
          lastAttributionOrder: entryOrder,
          totalTokens: 0,
          attribution,
          nativeTitle,
        };
        this.#sessions.set(sessionKey, session);
      } else {
        session.firstTimestampMs = Math.min(session.firstTimestampMs, entry.firstTimestampMs);
        if (
          entry.lastTimestampMs > session.lastTimestampMs ||
          (entry.lastTimestampMs === session.lastTimestampMs &&
            entryOrder >= session.lastAttributionOrder)
        ) {
          session.lastTimestampMs = entry.lastTimestampMs;
          session.lastAttributionOrder = entryOrder;
          session.attribution = attribution;
          session.nativeTitle = nativeTitle ?? session.nativeTitle;
        } else {
          session.nativeTitle ??= nativeTitle;
        }
      }
      mergeSpend(session, entry);
      session.totalTokens += entry.totalTokens;
      accumulateModel(session.models, model, entry.costUsd, entry.totalTokens);
    }
    if (maxOrder >= 0) this.#attributionOrder = baseOrder + maxOrder + 1;
  }

  #placeInWindow(record: UsageRecord, source: string): MutableBucket | null {
    if (
      this.#exactWindow !== null &&
      (record.timestampMs < this.#exactWindow.sinceTimeMs ||
        record.timestampMs >= this.#exactWindow.untilTimeMs)
    ) {
      return null;
    }

    const day = this.#toDay(record.timestampMs);
    if (
      day === null ||
      (this.#exactWindow === null && (day < this.#options.sinceDay || day > this.#options.untilDay))
    ) {
      return null;
    }

    const hourIndex =
      this.#hourlyWindow === null
        ? -1
        : Math.floor((record.timestampMs - this.#hourlyWindow.sinceTimeMs) / HOUR_MS);
    return this.#bucketFor(day, hourIndex, record.provider, record.model, source);
  }

  #ranByT3(provider: UsageRecord["provider"], sessionId: string): boolean {
    const { t3Sessions, t3ProviderSessions } = this.#options;
    return (
      t3Sessions?.has(sessionId) === true ||
      t3ProviderSessions?.get(provider)?.has(sessionId) === true
    );
  }

  #accumulate(
    bucket: MutableBucket,
    record: UsageRecord,
    source: string,
    attribution: UsageProjectResolution | undefined,
    nativeTitle: string | undefined,
    ranByT3: boolean,
  ): void {
    const priced = accumulateRecord(
      bucket,
      record,
      this.#options.rates,
      this.#options.priceOverrides,
    );
    if (ranByT3) bucket.t3CostUsd += priced.costUsd;
    if (attribution !== undefined) {
      this.#accumulateAttribution(
        record,
        source,
        attribution,
        nativeTitle,
        priced,
        priced.cacheSavingsUsd ?? 0,
        totalTokens(record.totals),
      );
    }
  }

  #accumulateAttribution(
    record: UsageRecord,
    source: string,
    attribution: UsageProjectResolution,
    nativeTitle: string | undefined,
    priced: PricedUsageWithSavings,
    savings: number,
    tokens: number,
  ): void {
    const { project, worktreePath } = attribution;
    const { provider, model } = record;
    const sessionId = record.sessionId.trim();
    const projectBucketKey = `${project.projectKey}\u0000${provider}\u0000${source}`;
    let bucket = this.#projects.get(projectBucketKey);
    if (bucket === undefined) {
      bucket = {
        ...emptySpend(),
        project,
        provider,
        source,
        cacheSavingsUsd: 0,
        sessions: new Set(),
        worktrees: new Set(),
        models: new Map(),
      };
      this.#projects.set(projectBucketKey, bucket);
    }
    accumulateSpend(bucket, record.totals, priced);
    bucket.cacheSavingsUsd += savings;
    accumulateModel(bucket.models, model, priced.costUsd, tokens);
    if (worktreePath !== undefined) {
      bucket.worktrees.add(worktreePath);
    }
    if (!sessionId) return;
    bucket.sessions.add(sessionId);

    const sessionKey = `${provider}\u0000${sessionId}\u0000${source}`;
    const entryOrder = this.#attributionOrder++;
    let session = this.#sessions.get(sessionKey);
    if (session === undefined) {
      session = {
        ...emptySpend(),
        sessionId,
        provider,
        source,
        models: new Map(),
        firstTimestampMs: record.timestampMs,
        lastTimestampMs: record.timestampMs,
        lastAttributionOrder: entryOrder,
        totalTokens: 0,
        attribution,
        nativeTitle,
      };
      this.#sessions.set(sessionKey, session);
    } else {
      session.firstTimestampMs = Math.min(session.firstTimestampMs, record.timestampMs);
      if (record.timestampMs >= session.lastTimestampMs) {
        session.lastTimestampMs = record.timestampMs;
        session.lastAttributionOrder = entryOrder;
        session.attribution = attribution;
        session.nativeTitle = nativeTitle ?? session.nativeTitle;
      } else {
        session.nativeTitle ??= nativeTitle;
      }
    }
    accumulateSpend(session, record.totals, priced);
    session.totalTokens += tokens;
    accumulateModel(session.models, model, priced.costUsd, tokens);
  }

  // Aliases use the target's rate. Only an unpriced target goes through the provider's own rate naming.
  #mapModel(record: UsageRecord): UsageRecord {
    const model = this.#options.modelAliases?.get(record.model);
    if (model === undefined) return record;
    const { rateModel: _rateModel, ...rest } = record;
    const rateModel =
      lookupRate(this.#options.rates, model) === null
        ? this.#options.rateModel?.(record.provider, model)
        : undefined;
    return rateModel === undefined ? { ...rest, model } : { ...rest, model, rateModel };
  }

  // Time-ordered records usually reuse the previous bucket; avoid rebuilding its key.
  #bucketFor(
    day: string,
    hourIndex: number,
    provider: string,
    model: string,
    source: string,
  ): MutableBucket {
    const last = this.#lastBucket;
    if (
      last !== null &&
      last.day === day &&
      last.hourIndex === hourIndex &&
      last.provider === provider &&
      last.model === model &&
      last.source === source
    ) {
      return last.bucket;
    }
    const window = this.#hourlyWindow;
    const hourStart =
      window === null ? "" : new Date(window.sinceTimeMs + hourIndex * HOUR_MS).toISOString();
    const key = `${day}\u0000${hourStart}\u0000${provider}\u0000${model}\u0000${source}`;
    let bucket = this.#buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        ...emptySpend(),
        t3CostUsd: 0,
        cacheSavingsUsd: 0,
        pricedCachedInputTokens: 0,
        categoryCostUsd: null,
        fastCostUsd: 0,
        ultrafastCostUsd: 0,
        speedPremiumUsd: 0,
        unpricedTokens: 0,
        providerReportedRecords: 0,
        sessions: new Set<string>(),
      };
      this.#buckets.set(key, bucket);
    }
    this.#lastBucket = { day, hourIndex, provider, model, source, bucket };
    return bucket;
  }

  finish(): AggregateResult {
    for (const item of this.#seen.values()) {
      if (item !== null) {
        this.#accumulate(
          item.bucket,
          item.record,
          item.source,
          item.attribution,
          item.nativeTitle,
          item.ranByT3,
        );
      }
    }
    this.#seen.clear();
    const buckets: UsageBucket[] = [];
    for (const [key, bucket] of this.#buckets) {
      const [day = "", hourStart = "", provider = ""] = key.split("\u0000", 3);
      const modelStart = day.length + hourStart.length + provider.length + 3;
      const sourceSeparator = key.lastIndexOf("\u0000");
      const model = key.slice(modelStart, sourceSeparator);
      const sourcePath = key.slice(sourceSeparator + 1);
      const category = bucket.categoryCostUsd;
      const fastCostUsd = roundUsd(bucket.fastCostUsd);
      const ultrafastCostUsd = roundUsd(bucket.ultrafastCostUsd);
      const speedPremiumUsd = roundUsd(bucket.speedPremiumUsd);
      const t3CostUsd = roundUsd(bucket.t3CostUsd);
      buckets.push({
        day: day as UsageDay,
        ...(hourStart === "" ? {} : { hourStart }),
        provider: provider as UsageBucket["provider"],
        model,
        ...(sourcePath === "" ? {} : { sourcePath }),
        totals: { ...bucket.totals },
        costUsd: bucket.costUsd,
        providerReportedCostUsd: bucket.providerReportedCostUsd,
        ...(t3CostUsd === 0 ? {} : { t3CostUsd }),
        cacheSavingsUsd: bucket.cacheSavingsUsd,
        ...(bucket.totals.cachedInputTokens === 0
          ? {}
          : { pricedCachedInputTokens: bucket.pricedCachedInputTokens }),
        ...(category === null
          ? {}
          : {
              categoryCostUsd: {
                input: roundUsd(category.input),
                cacheRead: roundUsd(category.cacheRead),
                cacheWrite: roundUsd(category.cacheWrite),
                output: roundUsd(category.output),
              },
            }),
        ...(fastCostUsd === 0 ? {} : { fastCostUsd }),
        ...(ultrafastCostUsd === 0 ? {} : { ultrafastCostUsd }),
        ...(speedPremiumUsd === 0 ? {} : { speedPremiumUsd }),
        costSource: resolveCostSource(bucket),
        records: bucket.records,
        unpricedRecords: bucket.unpricedRecords,
        unpricedTokens: bucket.unpricedTokens,
        sessions: bucket.sessions.size,
      });
    }
    buckets.sort(
      (a, b) =>
        a.day.localeCompare(b.day) ||
        (a.hourStart ?? "").localeCompare(b.hourStart ?? "") ||
        a.provider.localeCompare(b.provider) ||
        a.model.localeCompare(b.model),
    );

    const projects: UsageProjectBucket[] = [];
    for (const bucket of this.#projects.values()) {
      const worktreeRoots = [...bucket.worktrees].sort();
      projects.push({
        ...bucket.project,
        provider: bucket.provider,
        ...(bucket.source ? { sourcePath: bucket.source } : {}),
        worktreeCount: worktreeRoots.length,
        ...(worktreeRoots.length > 0 ? { worktreeRoots } : {}),
        totals: bucket.totals,
        costUsd: bucket.costUsd,
        providerReportedCostUsd: bucket.providerReportedCostUsd,
        cacheSavingsUsd: bucket.cacheSavingsUsd,
        records: bucket.records,
        unpricedRecords: bucket.unpricedRecords,
        sessions: bucket.sessions.size,
        topModels: rankModels(bucket.models),
      });
    }
    const topSessions: UsageSessionSummary[] = [...this.#sessions.values()]
      .sort(
        (a, b) =>
          b.costUsd - a.costUsd ||
          b.totalTokens - a.totalTokens ||
          b.lastTimestampMs - a.lastTimestampMs ||
          a.sessionId.localeCompare(b.sessionId),
      )
      .slice(0, 50)
      .map((session) => {
        const { project, t3ThreadId, t3Title, cwd } = session.attribution;
        const title = t3Title ?? session.nativeTitle;
        const models = rankModels(session.models).map(({ model }) => model);
        return {
          sessionId: session.sessionId,
          provider: session.provider,
          ...(session.source ? { sourcePath: session.source } : {}),
          ...(title ? { title } : {}),
          ...(t3ThreadId === undefined ? {} : { t3ThreadId }),
          ...(project.t3ProjectId === undefined ? {} : { t3ProjectId: project.t3ProjectId }),
          projectKey: project.projectKey,
          projectLabel: project.label,
          ...(cwd === undefined ? {} : { cwd }),
          primaryModel: models[0]!,
          models,
          totals: session.totals,
          costUsd: session.costUsd,
          providerReportedCostUsd: session.providerReportedCostUsd,
          records: session.records,
          unpricedRecords: session.unpricedRecords,
          firstTimestampMs: session.firstTimestampMs,
          lastTimestampMs: session.lastTimestampMs,
        };
      });

    return {
      buckets,
      projects,
      topSessions,
    };
  }
}

function roundUsd(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function resolveCostSource(bucket: MutableBucket): UsageBucket["costSource"] {
  if (bucket.unpricedRecords === bucket.records) return "unpriced";
  if (bucket.providerReportedRecords === bucket.records) return "providerReported";
  return "modelPriced";
}
