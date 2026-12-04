// fork: OMP structured payload parsing and timeline presentation helpers (Wave 2A of omp-rich-presentation).
// Pure and defensive: every parser narrows from `unknown`, so a non-OMP provider degrades to null.

import { parseOmpUri } from "@t3tools/shared/ompUri";

export interface OmpReadMeta {
  readonly isDirectory: boolean;
  readonly path: string | null;
  readonly lineCount: number | null;
  readonly truncated: boolean;
}

export interface OmpEvalCell {
  readonly id: string;
  readonly language: string | null;
  readonly title: string | null;
  readonly code: string;
  readonly output: string | null;
  readonly imageCount: number;
}

export interface OmpEvalMeta {
  readonly language: string | null;
  readonly title: string | null;
  readonly cells: ReadonlyArray<OmpEvalCell>;
}

export type OmpWaitJobStatus = "completed" | "running" | "failed" | "cancelled" | "unknown";

export interface OmpWaitJob {
  readonly id: string;
  readonly label: string;
  readonly kind: string | null;
  readonly status: OmpWaitJobStatus;
  readonly durationMs: number | null;
  readonly error: string | null;
}

export interface OmpWaitMeta {
  readonly jobs: ReadonlyArray<OmpWaitJob>;
  readonly interrupted: boolean;
}

export type OmpDiagnosticSeverity = "error" | "warning" | "info" | "hint" | "unknown";

export interface OmpDiagnostic {
  readonly id: string;
  readonly severity: OmpDiagnosticSeverity;
  readonly message: string;
  readonly location: string | null;
}

export interface OmpDiagnosticsMeta {
  readonly server: string | null;
  readonly summary: string | null;
  readonly diagnostics: ReadonlyArray<OmpDiagnostic>;
  readonly errorCount: number;
  readonly warningCount: number;
}

export interface OmpSkillMeta {
  readonly name: string | null;
  readonly description: string | null;
}

export interface OmpSkillEntryCandidate {
  readonly id: string;
  readonly skill: boolean;
  readonly failed: boolean;
}

export type OmpSkillSegment =
  | { readonly kind: "cluster"; readonly entryIds: ReadonlyArray<string> }
  | { readonly kind: "single"; readonly entryId: string };

export interface TodoPhasePrefix {
  readonly phase: string | null;
  readonly label: string;
}

export interface PlanOutlineSection {
  readonly id: string;
  readonly level: 2 | 3;
  readonly title: string;
}

export interface PlanStructure {
  readonly sections: ReadonlyArray<PlanOutlineSection>;
  readonly itemCount: number;
}

export interface SubagentTitleParts {
  readonly role: string | null;
  readonly title: string;
}

export type SubagentContextLevel = "normal" | "warning" | "destructive";

export interface SubagentUsageMetrics {
  readonly toolUses: number | null;
  readonly totalTokens: number | null;
  readonly costUsd: number | null;
  readonly contextPct: number | null;
  readonly contextLevel: SubagentContextLevel;
}

/** A settled tool call that took at least this long earns a duration label. */
const SLOW_TOOL_DURATION_MS = 5_000;
const CONTEXT_WARNING_PCT = 75;
const CONTEXT_DESTRUCTIVE_PCT = 90;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asArray(value: unknown): ReadonlyArray<unknown> {
  return Array.isArray(value) ? (value as ReadonlyArray<unknown>) : [];
}

function asText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function firstText(record: Record<string, unknown>, keys: ReadonlyArray<string>): string | null {
  for (const key of keys) {
    const text = asText(record[key]);
    if (text !== null) return text;
  }
  return null;
}

function ompStructured(output: unknown, key: string): Record<string, unknown> | undefined {
  const structured = asRecord(asRecord(output)?.structuredContent);
  return asRecord(structured?.[key]);
}

export function extractOmpReadMeta(output: unknown): OmpReadMeta | null {
  const record = ompStructured(output, "ompRead");
  if (!record) return null;
  return {
    isDirectory: record.isDirectory === true,
    path: firstText(record, ["path", "uri", "target"]),
    lineCount: asCount(record.lineCount ?? record.lines),
    truncated: record.truncated === true,
  };
}

