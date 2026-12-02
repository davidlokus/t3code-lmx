#!/usr/bin/env node
// Checks that a pull request body has the three evidence sections FORK.md requires
// ("Agent 交付、审查与自进化协议", rule 1): Verified, Broken by hand and Not tried, each with content.

// Exits 0 when all three have content, 1 when any is missing or empty, 2 on bad usage or no input.
// The body is only matched against regular expressions: never executed, evaluated or printed.

import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

export const SECTIONS = ["Verified", "Broken by hand", "Not tried"];
export const USAGE =
  "Usage: node fork/scripts/check-pr-body.mjs [--file <path>]   (no --file: reads PR_BODY if set, else stdin)";

const LABEL_WORDS = {
  verified: "Verified",
  "broken by hand": "Broken by hand",
  "not tried": "Not tried",
};

// One line: optional indent, optional ATX heading marker (#..######) or list marker (-, *, +, 1., 1)),
// optional ** or __, optional backtick, the label, optional backtick, an optional parenthetical
// qualifier, then a colon (ASCII or full-width) inside or outside the bold markers.
const LABEL_LINE = new RegExp(
  [
    String.raw`^\s*`,
    String.raw`(?:(?<atx>#{1,6})[ \t]+|(?:[-*+]|\d{1,9}[.)])[ \t]+)?`,
    String.raw`(?<open>\*\*|__)?`,
    "`?",
    String.raw`(?<label>verified|broken[ \t]+by[ \t]+hand|not[ \t]+tried)`,
    "`?",
    String.raw`(?:[ \t]*[(（][^()（）]*[)）])?`,
    String.raw`(?<colonIn>[ \t]*[:：])?`,
    String.raw`(?<close>\*\*|__)?`,
    String.raw`(?<colonOut>[ \t]*[:：])?`,
    "(?<rest>.*)$",
  ].join(""),
  "iu",
);
const ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const ATX_CLOSING = /^[ \t]*#*[ \t]*$/;
const FENCE = /^\s*(?<fence>`{3,}|~{3,})(?<info>.*)$/;
const LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)])(?:\s+|$)/u;
const TASK_BOX = /^\[[ xX]\](?:\s+|$)/u;
const QUOTE_MARKER = /^>\s?/u;
const PUNCTUATION = /[\p{P}\p{S}\s]/gu;
const ELLIPSIS_ONLY = /^(?:\.{2,}|…+)$/u;
const PLACEHOLDER_WORD = /^(?:todo|tbd|x{3,})$/u;
const TEMPLATE_ONLY = /^(?:<[^<>]*>\s*)+$/u;
const AUTOLINK = /^<[a-z][a-z0-9+.-]*:/iu;
// n/a, n.a. and 不适用 mark a line as not applicable whatever follows; na, none and 无 only when
// alone or followed by punctuation, so "none of the tests failed" and "无报错" stay content.
const NOT_APPLICABLE = /^(?:n\/a|n\.a\.|不适用|(?:na|none|无)\s*(?:$|[(（[:：,，;；.。/\-–—]))/iu;

export class PrBodyError extends Error {
  constructor(message, { exitCode = 2 } = {}) {
    super(message);
    this.exitCode = exitCode;
  }
}

// Returns { section, rest } when `line` is one of the three section labels, else null.
export function matchLabel(line) {
  const match = LABEL_LINE.exec(line);
  if (match === null) return null;
  const { atx, open, label, colonIn, close, colonOut, rest } = match.groups;
  if ((open ?? "") !== (close ?? "")) return null;
  const section = LABEL_WORDS[label.toLowerCase().replace(/[ \t]+/g, " ")];
  if (colonIn !== undefined || colonOut !== undefined) return { section, rest: rest.trim() };
  if (rest.trim() === "" || (atx !== undefined && ATX_CLOSING.test(rest))) {
    return { section, rest: "" };
  }
  return null;
}

function stripMarkers(text) {
  let line = text.trim();
  for (let previous = ""; previous !== line;) {
    previous = line;
    line = line.replace(QUOTE_MARKER, "").replace(LIST_MARKER, "").replace(TASK_BOX, "").trim();
  }
  return line;
}

// "blank", "placeholder", "not-applicable" or "content".
export function classifyLine(text) {
  const line = stripMarkers(text);
  if (ELLIPSIS_ONLY.test(line)) return "placeholder";
  if (TEMPLATE_ONLY.test(line) && !AUTOLINK.test(line)) return "placeholder";
  const words = line.replace(PUNCTUATION, " ").trim();
  if (words === "") return "blank";
  if (words.split(/\s+/u).every((word) => PLACEHOLDER_WORD.test(word.toLowerCase()))) {
    return "placeholder";
  }
  if (NOT_APPLICABLE.test(line.replace(/[*_`~]/g, ""))) return "not-applicable";
  return "content";
}

const removeHtmlComments = (text) => text.replace(/<!--[\s\S]*?(?:-->|$)/g, "");

