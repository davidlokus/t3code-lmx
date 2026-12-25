// fork: OpenViking memory tool parsing for the timeline (tool-call-ui-polish).
// Pure and defensive: every parser narrows from `unknown`, never throws, and returns null when a
// payload is not an OpenViking call, so callers fall back to the generic tool card.

import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { isOpenVikingToolName, parseOpenVikingShellCommand } from "@t3tools/shared/ompUri";

type OpenVikingOpKind = "read" | "search" | "rule_search" | "remember" | "other";

export type OpenVikingCallKind =
  | "read"
  | "search"
  | "rule_search"
  | "remember"
  | "help"
  | "batch"
  | "generic";

export interface OpenVikingOp {
  /** Operation name without the `openviking_` or MCP prefix, such as `find` or `rule_search`. */
  readonly name: string;
  readonly kind: OpenVikingOpKind;
  readonly help: boolean;
  readonly exitCode: number | null;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface OpenVikingCall {
  readonly source: "omp" | "mcp" | "shell";
  readonly kind: OpenVikingCallKind;
  readonly ops: ReadonlyArray<OpenVikingOp>;
  readonly command: string | null;
  /** The agent's own one-line reason for the call, when it gave one. */
  readonly intent: string | null;
  readonly exitCode: number | null;
  readonly failed: boolean;
}

export interface ParsedVikingUri {
  readonly fullUri: string;
  readonly shortTitle: string;
  readonly category: string | null;
}

export interface OpenVikingDocument extends ParsedVikingUri {
  readonly markdown: string;
}

export interface OpenVikingHit extends ParsedVikingUri {
  readonly score: string | null;
  readonly contextType: string | null;
  readonly tags: ReadonlyArray<string>;
  readonly snippet: string;
}

export type OpenVikingSection =
  | { readonly kind: "read"; readonly documents: ReadonlyArray<OpenVikingDocument> }
  | {
      readonly kind: "search";
      readonly totalCount: number | null;
      readonly hits: ReadonlyArray<OpenVikingHit>;
    }
  | {
      readonly kind: "rule_search";
      readonly protocolText: string | null;
      readonly rulesBody: string;
      readonly ruleCount: number | null;
    }
  | {
      readonly kind: "remember";
      readonly receipt: string;
      readonly taskId: string | null;
    }
  | { readonly kind: "help"; readonly tool: string; readonly text: string }
  | { readonly kind: "text"; readonly text: string };

export interface OpenVikingOutput {
  readonly sections: ReadonlyArray<OpenVikingSection>;
  readonly uriGuardNotice: string | null;
  readonly sourceFooter: string | null;
  readonly notes: ReadonlyArray<string>;
}

export type PrivacySegment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "privacy"; readonly raw: string };

const MCP_OPENVIKING_SOURCE = /^mcp:openviking(?:[-_.][a-z0-9_.-]*)?$/iu;
const MCP_OP_NAME = /^mcp__[^_].*?__([a-z][a-z0-9_]*)$/iu;
const SERVER_OP_NAME = /^openviking[a-z0-9_-]*?[:/.]([a-z][a-z0-9_]*)$/iu;
const BRIDGE_OP_NAME = /^openviking_([a-z][a-z0-9_]*)$/iu;
const PRIVACY_TOKEN = /\{\{ov_privacy:[^{}\r\n]*\}\}/gu;
const URI_GUARD_START = /(?:^|\n)\[OpenViking memory plugin\][^\n]*/u;
const TRAILING_NOTE =
  /^(?:\[(?:OpenViking\]|Some lines truncated|took |exit code )[^\n]*|Use the read tool to expand a URI\.)$/u;
