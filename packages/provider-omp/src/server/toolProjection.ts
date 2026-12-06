import { parseOpenVikingShellCommand } from "@t3tools/shared/ompUri";
import {
  piRecordField as recordField,
  piRecordNumber as recordNumber,
  piRecordString as recordString,
  type PiRpcRecord,
} from "@t3tools/provider-pi/server/rpc";

const MAX_TRACKED_TOOL_CALLS = 4_096;
const MAX_FILE_SEARCH_RESULTS = 200;
const MAX_WEB_SEARCH_RESULTS = 20;
const MAX_PREVIEW_CHARS = 300;
const MAX_SNIPPET_CHARS = 400;
const MAX_TITLE_CHARS = 120;
const MAX_PLAN_MARKDOWN_CHARS = 100_000;
const MAX_DIAGNOSTIC_MESSAGES = 20;
const MAX_DIAGNOSTIC_CHARS = 500;
const MAX_EVAL_CELLS = 20;
const MAX_EVAL_CELL_CHARS = 2_000;
const MAX_WAIT_JOBS = 20;
const MAX_OPENVIKING_OPS = 20;
const MAX_OPENVIKING_ARG_CHARS = 4_000;
const MAX_OPENVIKING_ARG_ITEMS = 50;
const MAX_OPENVIKING_ARG_DEPTH = 4;
const MAX_OPENVIKING_COMMAND_CHARS = 16_000;

/** What the protocol layer already knows when a tool call ends. */
export interface OmpToolEndContext {
  /** `projectOmpTodoWrite` produced a valid `t3.todo_list_update` for this call. */
  readonly projectedTodo: boolean;
  /** A subagent card was tracked for this call, by subscription or by task result. */
  readonly projectedSubagent: boolean;
  /** The turn resolved at least one `ask`/`form` dialog for this call. */
  readonly resolvedAskDialog: boolean;
}

export interface OmpToolProjection {
  /** Normalized frames the Pi adapter should see instead of the raw omp frame. */
  readonly frames: ReadonlyArray<PiRpcRecord>;
  /** True when the raw `tool_execution_*` frame must not reach the adapter at all. */
  readonly suppressRaw: boolean;
}

const PASS_THROUGH: OmpToolProjection = { frames: [], suppressRaw: false };

/** What the projector remembers about a live call. */
interface TrackedCall {
  readonly toolName: string;
  readonly args: unknown;
  /** A raw frame for this call already reached the adapter, so its row is on screen. */
  rawShown: boolean;
}

const NOTHING_PROJECTED: OmpToolEndContext = {
  projectedTodo: false,
  projectedSubagent: false,
  resolvedAskDialog: false,
};

const truncate = (value: string, max: number): string =>
  value.length <= max ? value : `${value.slice(0, max - 1)}…`;

const singleLine = (value: string, max = MAX_TITLE_CHARS): string =>
  truncate(value.replace(/\s+/g, " ").trim(), max);

const nonEmpty = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
};

const finiteCount = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

const positiveLine = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isSafeInteger(value) && value >= 1 ? value : undefined;

const arrayField = (input: unknown, key: string): ReadonlyArray<unknown> => {
  const value = recordField(input, key);
  return Array.isArray(value) ? value : [];
};

const textContent = (result: unknown): string => {
  const content = recordField(result, "content");
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      recordField(block, "type") === "text" ? (recordString(block, "text") ?? "") : "",
    )
    .join("");
};

/**
 * Counts added and removed lines for both omp's hashline diffs (` 736|…`, `+737|…`, `-2|…`) and
 * standard unified diffs, skipping the `+++`/`---` file headers that would otherwise count twice.
 */
function diffStats(diff: string): { readonly additions: number; readonly deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
}

/** `local://PLAN.md`, `local://*_PLAN.md` and `local://*-plan.md`, case-insensitively. */
function isOmpPlanPath(path: string | undefined): boolean {
  if (path === undefined) return false;
  return /^local:\/\/(?:[^\s]*[_-])?plan\.md$/i.test(path.trim());
}

/** omp's patch `input` may name its first file on a `*** Update File:`/`+++ b/` header line. */
function pathFromPatchInput(input: string | undefined): string | undefined {
  if (input === undefined) return undefined;
  const header = /^(?:\*\*\* (?:Update|Add|Delete) File:|\+\+\+ (?:b\/)?)(\S+)/m.exec(input);
  return nonEmpty(header?.[1]);
}