// Splits the body into section occurrences. Label and heading lines inside fenced code blocks and
// HTML comments do not count; fence delimiter lines are not content.
function collectOccurrences(body) {
  const lines = removeHtmlComments(body.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")).split("\n");
  const occurrences = [];
  let current = null;
  let fence = null;
  for (const line of lines) {
    if (fence !== null) {
      const closing = FENCE.exec(line);
      const closes =
        closing !== null &&
        closing.groups.fence[0] === fence[0] &&
        closing.groups.fence.length >= fence.length &&
        closing.groups.info.trim() === "";
      if (closes) fence = null;
      else current?.lines.push(line);
      continue;
    }
    const opening = FENCE.exec(line);
    if (
      opening !== null &&
      !(opening.groups.fence[0] === "`" && opening.groups.info.includes("`"))
    ) {
      fence = opening.groups.fence;
      continue;
    }
    const label = matchLabel(line);
    if (label !== null) {
      current = { section: label.section, lines: [label.rest] };
      occurrences.push(current);
    } else if (ATX_HEADING.test(line)) {
      current = null;
    } else {
      current?.lines.push(line);
    }
  }
  return occurrences;
}

const EMPTY_REASONS = ["not-applicable", "placeholder", "blank"];

// Pure: returns { ok, missing, empty, sections } with sections in SECTIONS order.
export function checkBody(body) {
  const occurrences = collectOccurrences(String(body));
  const sections = SECTIONS.map((name) => {
    const own = occurrences.filter((occurrence) => occurrence.section === name);
    if (own.length === 0) return { name, status: "missing", occurrences: 0 };
    const kinds = new Set(own.flatMap(({ lines }) => lines.map(classifyLine)));
    const naCounts = name !== "Verified";
    if (kinds.has("content") || (naCounts && kinds.has("not-applicable"))) {
      return { name, status: "ok", occurrences: own.length };
    }
    const emptyReason = EMPTY_REASONS.find((reason) => kinds.has(reason)) ?? "blank";
    return { name, status: "empty", occurrences: own.length, emptyReason };
  });
  const missing = sections.filter(({ status }) => status === "missing").map(({ name }) => name);
  const empty = sections.filter(({ status }) => status === "empty").map(({ name }) => name);
  return { ok: missing.length === 0 && empty.length === 0, missing, empty, sections };
}

export function parseArgs(argv) {
  const options = { file: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--file" || arg.startsWith("--file=")) {
      if (options.file !== undefined) throw new PrBodyError("--file was given more than once");
      const value = arg === "--file" ? argv[(index += 1)] : arg.slice("--file=".length);
      const isOption = arg === "--file" && value?.startsWith("-") && value !== "-";
      if (value === undefined || value === "" || isOption) {
        throw new PrBodyError('--file needs a path ("-" reads stdin)');
      }
      options.file = value;
    } else if (arg.startsWith("-")) {
      throw new PrBodyError(`unknown option "${arg}"`);
    } else {
      throw new PrBodyError(`unexpected argument "${arg}"`);
    }
  }
  return options;
}

async function readBody(options, deps) {
  if (options.file === "-") return { body: await deps.readStdin(), source: "stdin" };
  if (options.file !== undefined) {
    try {
      return { body: deps.readFile(options.file), source: options.file };
    } catch (error) {
      throw new PrBodyError(`cannot read --file ${options.file}: ${error?.code ?? error?.message}`);
    }
  }
  if (deps.env.PR_BODY !== undefined) return { body: deps.env.PR_BODY, source: "PR_BODY" };
  if (!deps.stdinIsTTY) return { body: await deps.readStdin(), source: "stdin" };
  throw new PrBodyError("no PR body: pass --file <path>, set PR_BODY, or pipe the body on stdin");
}

const PROBLEM = {
  missing: "no heading or label line for it",
  blank: "nothing but whitespace, list markers, punctuation or HTML comments under it",
  placeholder: "only a placeholder under it (TODO, TBD, ..., xxx or <...>)",
  "not-applicable": "N/A does not count for Verified: list the commands and tests you ran",
};

export async function checkPrBody(argv, deps) {
  const say = (write, text) => write(`check-pr-body: ${text}`);
  let read;
  try {
    read = await readBody(parseArgs(argv), deps);
  } catch (error) {
    if (!(error instanceof PrBodyError)) throw error;
    say(deps.stderr, error.message);
    deps.stderr(USAGE);
    return error.exitCode;
  }
  const result = checkBody(read.body);
  if (result.ok) {
    say(
      deps.stdout,
      `ok, ${read.source} has the Verified, Broken by hand and Not tried sections, each with content.`,
    );
    return 0;
  }
  for (const section of result.sections) {
    if (section.status === "ok") continue;
    const kind = section.status === "missing" ? "missing" : section.emptyReason;
    say(deps.stderr, `${section.status} section "${section.name}": ${PROBLEM[kind]}.`);
  }
  say(
    deps.stderr,
    'add "Verified", "Broken by hand" and "Not tried" sections with content to the PR body, as FORK.md requires ("Agent 交付、审查与自进化协议", rule 1; "Broken by hand" and "Not tried" may say N/A). Editing the PR body does not start Fork CI: push a commit, or close and reopen the PR, so a new run checks the new text.',
  );
  return 1;
}

async function readAllStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

export function defaultDeps() {
  return {
    env: process.env,
    readFile: (path) => NodeFS.readFileSync(path, "utf8"),
    readStdin: readAllStdin,
    stdinIsTTY: Boolean(process.stdin.isTTY),
    stdout: (line) => console.log(line),
    stderr: (line) => console.error(line),
  };
}

// Not import.meta.main: it needs Node 22.18+, and an older node would skip the run and exit 0.
function invokedDirectly() {
  try {
    const invoked = process.argv[1];
    return (
      Boolean(invoked) &&
      NodeURL.pathToFileURL(NodeFS.realpathSync(invoked)).href === import.meta.url
    );
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  // exitCode rather than exit(), which can cut off piped stdout.
  checkPrBody(process.argv.slice(2), defaultDeps()).then(
    (exitCode) => {
      process.exitCode = exitCode;
    },
    (error) => {
      console.error(`check-pr-body: unexpected error: ${error?.stack ?? error}`);
      process.exitCode = 1;
    },
  );
}