const SOURCE_FOOTER = /^\*OpenViking · [^\n*]+\*$/u;
const READ_HEADER = /^=== (viking:\/\/.+?) ===$/u;
const SEARCH_HEADER = /^Found (\d+) items?(?:\(s\))?:$/u;
const SEARCH_EMPTY = /^No matching context found\.$/u;
const RULES_HEADER = /^# Applicable OpenViking Rules\s*$/u;
const REMEMBER_RECEIPT = /^Submitted \d+ message\(s\) for memory extraction/u;
const HELP_HEADER = /^(openviking_[a-z][a-z0-9_]*) — /u;
const SEARCH_HIT = /^- \[([^\]\s]+) (\d+(?:\.\d+)?%)\] (viking:\/\/.+?)(?: tags=(\[.*\]))?\s*$/u;
const CONTEXT_HIT = /^<memory uri="([^"]+)"([^>]*)>\s*$/u;
const MAX_OUTPUT_CHARS = 400_000;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function safeExitCode(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function opKind(name: string): OpenVikingOpKind {
  if (name === "read") return "read";
  if (name === "find" || name === "search") return "search";
  if (name === "rule_search") return "rule_search";
  if (name === "remember") return "remember";
  return "other";
}

function makeOp(
  rawName: string,
  help: boolean,
  exitCode: number | null,
  args: Record<string, unknown>,
): OpenVikingOp {
  const name = (BRIDGE_OP_NAME.exec(rawName)?.[1] ?? rawName).toLowerCase();
  return { name, kind: opKind(name), help, exitCode, args };
}

function callKind(ops: ReadonlyArray<OpenVikingOp>): OpenVikingCallKind {
  const names = new Set(ops.map((op) => op.name));
  if (ops.length > 0 && ops.every((op) => op.help)) return "help";
  if (names.size !== 1 || ops.some((op) => op.help)) return "batch";
  const kind = ops[0]!.kind;
  return kind === "other" ? "generic" : kind;
}

function finishCall(
  source: OpenVikingCall["source"],
  ops: ReadonlyArray<OpenVikingOp>,
  command: string | null,
  intent: string | null,
  itemExitCode: number | null,
  itemFailed: boolean,
): OpenVikingCall | null {
  if (ops.length === 0) return null;
  const exitCode =
    itemExitCode !== null && itemExitCode !== 0
      ? itemExitCode
      : (ops.find((op) => op.exitCode !== null && op.exitCode !== 0)?.exitCode ??
        itemExitCode ??
        ops.find((op) => op.exitCode !== null)?.exitCode ??
        null);
  return {
    source,
    kind: callKind(ops),
    ops,
    command,
    intent,
    exitCode,
    failed: itemFailed || (exitCode !== null && exitCode !== 0),
  };
}

function projectedOps(value: unknown): OpenVikingOp[] | null {
  if (!Array.isArray(value)) return null;
  const ops: OpenVikingOp[] = [];
  for (const entry of value) {
    const tool = nonEmptyString(asRecord(entry)?.tool);
    if (tool === null || !BRIDGE_OP_NAME.test(tool)) return null;
    const record = asRecord(entry)!;
    ops.push(
      makeOp(
        tool,
        record.mode === "help",
        safeExitCode(record.exitCode),
        asRecord(record.args) ?? {},
      ),
    );
  }
  return ops;
}

function flagName(word: string): string | null {
  const match = /^--?([a-z][a-z0-9-]*)$/iu.exec(word);
  return match ? match[1]!.replaceAll("-", "_").toLowerCase() : null;
}

/** Turns bridge CLI words into the structured MCP arguments the op would receive. */
function shellArgs(name: string, words: ReadonlyArray<string>): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const positional: string[] = [];
  let flag: string | null = null;
  const push = (key: string, value: unknown) => {
    const previous = args[key];
    args[key] =
      previous === undefined || previous === true
        ? value
        : Array.isArray(previous)
          ? [...previous, value]
          : [previous, value];
  };
  for (const word of words) {
    const nextFlag = word.startsWith("-") && word.length > 1 ? flagName(word) : null;
    if (nextFlag === "j" || nextFlag === "json") {
      flag = "__json";
      continue;
    }
    if (nextFlag !== null) {
      flag = nextFlag;
      if (args[flag] === undefined) args[flag] = true;
      continue;
    }
    if (flag === "__json") {
      try {
        Object.assign(args, asRecord(JSON.parse(word)) ?? {});
      } catch {
        positional.push(word);
      }
      flag = null;
      continue;
    }
    if (flag !== null) {
      push(flag, word);
      if (flag !== "uris") flag = null;
      continue;
    }
    positional.push(word);
  }
  if (typeof args.uris === "string") args.uris = [args.uris];
  if (positional.length > 0) {
    const kind = opKind(name);
    if (kind === "search" && args.query === undefined) args.query = positional[0];
    else if (kind === "rule_search" && args.task_context === undefined) {
      args.task_context = positional[0];
    } else if (kind === "read") {
      const uris = Array.isArray(args.uris) ? args.uris : [];
      args.uris = [...uris, ...positional];
    } else if (args.uri === undefined && positional[0]!.startsWith("viking://")) {
      args.uri = positional[0];
    }
  }
  return args;
}

function mcpOpName(toolName: string): string | null {
  const trimmed = toolName.trim();
  return (
    (
      MCP_OP_NAME.exec(trimmed)?.[1] ??
      SERVER_OP_NAME.exec(trimmed)?.[1] ??
      BRIDGE_OP_NAME.exec(trimmed)?.[1] ??
      (/^[a-z][a-z0-9_]*$/iu.test(trimmed) ? trimmed : null)
    )?.toLowerCase() ?? null
  );
}

