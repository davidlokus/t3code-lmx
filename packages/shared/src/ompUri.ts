// fork: OMP virtual URI and special-tool semantics (Wave 1B of omp-rich-presentation).
// Pure, server-safe helpers: no React, no i18n, never throws on malformed input.

/** Semantic family of an OMP virtual URI. */
export type OmpUriKind =
  | "skill"
  | "web"
  | "plan"
  | "local"
  | "artifact"
  | "remote"
  | "memory"
  | "process"
  | "vcs"
  | "agent"
  | "docs";

export interface ParsedOmpUri {
  readonly kind: OmpUriKind;
  /** Lower-cased scheme without the "://" separator. */
  readonly scheme: string;
  /** Short, human-readable label; never contains the scheme. */
  readonly displayLabel: string;
}

/** Semantic family of an OMP tool call that is not a plain file read. */
export type OmpSpecialToolKind = "code-eval" | "bg-wait" | "memory" | "diagnostics" | "dir-read";

// "://" is mandatory, and a one-letter scheme is a Windows drive letter (C:/foo),
// so the scheme needs at least two characters.
const URI_SCHEME = /^[a-z][a-z0-9+.-]+:\/\//iu;

const SCHEME_KINDS: ReadonlyMap<string, OmpUriKind> = new Map([
  ["skill", "skill"],
  ["https", "web"],
  ["http", "web"],
  ["local", "local"],
  ["artifact", "artifact"],
  ["out", "artifact"],
  ["xd", "remote"],
  ["ssh", "remote"],
  ["memory", "memory"],
  ["viking", "memory"],
  ["proc", "process"],
  ["git", "vcs"],
  ["history", "vcs"],
  ["agent", "agent"],
  ["help", "docs"],
  ["cfg", "docs"],
  ["omp", "docs"],
]);

const MEMORY_TOOLS: ReadonlySet<string> = new Set([
  "learn",
  "manage_skill",
  "retain",
  "recall",
  "reflect",
  "memory_edit",
  "context_notes",
]);

const MAX_INTENT_LENGTH = 120;

// OpenViking memory tools: the OMP shell bridge (openviking_find), MCP-qualified names
// (mcp__openviking__find, mcp__openviking-memory__find) and server.tool forms (openviking-memory.find).
const OPENVIKING_TOOL_NAME =
  /^(?:openviking_[a-z][a-z0-9_]*|mcp__openviking[a-z0-9_-]*?__[a-z][a-z0-9_]*|openviking[a-z0-9_-]*[:/.][a-z][a-z0-9_]*)$/iu;
const OPENVIKING_SHELL_OP = /^openviking_[a-z][a-z0-9_]*$/iu;
const MAX_SHELL_COMMAND_LENGTH = 100_000;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

/** True when the value starts with a real URI scheme such as skill:// or https://. */
export function hasUriScheme(value: string): boolean {
  return URI_SCHEME.test(value.trim());
}

function isPlanBasename(basename: string): boolean {
  return /^plan\.md$/iu.test(basename) || /[_-]plan\.md$/iu.test(basename);
}

