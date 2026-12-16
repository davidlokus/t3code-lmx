#!/usr/bin/env node
// Runs the twin tests that fork/ci-twins.json maps to this branch's changed files: tests in another
// directory or package that `vp run check:changed` (tests beside changed files) never selects.
// A source is a repo-relative POSIX path, exact or ending in one `*` that matches any path starting
// with the text before it; no other wildcards. A test is an exact repo-relative file path.

// Changed files match check:changed: the diff from the merge base of HEAD and <base-ref> (default
// origin/lmx-lab) to the working tree, plus untracked files. Exits 2 on bad arguments, 1 on bad
// config, an unresolved base or a missing test file, 0 if no tests run, else vp test run's status.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const DEFAULT_BASE_REF = "origin/lmx-lab";
export const CONFIG_PATH = "fork/ci-twins.json";
export const USAGE = "Usage: node fork/scripts/run-twins.mjs [<base-ref>] [--dry-run] [--json]";
const RULE_KEYS = new Set(["id", "description", "sources", "tests"]);
const RULE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WILDCARD = /[*?[\]{}]/;

export class TwinsError extends Error {
  constructor(message, { exitCode = 1, usage = false } = {}) {
    super(message);
    this.exitCode = exitCode;
    this.usage = usage;
  }
}

export function parseArgs(argv) {
  const options = { baseRef: DEFAULT_BASE_REF, dryRun: false, json: false };
  let baseRefGiven = false;
  for (const arg of argv) {
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg.startsWith("-")) {
      throw new TwinsError(`unknown option "${arg}"`, { exitCode: 2, usage: true });
    } else if (baseRefGiven) {
      throw new TwinsError(`unexpected argument "${arg}"`, { exitCode: 2, usage: true });
    } else {
      options.baseRef = arg;
      baseRefGiven = true;
    }
  }
  return options;
}

function pathProblem(value) {
  if (typeof value !== "string" || value.length === 0) return "must be a non-empty string";
  if (value.startsWith("/")) return "must be repo-relative, not absolute";
  if (value.includes("\\")) return "must use / separators";
  if (value.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return "must not contain empty, . or .. segments";
  }
  return null;
}

export function sourcePatternProblem(pattern) {
  if (typeof pattern !== "string" || pattern.length === 0) return "must be a non-empty string";
  const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
  if (WILDCARD.test(prefix)) return "uses a wildcard other than one trailing *";
  if (prefix.length === 0) return "needs a path before the trailing *";
  // "dir/*" is a prefix; an exact path ending in "/" would never equal a changed file.
  if (prefix.endsWith("/") && prefix !== pattern) return pathProblem(prefix.slice(0, -1));
  return pathProblem(prefix);
}

export function testPathProblem(path) {
  if (typeof path === "string" && WILDCARD.test(path)) return "must be an exact path";
  return pathProblem(path);
}

export function matchesSource(pattern, file) {
  return pattern.endsWith("*") ? file.startsWith(pattern.slice(0, -1)) : file === pattern;
}

export function validateConfig(config) {
  if (config === null || typeof config !== "object" || !Array.isArray(config.rules)) {
    throw new TwinsError(`${CONFIG_PATH} must be an object with a "rules" array`);
  }
  const ids = new Set();
  return config.rules.map((rule, index) => {
    const named = typeof rule?.id === "string" && rule.id.length > 0;
    const fail = (field, problem) => {
      const name = named ? `"${rule.id}"` : `#${index + 1}`;
      throw new TwinsError(`${CONFIG_PATH} rule ${name} field "${field}": ${problem}`);
    };
    const checkList = (field, problemOf) => {
      const list = rule[field];
      if (!Array.isArray(list) || list.length === 0) fail(field, "must be a non-empty array");
      list.forEach((entry, entryIndex) => {
        const problem =
          problemOf(entry) ?? (list.indexOf(entry) < entryIndex ? "is listed twice" : null);
        if (problem) fail(`${field}[${entryIndex}]`, `${JSON.stringify(entry)} ${problem}`);
      });
    };
    if (rule === null || typeof rule !== "object" || Array.isArray(rule)) {
      fail("(rule)", "must be an object");
    }
    for (const key of Object.keys(rule)) {
      if (!RULE_KEYS.has(key)) fail(key, "is not one of id, description, sources, tests");
    }
    if (!named || !RULE_ID.test(rule.id)) fail("id", "must be a kebab-case string");
    if (ids.has(rule.id)) fail("id", "is used by more than one rule");
    ids.add(rule.id);
    if (typeof rule.description !== "string" || rule.description.trim().length === 0) {
      fail("description", "must be a non-empty string");
    }
    checkList("sources", sourcePatternProblem);
    checkList("tests", testPathProblem);
    return { id: rule.id, sources: rule.sources, tests: rule.tests };
  });
}

export function parseConfig(text) {
  let config;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new TwinsError(`${CONFIG_PATH} is not valid JSON: ${error.message}`);
  }
  return validateConfig(config);
}