/** An item title that is the agent's intent rather than a tool name such as `bash`. */
function itemIntent(title: string | null): string | null {
  const trimmed = nonEmptyString(title);
  if (trimmed === null || /^(?:bash|openviking_[a-z_]+)$/iu.test(trimmed)) return null;
  return trimmed;
}

/**
 * Detects an OpenViking memory call: an OMP-projected `dynamic_tool`, a direct MCP `dynamic_tool`
 * (Claude, Codex, Antigravity, OpenCode), or a historical OMP `command_execution` whose command
 * is nothing but `openviking_*` bridge calls.
 */
export function detectOpenVikingCall(
  item: OrchestrationV2TurnItem | null | undefined,
): OpenVikingCall | null {
  if (!item) return null;
  if (item.type === "command_execution") {
    const calls = parseOpenVikingShellCommand(item.input);
    if (calls === null) return null;
    const ops = calls.map((call) =>
      makeOp(
        call.tool,
        call.words.includes("--help") || call.words.includes("-h"),
        null,
        shellArgs(BRIDGE_OP_NAME.exec(call.tool)?.[1] ?? call.tool, call.words),
      ),
    );
    return finishCall(
      "shell",
      ops,
      item.input,
      itemIntent(item.title),
      safeExitCode(item.exitCode),
      item.status === "failed",
    );
  }
  if (item.type !== "dynamic_tool") return null;
  const failed = item.status === "failed";
  const toolName = item.toolName ?? "";
  const input = asRecord(item.input);
  const structured = asRecord(asRecord(asRecord(item.output)?.structuredContent)?.openviking);
  const projected = projectedOps(structured?.ops) ?? projectedOps(input?.ops);
  if (projected !== null && (structured !== undefined || /^openviking_/iu.test(toolName))) {
    return finishCall(
      "omp",
      projected,
      nonEmptyString(input?.command),
      nonEmptyString(input?.i) ?? itemIntent(item.title),
      safeExitCode(structured?.exitCode),
      failed,
    );
  }
  const fromSource = MCP_OPENVIKING_SOURCE.test(item.toolSource?.key ?? "");
  if (!fromSource && !isOpenVikingToolName(toolName)) return null;
  const name = mcpOpName(toolName);
  if (name === null) return null;
  const args = input ?? {};
  return finishCall("mcp", [makeOp(name, false, null, args)], null, null, null, failed);
}

function stringList(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) =>
    typeof entry === "string" && entry.trim() ? [entry.trim()] : [],
  );
}

/** Every `viking://` URI the call's read ops name, in order and without duplicates. */
export function openVikingReadUris(call: OpenVikingCall): ReadonlyArray<string> {
  const uris = call.ops.flatMap((op) =>
    op.kind === "read" && !op.help ? [...stringList(op.args.uris), ...stringList(op.args.uri)] : [],
  );
  return [...new Set(uris)];
}

/** The first non-empty string argument of the given key across the call's executable ops. */
export function openVikingArg(call: OpenVikingCall, key: string): string | null {
  for (const op of call.ops) {
    if (op.help) continue;
    const value = nonEmptyString(op.args[key]);
    if (value !== null) return value;
  }
  return null;
}

export interface OpenVikingMemoryEntry {
  readonly role: string | null;
  readonly content: string;
}