function evalCell(value: unknown, index: number): OmpEvalCell | null {
  const record = asRecord(value);
  if (!record) return null;
  const code = firstText(record, ["code", "source"]);
  if (code === null) return null;
  return {
    id: asText(record.id) ?? `cell-${index}`,
    language: firstText(record, ["language", "lang"]),
    title: asText(record.title),
    code,
    output: firstText(record, ["output", "stdout", "result"]),
    imageCount: asArray(record.images).length,
  };
}

export function extractOmpEvalMeta(output: unknown): OmpEvalMeta | null {
  const record = ompStructured(output, "ompEval");
  if (!record) return null;
  const cells = asArray(record.cells)
    .map((cell, index) => evalCell(cell, index))
    .filter((cell): cell is OmpEvalCell => cell !== null);
  if (cells.length === 0) {
    const single = evalCell(record, 0);
    if (single === null) return null;
    cells.push(single);
  }
  return {
    language: firstText(record, ["language", "lang"]) ?? cells[0]!.language,
    title: asText(record.title),
    cells,
  };
}

const WAIT_JOB_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "running",
  "failed",
  "cancelled",
]);

function waitJobStatus(value: unknown): OmpWaitJobStatus {
  const text = asText(value)?.toLowerCase();
  return text !== undefined && WAIT_JOB_STATUSES.has(text) ? (text as OmpWaitJobStatus) : "unknown";
}

function waitJob(value: unknown, index: number): OmpWaitJob | null {
  const record = asRecord(value);
  if (!record) return null;
  const label = firstText(record, ["label", "name", "title"]) ?? asText(record.id);
  if (label === null) return null;
  return {
    id: asText(record.id) ?? `job-${index}`,
    label,
    kind: firstText(record, ["type", "kind"]),
    status: waitJobStatus(record.status),
    durationMs: asCount(record.durationMs),
    error: asText(record.error),
  };
}

export function extractOmpWaitMeta(output: unknown): OmpWaitMeta | null {
  const record = ompStructured(output, "ompWait");
  if (!record) return null;
  const jobs = asArray(record.jobs)
    .map((job, index) => waitJob(job, index))
    .filter((job): job is OmpWaitJob => job !== null);
  const interrupted = record.interrupted === true;
  if (jobs.length === 0 && !interrupted) return null;
  return { jobs, interrupted };
}

const DIAGNOSTIC_SEVERITIES: ReadonlySet<string> = new Set(["error", "warning", "info", "hint"]);

function diagnosticSeverity(value: unknown): OmpDiagnosticSeverity {
  const text = asText(value)?.toLowerCase();
  return text !== undefined && DIAGNOSTIC_SEVERITIES.has(text)
    ? (text as OmpDiagnosticSeverity)
    : "unknown";
}

function diagnostic(value: unknown, index: number): OmpDiagnostic | null {
  const record = asRecord(value);
  if (!record) return null;
  const message = asText(record.message);
  if (message === null) return null;
  const file = firstText(record, ["file", "path", "fileName"]);
  const line = asCount(record.line);
  const column = asCount(record.column);
  const location =
    file === null
      ? null
      : line === null
        ? file
        : column === null
          ? `${file}:${line}`
          : `${file}:${line}:${column}`;
  return { id: `${index}`, severity: diagnosticSeverity(record.severity), message, location };
}

export function extractOmpDiagnosticsMeta(output: unknown): OmpDiagnosticsMeta | null {
  const record = ompStructured(output, "ompDiagnostics");
  if (!record) return null;
  const diagnostics = asArray(record.diagnostics)
    .map((entry, index) => diagnostic(entry, index))
    .filter((entry): entry is OmpDiagnostic => entry !== null);
  return {
    server: firstText(record, ["server", "languageServer", "lsp"]),
    summary: asText(record.summary),
    diagnostics,
    errorCount: diagnostics.filter((entry) => entry.severity === "error").length,
    warningCount: diagnostics.filter((entry) => entry.severity === "warning").length,
  };
}

export function extractOmpSkillMeta(output: unknown): OmpSkillMeta | null {
  const record = ompStructured(output, "ompSkillMeta");
  if (!record) return null;
  const name = firstText(record, ["name", "skill", "title"]);
  const description = asText(record.description);
  if (name === null && description === null) return null;
  return { name, description };
}