function fileSearchResults(results: ReadonlyArray<PiRpcRecord>): ReadonlyArray<PiRpcRecord> {
  return results.slice(0, MAX_FILE_SEARCH_RESULTS);
}

function grepResults(details: unknown, content: string): ReadonlyArray<PiRpcRecord> {
  const results: PiRpcRecord[] = [];
  for (const line of content.split("\n")) {
    if (results.length >= MAX_FILE_SEARCH_RESULTS) break;
    const match = /^(\S[^:]*):(\d+):(.*)$/.exec(line);
    if (match === null) continue;
    const fileName = nonEmpty(match[1]);
    if (fileName === undefined) continue;
    const lineNumber = positiveLine(Number.parseInt(match[2] ?? "", 10));
    results.push({
      fileName,
      ...(lineNumber === undefined ? {} : { line: lineNumber }),
      ...(match[3]?.trim() ? { preview: truncate(match[3].trim(), MAX_PREVIEW_CHARS) } : {}),
    });
  }
  if (results.length > 0) return fileSearchResults(results);
  for (const entry of arrayField(details, "fileMatches")) {
    if (results.length >= MAX_FILE_SEARCH_RESULTS) break;
    const fileName = nonEmpty(recordString(entry, "path"));
    if (fileName !== undefined) results.push({ fileName });
  }
  return fileSearchResults(results);
}

function findResults(details: unknown): ReadonlyArray<PiRpcRecord> {
  const results: PiRpcRecord[] = [];
  for (const hit of arrayField(details, "hits")) {
    if (results.length >= MAX_FILE_SEARCH_RESULTS) break;
    const fileName = nonEmpty(recordString(hit, "rel") ?? recordString(hit, "path"));
    if (fileName === undefined) continue;
    const ranges = arrayField(hit, "ranges");
    if (ranges.length === 0) {
      results.push({ fileName });
      continue;
    }
    for (const range of ranges) {
      if (results.length >= MAX_FILE_SEARCH_RESULTS) break;
      // omp reports 0-based range starts, while a projected line must be a positive integer.
      const rawStart = recordNumber(range, "start");
      const line =
        rawStart !== undefined && Number.isSafeInteger(rawStart) && rawStart >= 0
          ? Math.max(1, rawStart)
          : undefined;
      const snippet = nonEmpty(recordString(range, "snippet"));
      results.push({
        fileName,
        ...(line === undefined ? {} : { line }),
        ...(snippet === undefined ? {} : { preview: truncate(snippet, MAX_PREVIEW_CHARS) }),
      });
    }
  }
  return fileSearchResults(results);
}

function webSearchResults(details: unknown): ReadonlyArray<PiRpcRecord> {
  const sources = arrayField(recordField(details, "response"), "sources");
  const results: PiRpcRecord[] = [];
  for (const source of sources) {
    if (results.length >= MAX_WEB_SEARCH_RESULTS) break;
    const url = nonEmpty(recordString(source, "url"));
    if (url === undefined) continue;
    const title = nonEmpty(recordString(source, "title"));
    const snippet = nonEmpty(recordString(source, "snippet"));
    results.push({
      ...(title === undefined ? {} : { title }),
      url,
      ...(snippet === undefined ? {} : { snippet: truncate(snippet, MAX_SNIPPET_CHARS) }),
    });
  }
  return results;
}

function imageContentBlocks(result: unknown): ReadonlyArray<PiRpcRecord> {
  const content = recordField(result, "content");
  if (!Array.isArray(content)) return [];
  return content.filter(
    (block): block is PiRpcRecord =>
      block !== null &&
      typeof block === "object" &&
      !Array.isArray(block) &&
      recordField(block, "type") === "image",
  );
}

function structuredOutput(
  text: string,
  structuredContent: PiRpcRecord,
  result?: unknown,
): PiRpcRecord {
  const content: PiRpcRecord[] = text.length > 0 ? [{ type: "text", text }] : [];
  content.push(...imageContentBlocks(result));
  return {
    content,
    structuredContent,
  };
}