/** The messages a remember op submits for extraction. */
export function openVikingRememberEntries(
  call: OpenVikingCall,
): ReadonlyArray<OpenVikingMemoryEntry> {
  return call.ops.flatMap((op) => {
    if (op.kind !== "remember" || op.help) return [];
    const messages = Array.isArray(op.args.messages) ? op.args.messages : [];
    const entries = messages.flatMap((message) => {
      const record = asRecord(message);
      const content = nonEmptyString(record?.content);
      return content === null ? [] : [{ role: nonEmptyString(record?.role), content }];
    });
    const single = nonEmptyString(op.args.content) ?? nonEmptyString(op.args.text);
    return entries.length > 0 || single === null ? entries : [{ role: null, content: single }];
  });
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const URI_ROOTS: ReadonlySet<string> = new Set(["memories", "resources", "skills", "peers"]);

/** `viking://user/u/memories/experiences/Report.md` → `{ category: "experiences", shortTitle: "Report" }`. */
export function formatShortVikingUri(uri: string): ParsedVikingUri {
  const fullUri = uri.trim();
  const rest = fullUri.replace(/^viking:\/\//iu, "").replace(/[?#].*$/u, "");
  const segments = rest
    .split("/")
    .filter((segment) => segment.length > 0)
    .map(decodeSegment);
  if (segments.length === 0) return { fullUri, shortTitle: fullUri, category: null };
  let leafIndex = segments.length - 1;
  if (segments[leafIndex]!.startsWith(".") && leafIndex > 0) leafIndex -= 1;
  const leaf = segments[leafIndex]!.replace(/\.md$/iu, "");
  let category: string | null = null;
  for (let index = leafIndex - 1; index >= 0; index -= 1) {
    if (URI_ROOTS.has(segments[index]!.toLowerCase())) {
      category =
        segments[index + 1] !== undefined && index + 1 < leafIndex ? segments[index + 1]! : null;
      category ??= segments[index]!;
      break;
    }
  }
  if (category === null && leafIndex > 0) category = segments[leafIndex - 1]!;
  return { fullUri, shortTitle: leaf.length > 0 ? leaf : fullUri, category };
}

/** Splits `{{ov_privacy:…}}` placeholders from plain text; joining every segment gives the input. */
export function splitPrivacyTokens(text: string): ReadonlyArray<PrivacySegment> {
  const segments: PrivacySegment[] = [];
  let last = 0;
  for (const match of text.matchAll(PRIVACY_TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) segments.push({ kind: "text", text: text.slice(last, index) });
    segments.push({ kind: "privacy", raw: match[0] });
    last = index + match[0].length;
  }
  if (last < text.length) segments.push({ kind: "text", text: text.slice(last) });
  return segments;
}

/** Replaces privacy placeholders with an inline-code label for Markdown rendering. */
export function maskPrivacyTokensForMarkdown(text: string, label: string): string {
  return text.replace(PRIVACY_TOKEN, `\`${label.replaceAll("`", "")}\``);
}

function parseTags(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return stringList(parsed);
  } catch {
    return [];
  }
}

function dedentSnippet(lines: ReadonlyArray<string>): string {
  return lines
    .map((line) => (line.startsWith("    ") ? line.slice(4) : line))
    .join("\n")
    .trim();
}

function parseSearchHits(lines: ReadonlyArray<string>): OpenVikingHit[] | null {
  const hits: OpenVikingHit[] = [];
  let current: { header: RegExpExecArray; body: string[] } | null = null;
  const flush = () => {
    if (current === null) return;
    const [, contextType, score, uri, tags] = current.header;
    hits.push({
      ...formatShortVikingUri(uri!),
      score: score ?? null,
      contextType: contextType ?? null,
      tags: parseTags(tags),
      snippet: dedentSnippet(current.body),
    });
  };
  for (const line of lines) {
    const header = SEARCH_HIT.exec(line);
    if (header !== null) {
      flush();
      current = { header, body: [] };
    } else if (current !== null) {
      current.body.push(line);
    } else if (line.trim().length > 0) {
      return null;
    }
  }
  flush();
  return hits;
}

function percentScore(value: string | undefined): string | null {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return `${Math.round(number <= 1 ? number * 100 : number)}%`;
}

function parseContextHits(lines: ReadonlyArray<string>): OpenVikingHit[] {
  const hits: OpenVikingHit[] = [];
  let index = 0;
  while (index < lines.length) {
    const header = CONTEXT_HIT.exec(lines[index]!);
    if (header === null) {
      index += 1;
      continue;
    }
    const attributes = header[2] ?? "";
    const body: string[] = [];
    index += 1;
    while (index < lines.length && lines[index] !== "</memory>") {
      body.push(lines[index]!);
      index += 1;
    }
    index += 1;
    hits.push({
      ...formatShortVikingUri(header[1]!),
      score: percentScore(/\bscore="([^"]*)"/u.exec(attributes)?.[1]),
      contextType: /\btype="([^"]*)"/u.exec(attributes)?.[1] ?? null,
      tags: [],
      snippet: body.join("\n").trim(),
    });
  }
  return hits;
}

function parseRules(lines: ReadonlyArray<string>): OpenVikingSection {
  const body = lines.slice(1);
  const matchedIndex = body.findIndex((line) => /^Matched \d+ active Rule/u.test(line));
  const protocolEnd = matchedIndex === -1 ? -1 : matchedIndex;
  const protocolText = protocolEnd > 0 ? body.slice(0, protocolEnd).join("\n").trim() : null;
  const rulesLines = protocolEnd === -1 ? body : body.slice(protocolEnd);
  const ruleCount =
    matchedIndex === -1 ? null : Number(/^Matched (\d+)/u.exec(body[matchedIndex]!)?.[1]);
  return {
    kind: "rule_search",
    protocolText: protocolText || null,
    rulesBody: rulesLines.join("\n").trim(),
    ruleCount: ruleCount !== null && Number.isSafeInteger(ruleCount) ? ruleCount : null,
  };
}