function withoutQueryAndHash(rest: string): string {
  const cut = rest.search(/[?#]/u);
  return cut === -1 ? rest : rest.slice(0, cut);
}

function segments(rest: string): string[] {
  return rest.split("/").filter((segment) => segment.length > 0);
}

function webDisplayLabel(rest: string): string | undefined {
  const parts = segments(rest);
  const host = (parts[0] ?? "").replace(/^[^@]*@/u, "").toLowerCase();
  if (host.length === 0) return undefined;
  return [host, ...parts.slice(1)].join("/");
}

/**
 * Parses an OMP virtual URI. Returns null for plain file paths, Windows drive letters,
 * path:line:col positions, unknown schemes and malformed URIs with an empty body.
 */
export function parseOmpUri(value: string): ParsedOmpUri | null {
  const trimmed = value.trim();
  const match = URI_SCHEME.exec(trimmed);
  if (!match) return null;
  const scheme = match[0].slice(0, -3).toLowerCase();
  const kind = SCHEME_KINDS.get(scheme);
  if (kind === undefined) return null;
  const rest = withoutQueryAndHash(trimmed.slice(match[0].length));
  const parts = segments(rest);
  if (parts.length === 0) return null;

  if (kind === "web") {
    const displayLabel = webDisplayLabel(rest);
    return displayLabel === undefined ? null : { kind, scheme, displayLabel };
  }

  const basename = parts.at(-1)!;
  const resolvedKind = kind === "local" && isPlanBasename(basename) ? "plan" : kind;
  return { kind: resolvedKind, scheme, displayLabel: basename };
}

function toolNameKey(toolName: string | null | undefined): string | undefined {
  const trimmed = toolName?.trim().toLowerCase();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

function readsDirectory(output: unknown): boolean {
  const structured = asRecord(asRecord(output)?.structuredContent);
  return asRecord(structured?.ompRead)?.isDirectory === true;
}

/** True for an OpenViking memory tool name in any of its bridge, MCP or server.tool spellings. */
export function isOpenVikingToolName(toolName: string | null | undefined): boolean {
  const name = toolName?.trim();
  return name !== undefined && OPENVIKING_TOOL_NAME.test(name);
}

/** One `openviking_*` bridge call of a shell command, with its arguments unquoted. */
export interface OpenVikingShellCall {
  readonly tool: string;
  readonly words: ReadonlyArray<string>;
}

/**
 * The calls of a shell command made only of OpenViking bridge calls joined by `;`, `&&`, `||` or
 * newlines. Null when any other command, pipe, redirect, background job or substitution appears:
 * OMP's details.toolCommands lists bridge calls only, never plain shell commands.
 */
export function parseOpenVikingShellCommand(
  command: string | null | undefined,
): ReadonlyArray<OpenVikingShellCall> | null {
  if (typeof command !== "string" || command.length > MAX_SHELL_COMMAND_LENGTH) return null;
  const calls: OpenVikingShellCall[] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCall = (): boolean => {
    endWord();
    const [tool, ...rest] = words;
    words = [];
    if (tool === undefined) return true;
    if (!OPENVIKING_SHELL_OP.test(tool)) return false;
    calls.push({ tool: tool.toLowerCase(), words: rest });
    return true;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    const next = command[index + 1];
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
      continue;
    }
    if (char === "`" || (char === "$" && next === "(")) return null;
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "\\" && next !== undefined && '"\\$`'.includes(next)) {
        word += next;
        index += 1;
      } else word += char;
      continue;
    }
    if (char === "\\") {
      if (next !== undefined && next !== "\n") {
        word += next;
        inWord = true;
      }
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
      continue;
    }
    if ((char === "&" && next === "&") || (char === "|" && next === "|")) {
      if (!endCall()) return null;
      index += 1;
      continue;
    }
    if (char === ";" || char === "\n" || char === "\r") {
      if (!endCall()) return null;
      continue;
    }
    if ("|&<>()".includes(char)) return null;
    if (char === " " || char === "\t") {
      endWord();
      continue;
    }
    word += char;
    inWord = true;
  }
  if (quote !== null || !endCall()) return null;
  return calls.length > 0 ? calls : null;
}

/** Classifies an OMP tool call that is not a plain file read, or null for everything else. */
export function classifyOmpSpecialTool(
  toolName: string | null | undefined,
  input?: unknown,
  output?: unknown,
): OmpSpecialToolKind | null {
  const name = toolNameKey(toolName);
  if (name === undefined) return null;
  if (name === "eval") return "code-eval";
  if (name === "wait") return "bg-wait";
  if (name === "lsp_diagnostics") return "diagnostics";
  if (MEMORY_TOOLS.has(name) || isOpenVikingToolName(name)) return "memory";
  if (name === "read" && readsDirectory(output)) return "dir-read";
  return input === undefined ? null : null;
}

/**
 * The human-readable intent OMP attaches to a tool call (args.i, or args.title for eval),
 * collapsed to one line and clipped. Undefined when the call carries none.
 */
export function extractToolIntent(input: unknown): string | undefined {
  const record = asRecord(input);
  const args = asRecord(record?.args) ?? record;
  if (args === undefined) return undefined;
  for (const key of ["i", "title"] as const) {
    const value = args[key];
    if (typeof value !== "string") continue;
    const collapsed = collapseWhitespace(value);
    if (collapsed.length === 0) continue;
    return collapsed.length > MAX_INTENT_LENGTH
      ? collapsed.slice(0, MAX_INTENT_LENGTH).trimEnd()
      : collapsed;
  }
  return undefined;
}