function readMetadata(args: unknown, details: unknown): PiRpcRecord {
  const path = recordString(args, "path") ?? recordString(details, "resolvedPath");
  const isDirectory = recordField(details, "isDirectory") === true;
  const finalUrl = nonEmpty(recordString(details, "finalUrl") ?? recordString(details, "url"));
  const contentType = nonEmpty(recordString(details, "contentType"));
  const totalLines = finiteCount(recordNumber(details, "totalLines"));
  const fileSize = finiteCount(recordNumber(details, "fileSize"));
  const truncated = recordField(details, "truncated") === true;
  return {
    ompRead: {
      ...(path === undefined ? {} : { path: truncate(path, 4_096) }),
      ...(isDirectory ? { isDirectory } : {}),
      ...(finalUrl === undefined ? {} : { finalUrl: truncate(finalUrl, 2_048) }),
      ...(contentType === undefined ? {} : { contentType: truncate(contentType, 256) }),
      ...(totalLines === undefined ? {} : { totalLines }),
      ...(fileSize === undefined ? {} : { fileSize }),
      ...(truncated ? { truncated } : {}),
    },
  };
}

function evalMetadata(args: unknown, details: unknown): PiRpcRecord {
  const language = nonEmpty(recordString(details, "language") ?? recordString(args, "language"));
  const title = nonEmpty(recordString(args, "title"));
  const isError = recordField(details, "isError") === true;
  const cells: PiRpcRecord[] = [];
  for (const cell of arrayField(details, "cells")) {
    if (cells.length >= MAX_EVAL_CELLS) break;
    const index = finiteCount(recordNumber(cell, "index"));
    if (index === undefined) continue;
    const cellTitle = nonEmpty(recordString(cell, "title"));
    const cellLanguage = nonEmpty(recordString(cell, "language"));
    const code = nonEmpty(recordString(cell, "code"));
    const output = nonEmpty(recordString(cell, "output"));
    const status = nonEmpty(recordString(cell, "status"));
    const exitCode = recordNumber(cell, "exitCode");
    const durationMs = finiteCount(recordNumber(cell, "durationMs"));
    cells.push({
      index,
      ...(cellTitle === undefined ? {} : { title: truncate(cellTitle, MAX_TITLE_CHARS) }),
      ...(cellLanguage === undefined ? {} : { language: truncate(cellLanguage, 64) }),
      ...(code === undefined ? {} : { code: truncate(code, MAX_EVAL_CELL_CHARS) }),
      ...(output === undefined ? {} : { output: truncate(output, MAX_EVAL_CELL_CHARS) }),
      ...(status === undefined ? {} : { status: truncate(status, 64) }),
      ...(exitCode === undefined || !Number.isSafeInteger(exitCode) ? {} : { exitCode }),
      ...(durationMs === undefined ? {} : { durationMs }),
    });
  }
  return {
    ompEval: {
      ...(language === undefined ? {} : { language: truncate(language, 64) }),
      ...(title === undefined ? {} : { title: truncate(title, MAX_TITLE_CHARS) }),
      ...(isError ? { isError } : {}),
      ...(cells.length === 0 ? {} : { cells }),
    },
  };
}

function waitMetadata(details: unknown): PiRpcRecord {
  const jobs: PiRpcRecord[] = [];
  for (const job of arrayField(details, "jobs")) {
    if (jobs.length >= MAX_WAIT_JOBS) break;
    const id = nonEmpty(recordString(job, "id") ?? recordString(job, "jobId"));
    const type = nonEmpty(recordString(job, "type"));
    const label = nonEmpty(recordString(job, "label"));
    const status = nonEmpty(recordString(job, "status"));
    const durationMs = finiteCount(recordNumber(job, "durationMs"));
    const error = nonEmpty(recordString(job, "errorText") ?? recordString(job, "error"));
    jobs.push({
      ...(id === undefined ? {} : { id: truncate(id, 256) }),
      ...(type === undefined ? {} : { type: truncate(type, 64) }),
      ...(label === undefined ? {} : { label: truncate(label, MAX_TITLE_CHARS) }),
      ...(status === undefined ? {} : { status: truncate(status, 64) }),
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(error === undefined ? {} : { error: truncate(error, MAX_DIAGNOSTIC_CHARS) }),
    });
  }
  const waited = recordField(details, "waited") === true;
  const interrupted = recordField(details, "interrupted") === true;
  return {
    ompWait: {
      ...(waited ? { waited } : {}),
      ...(interrupted ? { interrupted } : {}),
      jobs,
    },
  };
}