type SectionStart = "read" | "search" | "search-empty" | "context" | "rules" | "remember" | "help";

function sectionStart(line: string): SectionStart | null {
  if (READ_HEADER.test(line)) return "read";
  if (SEARCH_HEADER.test(line)) return "search";
  if (SEARCH_EMPTY.test(line)) return "search-empty";
  if (CONTEXT_HIT.test(line)) return "context";
  if (RULES_HEADER.test(line)) return "rules";
  if (REMEMBER_RECEIPT.test(line)) return "remember";
  if (HELP_HEADER.test(line)) return "help";
  return null;
}

function buildSection(start: SectionStart | null, lines: string[]): OpenVikingSection | null {
  const text = lines.join("\n").trim();
  if (start === null) return text.length === 0 ? null : { kind: "text", text };
  switch (start) {
    case "read": {
      const uri = READ_HEADER.exec(lines[0]!)![1]!;
      const markdown = lines.slice(1).join("\n").trim();
      return { kind: "read", documents: [{ ...formatShortVikingUri(uri), markdown }] };
    }
    case "search": {
      const totalCount = Number(SEARCH_HEADER.exec(lines[0]!)![1]);
      const hits = parseSearchHits(lines.slice(1));
      return hits === null
        ? { kind: "text", text }
        : {
            kind: "search",
            totalCount: Number.isSafeInteger(totalCount) ? totalCount : null,
            hits,
          };
    }
    case "search-empty":
      return lines.slice(1).some((line) => line.trim().length > 0)
        ? { kind: "text", text }
        : { kind: "search", totalCount: 0, hits: [] };
    case "context": {
      const hits = parseContextHits(lines);
      return { kind: "search", totalCount: hits.length, hits };
    }
    case "rules":
      return parseRules(lines);
    case "remember":
      return {
        kind: "remember",
        receipt: text,
        taskId: /\btask_id=([^)\s,]+)/u.exec(text)?.[1] ?? null,
      };
    case "help":
      return { kind: "help", tool: HELP_HEADER.exec(lines[0]!)![1]!, text };
  }
}

/** Consecutive `=== viking://… ===` documents form one read section. */
function mergeReadSections(sections: ReadonlyArray<OpenVikingSection>): OpenVikingSection[] {
  const merged: OpenVikingSection[] = [];
  for (const section of sections) {
    const previous = merged.at(-1);
    if (section.kind === "read" && previous?.kind === "read") {
      merged[merged.length - 1] = {
        kind: "read",
        documents: [...previous.documents, ...section.documents],
      };
    } else {
      merged.push(section);
    }
  }
  return merged;
}

/**
 * Splits OpenViking tool output into typed sections. The plugin's URI guard notice, trailing
 * truncation notes and the source footer are moved out of the body, never dropped.
 */
export function parseOpenVikingOutput(text: string | null | undefined): OpenVikingOutput {
  const source =
    typeof text === "string" ? text.slice(0, MAX_OUTPUT_CHARS).replace(/\r\n?/gu, "\n") : "";
  let body = source;
  let uriGuardNotice: string | null = null;
  const guard = URI_GUARD_START.exec(body);
  if (guard !== null) {
    uriGuardNotice = body.slice(guard.index).trim();
    body = body.slice(0, guard.index);
  }
  const lines = body.split("\n");
  const notes: string[] = [];
  let sourceFooter: string | null = null;
  while (lines.length > 0) {
    const last = lines.at(-1)!.trim();
    if (last.length === 0) {
      lines.pop();
    } else if (TRAILING_NOTE.test(last)) {
      notes.unshift(last);
      lines.pop();
    } else if (sourceFooter === null && SOURCE_FOOTER.test(last)) {
      sourceFooter = last.slice(1, -1).trim();
      lines.pop();
    } else {
      break;
    }
  }
  const raw: OpenVikingSection[] = [];
  let start: SectionStart | null = null;
  let current: string[] = [];
  for (const line of lines) {
    const next = sectionStart(line);
    // Context hits stay one section; a new <memory> tag only opens a section after other text.
    if (next !== null && !(next === "context" && start === "context")) {
      const section = buildSection(start, current);
      if (section !== null) raw.push(section);
      start = next;
      current = [line];
    } else {
      current.push(line);
    }
  }
  const section = buildSection(start, current);
  if (section !== null) raw.push(section);
  return { sections: mergeReadSections(raw), uriGuardNotice, sourceFooter, notes };
}