/** The raw web target of a read entry; the row still passes it through `resolveExternalWebLinkHref`. */
export function extractOmpWebReadUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return parseOmpUri(trimmed)?.kind === "web" ? trimmed : null;
}

export function extractOmpSkillName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parsed = parseOmpUri(value);
  return parsed?.kind === "skill" ? parsed.displayLabel : null;
}

export function segmentOmpSkillEntries(
  entries: ReadonlyArray<OmpSkillEntryCandidate>,
): ReadonlyArray<OmpSkillSegment> {
  const segments: OmpSkillSegment[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length >= 2) segments.push({ kind: "cluster", entryIds: run });
    else for (const entryId of run) segments.push({ kind: "single", entryId });
    run = [];
  };
  for (const entry of entries) {
    if (entry.skill && !entry.failed) {
      run.push(entry.id);
      continue;
    }
    flush();
    segments.push({ kind: "single", entryId: entry.id });
  }
  flush();
  return segments;
}

const BOLD_HEADLINE = /^\*\*([^*\n]{2,120}?)\*\*/u;

export function extractReasoningHeadline(text: string | null | undefined): string | null {
  if (typeof text !== "string") return null;
  const match = BOLD_HEADLINE.exec(text.trimStart());
  if (!match) return null;
  const headline = match[1]!.trim();
  return headline.length >= 2 ? headline : null;
}

const BRACKET_PHASE = /^\[([^\]\n]{2,40})\]\s*[:\u2013\u2014-]?\s*(\S.*)$/u;
const NAMED_PHASE = /^(phase\s+\d{1,3}(?:\.\d{1,3})?)\s*[:\u2013\u2014-]\s*(\S.*)$/iu;

export function parseTodoPhasePrefix(text: string): TodoPhasePrefix {
  const bracket = BRACKET_PHASE.exec(text);
  if (bracket && /\p{L}/u.test(bracket[1]!)) {
    return { phase: bracket[1]!.trim(), label: bracket[2]!.trim() };
  }
  const named = NAMED_PHASE.exec(text);
  if (named) return { phase: named[1]!.trim(), label: named[2]!.trim() };
  return { phase: null, label: text.trim() };
}

const FENCE = /^\s{0,3}(\x60{3,}|~{3,})/u;
const PLAN_HEADING = /^(#{2,3})\s+(.+?)\s*#*\s*$/u;
const PLAN_LIST_ITEM = /^\s{0,6}(?:[-*+]|\d{1,9}[.)])\s+\S/u;

export function parsePlanStructure(markdown: string): PlanStructure {
  const sections: PlanOutlineSection[] = [];
  let itemCount = 0;
  let fence: string | null = null;
  for (const line of markdown.split("\n")) {
    const marker = FENCE.exec(line)?.[1]?.[0] ?? null;
    if (marker !== null) {
      fence = fence === null ? marker : fence === marker ? null : fence;
      continue;
    }
    if (fence !== null) continue;
    const heading = PLAN_HEADING.exec(line);
    if (heading) {
      const title = heading[2]!.trim();
      if (title.length > 0) {
        sections.push({
          id: `section-${sections.length}`,
          level: heading[1]!.length as 2 | 3,
          title,
        });
      }
      continue;
    }
    if (PLAN_LIST_ITEM.test(line)) itemCount += 1;
  }
  return { sections, itemCount };
}

const BRACKET_ROLE = /^\[([A-Za-z][A-Za-z0-9_-]{1,23})\]\s+(\S.*)$/u;
const PREFIX_ROLE =
  /^([A-Za-z][A-Za-z0-9_-]*(?:[ \t]+[A-Za-z][A-Za-z0-9_-]*)?)[ \t]*(?::|[\u2013\u2014-])[ \t]*(\S.*)$/u;