function skillMetadata(args: unknown, details: unknown): PiRpcRecord {
  const action = nonEmpty(recordString(args, "action") ?? recordString(details, "action"));
  const name = nonEmpty(recordString(args, "name") ?? recordString(details, "name"));
  const skill = nonEmpty(recordString(args, "skill") ?? recordString(details, "skill"));
  return {
    ompSkillMeta: {
      ...(action === undefined ? {} : { action: truncate(action, 64) }),
      ...(name === undefined ? {} : { name: truncate(name, 256) }),
      ...(skill === undefined ? {} : { skill: truncate(skill, 256) }),
    },
  };
}

/** A bounded, JSON-safe copy of an OpenViking op's structured arguments. */
function boundedOpenVikingArg(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return truncate(value, MAX_OPENVIKING_ARG_CHARS);
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean" || value === null) return value;
  if (depth >= MAX_OPENVIKING_ARG_DEPTH) return undefined;
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_OPENVIKING_ARG_ITEMS)
      .map((entry) => boundedOpenVikingArg(entry, depth + 1))
      .filter((entry) => entry !== undefined);
  }
  if (typeof value !== "object") return undefined;
  const bounded: PiRpcRecord = {};
  for (const [key, entry] of Object.entries(value).slice(0, MAX_OPENVIKING_ARG_ITEMS)) {
    const next = boundedOpenVikingArg(entry, depth + 1);
    if (next !== undefined) bounded[key] = next;
  }
  return bounded;
}

/**
 * The OpenViking ops of a bash call whose command is nothing but `openviking_*` bridge calls.
 * `details.toolCommands` lists bridge calls only, so the command itself must also be checked.
 */
function openVikingBashOps(args: unknown, details: unknown): ReadonlyArray<PiRpcRecord> | null {
  const toolCommands = recordField(details, "toolCommands");
  if (!Array.isArray(toolCommands) || toolCommands.length === 0) return null;
  if (parseOpenVikingShellCommand(recordString(args, "command")) === null) return null;
  const ops: PiRpcRecord[] = [];
  for (const entry of toolCommands) {
    const tool = nonEmpty(recordString(entry, "tool"));
    if (tool === undefined || !/^openviking_[a-z][a-z0-9_]*$/i.test(tool)) return null;
    if (ops.length >= MAX_OPENVIKING_OPS) continue;
    const mode = nonEmpty(recordString(entry, "mode"));
    const exitCode = recordNumber(entry, "exitCode");
    const opArgs = recordField(entry, "args");
    ops.push({
      tool: tool.toLowerCase(),
      ...(mode === undefined ? {} : { mode: truncate(mode, 32) }),
      ...(exitCode === undefined || !Number.isSafeInteger(exitCode) ? {} : { exitCode }),
      ...(opArgs === null || typeof opArgs !== "object" || Array.isArray(opArgs)
        ? {}
        : { args: boundedOpenVikingArg(opArgs) }),
    });
  }
  return ops;
}

/**
 * Projects omp's native tool payloads onto the generic `t3.*` frames the Pi adapter consumes.
 * Every omp-specific tool name and payload shape stops here.
 */
export class OmpToolProjector {
  readonly #calls = new Map<string, TrackedCall>();