// Rules keep their file order; a test listed by several matched rules runs once.
export function selectTwins(rules, files) {
  const matched = [];
  const tests = [];
  for (const rule of rules) {
    const changedFiles = files.filter((file) =>
      rule.sources.some((pattern) => matchesSource(pattern, file)),
    );
    if (changedFiles.length === 0) continue;
    matched.push({ id: rule.id, changedFiles, tests: rule.tests });
    for (const test of rule.tests) {
      if (!tests.includes(test)) tests.push(test);
    }
  }
  return { matched, tests };
}

function fetchHint(baseRef) {
  const branch = baseRef.match(/^origin\/(.+)$/)?.[1];
  return branch
    ? `git fetch origin ${branch}`
    : "git fetch origin, or git fetch --unshallow origin in a shallow clone";
}

// git(args) returns spawnSync's { status, stdout, stderr }.
export function collectChangedFiles(git, baseRef) {
  const lines = (args) => {
    const result = git(args);
    if (result.status !== 0) {
      throw new TwinsError(
        `git ${args.join(" ")} failed: ${String(result.stderr || result.error?.message || "").trim()}`,
      );
    }
    return result.stdout.split("\n").filter(Boolean);
  };
  if (git(["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`]).status !== 0) {
    throw new TwinsError(
      `cannot resolve base ref "${baseRef}"; fetch it (${fetchHint(baseRef)}) and rerun.`,
    );
  }
  const [mergeBase] = lines(["merge-base", "HEAD", baseRef]);
  // --no-renames lists a rename as its old and new path, as check:changed does.
  const changed = lines(["diff", "--name-only", "--no-renames", mergeBase, "--"]);
  const untracked = lines(["ls-files", "--others", "--exclude-standard"]);
  return { mergeBase, files: [...new Set([...changed, ...untracked])].sort() };
}

const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export function runTwins(argv, deps) {
  try {
    const options = parseArgs(argv);
    const rules = parseConfig(deps.readConfig());
    const { mergeBase, files } = collectChangedFiles(deps.git, options.baseRef);
    const { matched, tests } = selectTwins(rules, files);

    const missing = matched.flatMap(({ id, tests: ruleTests }) =>
      ruleTests
        .filter((test) => !deps.isFile(test))
        .map((test) => `rule ${id} lists missing test file ${test}`),
    );
    if (missing.length > 0) throw new TwinsError(missing.join("\n"));

    if (options.json) {
      const report = {
        baseRef: options.baseRef,
        mergeBase,
        changedFileCount: files.length,
        matchedRules: matched.map(({ id, changedFiles }) => ({ id, changedFiles })),
        tests,
      };
      deps.stdout(JSON.stringify(report, null, 2));
      return 0;
    }
    const since = `${count(files.length, "changed file")} since ${mergeBase.slice(0, 10)} (merge base with ${options.baseRef})`;
    if (matched.length === 0) {
      deps.stdout(`run-twins: no twin rule matches the ${since}.`);
      return 0;
    }
    deps.stdout(`run-twins: ${since}`);
    for (const { id, changedFiles } of matched) {
      deps.stdout(`run-twins: rule ${id} matched by ${changedFiles.join(", ")}`);
    }
    for (const test of tests) deps.stdout(`run-twins: twin test ${test}`);
    if (options.dryRun) {
      deps.stdout(`run-twins: dry run, not running ${count(tests.length, "twin test file")}.`);
      return 0;
    }
    deps.stdout(`run-twins: running vp test run on ${count(tests.length, "twin test file")}`);
    return deps.runTests(tests);
  } catch (error) {
    if (!(error instanceof TwinsError)) throw error;
    for (const line of error.message.split("\n")) deps.stderr(`run-twins: ${line}`);
    if (error.usage) deps.stderr(USAGE);
    return error.exitCode;
  }
}

export function defaultDeps(repoRoot) {
  return {
    readConfig: () => {
      try {
        return NodeFS.readFileSync(NodePath.join(repoRoot, CONFIG_PATH), "utf8");
      } catch (error) {
        throw new TwinsError(`cannot read ${CONFIG_PATH}: ${error.message}`);
      }
    },
    // quotePath=false keeps non-ASCII paths as real paths instead of quoted escapes.
    git: (args) =>
      NodeChildProcess.spawnSync("git", ["-c", "core.quotePath=false", ...args], {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      }),
    isFile: (path) =>
      NodeFS.statSync(NodePath.join(repoRoot, path), { throwIfNoEntry: false })?.isFile() ?? false,
    runTests: (tests) => {
      const result = NodeChildProcess.spawnSync("vp", ["test", "run", ...tests], {
        cwd: repoRoot,
        stdio: "inherit",
      });
      if (result.error) {
        console.error(`run-twins: cannot start vp: ${result.error.message}`);
        return 1;
      }
      return result.status ?? 1;
    },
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
  const repoRoot = NodeURL.fileURLToPath(new URL("../..", import.meta.url));
  // exitCode rather than exit(), which can cut off piped stdout.
  process.exitCode = runTwins(process.argv.slice(2), defaultDeps(repoRoot));
}