export function splitSubagentTitleRole(title: string): SubagentTitleParts {
  const trimmed = title.trim();
  if (trimmed.length === 0) return { role: null, title: trimmed };
  for (const pattern of [BRACKET_ROLE, PREFIX_ROLE]) {
    const match = pattern.exec(trimmed);
    if (!match) continue;
    const role = match[1]!.trim();
    const rest = match[2]!.trim();
    if (role.length < 2 || role.length > 24 || rest.length === 0) continue;
    return { role, title: rest };
  }
  return { role: null, title: trimmed };
}

function contextLevelOf(pct: number | null): SubagentContextLevel {
  if (pct === null) return "normal";
  return pct >= CONTEXT_DESTRUCTIVE_PCT
    ? "destructive"
    : pct >= CONTEXT_WARNING_PCT
      ? "warning"
      : "normal";
}

function resolveTotalTokens(record: Record<string, unknown>): number | null {
  const total = asCount(record.totalTokens);
  if (total !== null) return total;
  const parts = [asCount(record.inputTokens), asCount(record.outputTokens)].filter(
    (value): value is number => value !== null,
  );
  return parts.length > 0 ? parts.reduce((sum, value) => sum + value, 0) : null;
}

export function formatSubagentUsageMetrics(usage: unknown): SubagentUsageMetrics | null {
  const record = asRecord(usage);
  if (!record) return null;
  const toolUses = asCount(record.toolUses);
  const totalTokens = resolveTotalTokens(record);
  const costUsd = asCount(record.costUsd);
  const contextTokens = asCount(record.contextTokens);
  const contextWindow = asCount(record.contextWindow);
  const contextPct =
    contextTokens !== null && contextWindow !== null && contextWindow > 0
      ? Math.min(100, Math.max(0, Math.round((contextTokens / contextWindow) * 100)))
      : null;
  if (toolUses === null && totalTokens === null && costUsd === null && contextPct === null) {
    return null;
  }
  return { toolUses, totalTokens, costUsd, contextPct, contextLevel: contextLevelOf(contextPct) };
}

export function aggregateSubagentUsage(
  usages: ReadonlyArray<unknown>,
): SubagentUsageMetrics | null {
  let toolUses = 0;
  let totalTokens = 0;
  let costUsd = 0;
  let hasToolUses = false;
  let hasTokens = false;
  let hasCost = false;
  for (const usage of usages) {
    const metrics = formatSubagentUsageMetrics(usage);
    if (metrics === null) continue;
    if (metrics.toolUses !== null) {
      toolUses += metrics.toolUses;
      hasToolUses = true;
    }
    if (metrics.totalTokens !== null) {
      totalTokens += metrics.totalTokens;
      hasTokens = true;
    }
    if (metrics.costUsd !== null) {
      costUsd += metrics.costUsd;
      hasCost = true;
    }
  }
  if (!hasToolUses && !hasTokens && !hasCost) return null;
  return {
    toolUses: hasToolUses ? toolUses : null,
    totalTokens: hasTokens ? totalTokens : null,
    costUsd: hasCost ? costUsd : null,
    contextPct: null,
    contextLevel: "normal",
  };
}

export function formatCompactTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return "0";
  if (tokens < 1_000) return String(Math.round(tokens));
  if (tokens < 1_000_000) {
    const thousands = tokens / 1_000;
    return `${thousands >= 100 ? Math.round(thousands) : Number(thousands.toFixed(1))}k`;
  }
  const millions = tokens / 1_000_000;
  return `${millions >= 100 ? Math.round(millions) : Number(millions.toFixed(1))}M`;
}

export function formatUsdCost(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd < 0) return "$0.00";
  if (costUsd < 0.01) return "<$0.01";
  return costUsd < 1_000 ? `$${costUsd.toFixed(2)}` : `$${Math.round(costUsd)}`;
}

export function formatSlowToolDuration(durationMs: number | null | undefined): string | null {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs)) return null;
  if (durationMs < SLOW_TOOL_DURATION_MS) return null;
  const tenths = Math.round(durationMs / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
  const totalSeconds = Math.round(tenths / 10);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds - minutes * 60;
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

export function computeCompactionReductionPct(before: number, after: number): number | null {
  if (!Number.isFinite(before) || !Number.isFinite(after)) return null;
  if (before <= 0 || after <= 0 || after >= before) return null;
  return Math.round((1 - after / before) * 100);
}