  onToolStart(frame: PiRpcRecord): OmpToolProjection {
    const toolCallId = recordString(frame, "toolCallId");
    const toolName = recordString(frame, "toolName");
    if (toolCallId === undefined || toolName === undefined) return PASS_THROUGH;
    const args = frame["args"];
    const tracked = this.#remember(toolCallId, toolName, args);
    if (this.#defers(toolName, args)) return { frames: [], suppressRaw: true };
    const projection = this.#project(frame, "start", toolName, args, undefined);
    if (!projection.suppressRaw) tracked.rawShown = true;
    return projection;
  }

  onToolUpdate(frame: PiRpcRecord): OmpToolProjection {
    const toolCallId = recordString(frame, "toolCallId");
    const toolName = recordString(frame, "toolName");
    if (toolCallId === undefined || toolName === undefined) return PASS_THROUGH;
    const tracked =
      this.#calls.get(toolCallId) ?? this.#remember(toolCallId, toolName, frame["args"]);
    const args = frame["args"] ?? tracked.args;
    if (this.#defers(toolName, args)) return { frames: [], suppressRaw: true };
    // bash keeps its native streaming channel: updates must reach `emitCommandOutputDelta`.
    if (toolName === "bash") {
      tracked.rawShown = true;
      return PASS_THROUGH;
    }
    const projection = this.#project(frame, "update", toolName, args, frame["partialResult"]);
    if (!projection.suppressRaw) tracked.rawShown = true;
    return projection;
  }

  onToolEnd(frame: PiRpcRecord, context: OmpToolEndContext = NOTHING_PROJECTED): OmpToolProjection {
    const toolCallId = recordString(frame, "toolCallId");
    const toolName = recordString(frame, "toolName");
    if (toolCallId === undefined || toolName === undefined) return PASS_THROUGH;
    const tracked = this.#calls.get(toolCallId);
    const args = frame["args"] ?? tracked?.args;
    const rawShown = tracked?.rawShown === true;
    this.#calls.delete(toolCallId);
    const isError = frame["isError"] === true;
    const result = frame["result"];
    if (toolName === "todo" || toolName === "todo_write") {
      const view = recordField(args, "op") === "view";
      return this.#shell(
        frame,
        toolName,
        args,
        rawShown,
        !isError && !view && context.projectedTodo,
      );
    }
    if (toolName === "task") {
      const asyncField = recordField(recordField(result, "details"), "async");
      const async =
        asyncField === true ||
        (asyncField !== null && typeof asyncField === "object" && !Array.isArray(asyncField));
      return this.#shell(
        frame,
        toolName,
        args,
        rawShown,
        !isError && (context.projectedSubagent || async),
      );
    }
    if (toolName === "ask") {
      return this.#shell(frame, toolName, args, rawShown, !isError && context.resolvedAskDialog);
    }
    return this.#project(frame, "end", toolName, args, result);
  }

  /**
   * A shell tool whose structured replacement exists loses its raw end frame. When the adapter
   * already shows that call's row, a terminal frame must still settle it, or the row spins forever.
   */
  #shell(
    frame: PiRpcRecord,
    toolName: string,
    args: unknown,
    rawShown: boolean,
    suppress: boolean,
  ): OmpToolProjection {
    if (!suppress) return PASS_THROUGH;
    return { frames: rawShown ? [this.#settle(frame, toolName, args)] : [], suppressRaw: true };
  }

  /** Settles a shown row without bringing back the payload its structured replacement already carries. */
  #settle(frame: PiRpcRecord, toolName: string, args: unknown): PiRpcRecord {
    const toolCallId = recordString(frame, "toolCallId") ?? "";
    const parentToolCallId = recordString(frame, "parentToolCallId");
    const intent = nonEmpty(recordString(args, "i"));
    return {
      type: "t3.tool_item_projection",
      phase: "end",
      toolCallId,
      ...(parentToolCallId === undefined ? {} : { parentToolCallId }),
      toolName,
      isError: false,
      item: {
        kind: "dynamic_tool",
        title: intent === undefined ? toolName : singleLine(intent),
        toolName,
        input: args ?? {},
      },
    };
  }

  /** Shell tools only reach the adapter once their structured replacement is known to exist. */
  #defers(toolName: string, args: unknown): boolean {
    // task and ask keep their start/update frames: their native progress and dialog rows are
    // what the adapter tracks, and only the redundant completed row is redundant.
    if (toolName === "todo" || toolName === "todo_write") {
      return recordField(args, "op") !== "view";
    }
    return false;
  }

  #remember(toolCallId: string, toolName: string, args: unknown): TrackedCall {
    if (this.#calls.size >= MAX_TRACKED_TOOL_CALLS && !this.#calls.has(toolCallId)) {
      const oldest = this.#calls.keys().next().value;
      if (oldest !== undefined) this.#calls.delete(oldest);
    }
    const tracked: TrackedCall = { toolName, args, rawShown: false };
    this.#calls.set(toolCallId, tracked);
    return tracked;
  }

  #project(
    frame: PiRpcRecord,
    phase: "start" | "update" | "end",
    toolName: string,
    args: unknown,
    result: unknown,
  ): OmpToolProjection {
    const toolCallId = recordString(frame, "toolCallId") ?? "";
    const isError = frame["isError"] === true;
    const details = recordField(result, "details");
    const outputText = textContent(result);
    const intent = nonEmpty(recordString(args, "i"));
    const title = intent === undefined ? toolName : singleLine(intent);
    const base = {
      type: "t3.tool_item_projection",
      phase,
      toolCallId,
      ...(recordString(frame, "parentToolCallId") === undefined
        ? {}
        : { parentToolCallId: recordString(frame, "parentToolCallId") }),
      toolName,
      isError,
    } satisfies PiRpcRecord;
    const frames: PiRpcRecord[] = [];

    if (toolName === "edit" || toolName === "write") {
      const perFile = arrayField(details, "perFileResults");
      const paths = perFile
        .map((entry) => nonEmpty(recordString(entry, "path")))
        .filter((path): path is string => path !== undefined);
      const argsPath = nonEmpty(recordString(args, "path") ?? recordString(args, "file_path"));
      const fileName =
        nonEmpty(recordString(details, "path")) ??
        paths[0] ??
        argsPath ??
        pathFromPatchInput(recordString(args, "input")) ??
        "file";
      const diffStr =
        recordString(details, "diff") ??
        recordString(perFile[0], "diff") ??
        (isError && outputText.trim().length > 0 ? outputText : undefined);
      const statsSource =
        recordString(details, "diff") ??
        perFile.map((entry) => recordString(entry, "diff") ?? "").join("\n");
      const { additions, deletions } = diffStats(statsSource);
      const changes =
        paths.length > 1 ? paths.map((path) => ({ operation: "update", path })) : undefined;
      frames.push({
        ...base,
        item: {
          kind: "file_change",
          title,
          fileName,
          ...(diffStr === undefined ? {} : { diffStr }),
          ...(additions === 0 && deletions === 0 ? {} : { additions, deletions }),
          ...(changes === undefined ? {} : { changes }),
        },
      });
      frames.push(
        ...this.#diagnostics(toolCallId, details, fileName),
        ...this.#plan(args, details),
      );
      return { frames, suppressRaw: true };
    }

    if (toolName === "grep" || toolName === "glob" || toolName === "find") {
      const pattern = nonEmpty(
        recordString(args, "pattern") ?? recordString(args, "query") ?? intent,
      );
      const results =
        toolName === "grep"
          ? grepResults(details, outputText)
          : toolName === "glob"
            ? fileSearchResults(
                arrayField(details, "files").flatMap((file) => {
                  const fileName = typeof file === "string" ? nonEmpty(file) : undefined;
                  return fileName === undefined ? [] : [{ fileName }];
                }),
              )
            : findResults(details);
      frames.push({
        ...base,
        item: {
          kind: "file_search",
          title,
          ...(pattern === undefined ? {} : { pattern: truncate(pattern, MAX_PREVIEW_CHARS) }),
          results,
        },
      });
      return { frames, suppressRaw: true };
    }

    if (toolName === "web_search") {
      const query = nonEmpty(recordString(args, "query"));
      frames.push({
        ...base,
        item: {
          kind: "web_search",
          title,
          ...(query === undefined ? {} : { patterns: [truncate(query, MAX_PREVIEW_CHARS)] }),
          results: webSearchResults(details),
        },
      });
      return { frames, suppressRaw: true };
    }

    if (toolName === "bash") {
      // fork: a bash call made only of OpenViking bridge calls is a memory tool, not a command.
      const openVikingOps = phase === "end" ? openVikingBashOps(args, details) : null;
      if (openVikingOps !== null) {
        const tools = [...new Set(openVikingOps.map((op) => recordString(op, "tool") ?? ""))];
        const openVikingTool = tools.length === 1 ? tools[0]! : "openviking_batch";
        const command = recordString(args, "command") ?? "";
        const exitCode = recordNumber(details, "exitCode");
        frames.push({
          ...base,
          item: {
            kind: "dynamic_tool",
            title: intent === undefined ? openVikingTool : singleLine(intent),
            toolName: openVikingTool,
            input: {
              command: truncate(command, MAX_OPENVIKING_COMMAND_CHARS),
              ops: openVikingOps,
              ...(intent === undefined ? {} : { i: singleLine(intent) }),
            },
            ...(result === undefined
              ? {}
              : {
                  output: structuredOutput(
                    outputText,
                    {
                      openviking: {
                        ops: openVikingOps,
                        ...(exitCode === undefined || !Number.isSafeInteger(exitCode)
                          ? {}
                          : { exitCode }),
                      },
                    },
                    result,
                  ),
                }),
          },
        });
        return { frames, suppressRaw: true };
      }
      // A bare bash call keeps its native frame so existing replays stay byte-identical.
      if (intent === undefined && recordField(args, "async") === undefined) return PASS_THROUGH;
      const exitCode = recordNumber(details, "exitCode");
      frames.push({
        ...base,
        item: {
          kind: "command_execution",
          title: singleLine(intent ?? nonEmpty(recordString(args, "name")) ?? "bash"),
          input: recordString(args, "command") ?? "",
          ...(outputText.length > 0 ? { output: outputText } : {}),
          ...(exitCode === undefined || !Number.isSafeInteger(exitCode) ? {} : { exitCode }),
          ...(recordField(args, "async") === true ? { monitor: true } : {}),
        },
      });
      return { frames, suppressRaw: true };
    }

    if (
      toolName === "read" ||
      toolName === "eval" ||
      toolName === "wait" ||
      toolName === "learn" ||
      toolName === "manage_skill"
    ) {
      const structuredContent =
        toolName === "read"
          ? readMetadata(args, details)
          : toolName === "eval"
            ? evalMetadata(args, details)
            : toolName === "wait"
              ? waitMetadata(details)
              : skillMetadata(args, details);
      frames.push({
        ...base,
        item: {
          kind: "dynamic_tool",
          title,
          toolName,
          input: args ?? {},
          ...(result === undefined
            ? {}
            : { output: structuredOutput(outputText, structuredContent, result) }),
        },
      });
      return { frames, suppressRaw: true };
    }

    return PASS_THROUGH;
  }

  /** A failed or empty diagnostic set adds nothing; the companion item only carries real messages. */
  #diagnostics(toolCallId: string, details: unknown, fileName: string): ReadonlyArray<PiRpcRecord> {
    const diagnostics = recordField(details, "diagnostics");
    const messages = arrayField(diagnostics, "messages")
      .map((message) => (typeof message === "string" ? nonEmpty(message) : undefined))
      .filter((message): message is string => message !== undefined)
      .slice(0, MAX_DIAGNOSTIC_MESSAGES)
      .map((message) => truncate(message, MAX_DIAGNOSTIC_CHARS));
    if (messages.length === 0) return [];
    const server = nonEmpty(recordString(diagnostics, "server"));
    const summary = nonEmpty(recordString(diagnostics, "summary"));
    return [
      {
        type: "t3.tool_item_projection",
        phase: "end",
        toolCallId: `${toolCallId}:lsp`,
        toolName: "lsp_diagnostics",
        isError: false,
        item: {
          kind: "dynamic_tool",
          title: `LSP: ${messages.length} diagnostic(s)`,
          toolName: "lsp_diagnostics",
          input: { path: fileName, ...(server === undefined ? {} : { server }) },
          output: structuredOutput(messages.join("\n"), {
            ompDiagnostics: {
              ...(server === undefined ? {} : { server }),
              ...(summary === undefined ? {} : { summary: truncate(summary, MAX_PREVIEW_CHARS) }),
              messages,
            },
          }),
        },
      },
    ];
  }

  #plan(args: unknown, details: unknown): ReadonlyArray<PiRpcRecord> {
    const path = recordString(args, "path") ?? recordString(details, "path");
    if (!isOmpPlanPath(path)) return [];
    const markdown = nonEmpty(
      recordString(args, "content") ??
        recordString(details, "newText") ??
        recordString(args, "input"),
    );
    if (markdown === undefined) return [];
    return [
      {
        type: "t3.proposed_plan_update",
        markdown: truncate(markdown, MAX_PLAN_MARKDOWN_CHARS),
        sourcePath: path?.trim(),
      },
    ];
  }
}
