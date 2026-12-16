#!/usr/bin/env node
// Audits the workflows inherited from upstream: every .github/workflows/ file except fork-*.yml
// and fork-*.yaml. Check 1: they match the merge base of origin/main and HEAD, counting committed,
// uncommitted and untracked changes. Check 2 (with GITHUB_TOKEN, GH_TOKEN or --check-api): GitHub
// lists none of them as active, and every local fork workflow as active.

// Exits 2 on bad arguments, 1 if any check fails, 0 if all pass or are skipped with a notice.
// It runs only read-only git queries and GET requests; disabling a workflow is left to a human.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

export const DEFAULT_REPO = "davidlokus/t3code-lmx";
export const USAGE =
  "Usage: node fork/scripts/audit-workflows.mjs [--check-api] [--allow-missing-main]";
export const API_PAGE_SIZE = 100;
export const REQUEST_TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;
const WORKFLOWS_DIR = ".github/workflows";
const FORK_WORKFLOW = /^\.github\/workflows\/fork-[^/]*\.ya?ml$/;
const TOP_LEVEL_WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;
const CHANGE_WORDS = { A: "added", D: "deleted", M: "modified", T: "type changed", U: "unmerged" };
const FILES = "workflow files";
const STATES = "GitHub workflow states";

export class AuditError extends Error {
  constructor(message, { exitCode = 1 } = {}) {
    super(message);
    this.exitCode = exitCode;
  }
}

export function parseArgs(argv) {
  const options = { checkApi: false, allowMissingMain: false };
  for (const arg of argv) {
    if (arg === "--check-api") {
      options.checkApi = true;
    } else if (arg === "--allow-missing-main") {
      options.allowMissingMain = true;
    } else if (arg.startsWith("-")) {
      throw new AuditError(`unknown option "${arg}"`, { exitCode: 2 });
    } else {
      throw new AuditError(`unexpected argument "${arg}"`, { exitCode: 2 });
    }
  }
  return options;
}

export const isForkWorkflowPath = (path) => FORK_WORKFLOW.test(path);
const isInWorkflowsDir = (path) => path.startsWith(`${WORKFLOWS_DIR}/`);
const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const nulFields = (text) => text.split("\0").filter(Boolean);

// git(args) returns spawnSync's { status, stdout, stderr, error }.
function runGit(git, args) {
  const result = git(args);
  if (result.error) throw new AuditError(`cannot run git: ${result.error.message}`);
  return result;
}

function gitOutput(git, args) {
  const result = runGit(git, args);
  if (result.status !== 0) {
    const detail = String(result.stderr ?? "").trim() || `exit status ${result.status}`;
    throw new AuditError(`git ${args.join(" ")} failed: ${detail}`);
  }
  return String(result.stdout);
}

// `git diff --name-status -z` output: status and path alternate, each NUL-terminated.
export function parseNameStatus(text) {
  const fields = nulFields(text);
  const entries = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    entries.push({ status: fields[index], path: fields[index + 1] });
  }
  return entries;
}

// Diffing a commit against the working tree reads skip-worktree entries from the index, so in a
// sparse checkout without .github/workflows/ only committed changes count, and no blob is needed.
function auditWorkflowFiles(git, options, report) {
  if (runGit(git, ["rev-parse", "--verify", "--quiet", "origin/main^{commit}"]).status !== 0) {
    if (options.allowMissingMain) {
      report.info(
        `${FILES}: skipped, origin/main is not available (--allow-missing-main); run git fetch origin main to check them.`,
      );
    } else {
      report.fail(
        `${FILES}: cannot resolve origin/main; run git fetch origin main and rerun, or pass --allow-missing-main to skip this check.`,
      );
    }
    return;
  }
  // Mid-merge (an upstream sync), use the base the merge commit will have.
  const merging =
    runGit(git, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD^{commit}"]).status === 0;
  const heads = merging ? ["HEAD", "MERGE_HEAD"] : ["HEAD"];
  const mergeBase = runGit(git, ["merge-base", "origin/main", ...heads]);
  const base = String(mergeBase.stdout ?? "").trim();
  if (mergeBase.status !== 0 || base === "") {
    const detail = String(mergeBase.stderr ?? "").trim();
    report.fail(
      detail
        ? `${FILES}: git merge-base origin/main ${heads.join(" ")} failed: ${detail}`
        : `${FILES}: origin/main and ${heads.join(" + ")} have no merge base; in a shallow clone run git fetch --unshallow origin.`,
    );
    return;
  }
  const short = base.slice(0, 10);

  const inheritedAtBase = nulFields(
    gitOutput(git, ["ls-tree", "-r", "-z", "--name-only", base, "--", WORKFLOWS_DIR]),
  ).filter((path) => isInWorkflowsDir(path) && !isForkWorkflowPath(path));
  // --no-renames reports a rename as a deletion and an addition, so both paths are named.
  const changed = parseNameStatus(
    gitOutput(git, ["diff", "--name-status", "-z", "--no-renames", base, "--", WORKFLOWS_DIR]),
  ).map(({ status, path }) => ({ path, change: CHANGE_WORDS[status[0]] ?? `changed (${status})` }));
  const untracked = nulFields(
    gitOutput(git, ["ls-files", "-z", "--others", "--exclude-standard", "--", WORKFLOWS_DIR]),
  ).map((path) => ({ path, change: "untracked" }));
  const offenders = [...changed, ...untracked]
    .filter(({ path }) => isInWorkflowsDir(path) && !isForkWorkflowPath(path))
    .sort(byPath);

  if (offenders.length === 0) {
    report.info(
      `${FILES}: ok, ${count(inheritedAtBase.length, "inherited workflow file")} compared, none differ from upstream base ${short} (merge base of origin/main and ${heads.join(" + ")}).`,
    );
    return;
  }
  for (const { path, change } of offenders) report.fail(`${FILES}: ${change} ${path}`);
  const differ = offenders.length === 1 ? "differs" : "differ";
  report.fail(
    `${FILES}: ${count(offenders.length, "inherited workflow file")} ${differ} from upstream base ${short}. Restore each from upstream (git checkout ${short} -- <path>; remove added or untracked files), or put fork-only automation in .github/workflows/fork-*.yml. A stale local origin/main also causes this: run git fetch origin main first.`,
  );
}

export function apiUrl(repo, page) {
  return `https://api.github.com/repos/${repo}/actions/workflows?per_page=${API_PAGE_SIZE}&page=${page}`;
}

export function requestHeaders(token) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "t3lab-audit-workflows",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

const oneLine = (text) => String(text).replace(/\s+/g, " ").trim();

function describeError(error) {
  if (error?.name === "TimeoutError") return `timed out after ${REQUEST_TIMEOUT_MS / 1000}s`;
  const cause = error?.cause?.message ? `: ${error.cause.message}` : "";
  return oneLine(`${error?.name ?? "Error"}: ${error?.message ?? error}${cause}`);
}

function apiMessage(text) {
  try {
    const message = JSON.parse(text)?.message;
    return typeof message === "string" ? ` (${oneLine(message).slice(0, 200)})` : "";
  } catch {
    return "";
  }
}

const isWorkflowPage = (body) =>
  body !== null &&
  typeof body === "object" &&
  Number.isInteger(body.total_count) &&
  body.total_count >= 0 &&
  Array.isArray(body.workflows) &&
  body.workflows.every(
    (workflow) =>
      workflow !== null &&
      typeof workflow === "object" &&
      typeof workflow.name === "string" &&
      typeof workflow.path === "string" &&
      typeof workflow.state === "string",
  );

async function getWorkflowPage(fetchImpl, url, headers) {
  const cannotConfirm = (detail) =>
    new AuditError(`cannot confirm the workflow states: GET ${url} ${detail}.`);
  let response;
  let text;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    text = await response.text();
  } catch (error) {
    const after = response ? ` after HTTP ${response.status}` : "";
    throw cannotConfirm(`failed${after} (${describeError(error)})`);
  }
  const status = oneLine(`HTTP ${response.status} ${response.statusText ?? ""}`);
  if (!response.ok) throw cannotConfirm(`returned ${status}${apiMessage(text)}`);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw cannotConfirm(`returned ${status} with a body that is not valid JSON`);
  }
  if (!isWorkflowPage(body)) {
    throw cannotConfirm(`returned ${status} with JSON that is not a workflow list`);
  }
  return body;
}

// Reads pages until GitHub's total_count is reached; a short read fails rather than passing.
export async function listWorkflows(fetchImpl, repo, token) {
  const headers = requestHeaders(token);
  const workflows = [];
  const seenIds = new Set();
  let total = 0;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = await getWorkflowPage(fetchImpl, apiUrl(repo, page), headers);
    if (page === 1) total = body.total_count;
    for (const workflow of body.workflows) {
      if (typeof workflow.id === "number") {
        if (seenIds.has(workflow.id)) continue;
        seenIds.add(workflow.id);
      }
      workflows.push(workflow);
    }
    if (workflows.length >= total || body.workflows.length < API_PAGE_SIZE) break;
  }
  if (workflows.length < total) {
    throw new AuditError(
      `cannot confirm the workflow states: read ${workflows.length} of the ${total} workflows GitHub reports for ${repo}.`,
    );
  }
  return workflows;
}

function stateSummary(workflows) {
  const tally = new Map();
  for (const { state } of workflows) tally.set(state, (tally.get(state) ?? 0) + 1);
  return [...tally.keys()]
    .sort()
    .map((state) => `${tally.get(state)} ${state}`)
    .join(", ");
}

// GitHub's documented states: active, deleted, disabled_fork, disabled_inactivity, disabled_manually.
export function evaluateWorkflowStates(workflows, localFiles) {
  const local = new Set(localFiles);
  const listed = new Set(workflows.map(({ path }) => path));
  const notInDir = workflows.filter(({ path }) => !isInWorkflowsDir(path));
  const inDir = workflows.filter(({ path }) => isInWorkflowsDir(path));
  const fork = inDir.filter(({ path }) => isForkWorkflowPath(path));
  const inherited = inDir.filter(({ path }) => !isForkWorkflowPath(path));
  const forkInactive = fork.filter(({ state }) => state !== "active");
  const unlisted = localFiles.filter((path) => !listed.has(path));
  return {
    notInDir: notInDir.sort(byPath),
    inherited,
    forkActive: fork.filter(({ state }) => state === "active"),
    activeInherited: inherited.filter(({ state }) => state === "active").sort(byPath),
    disabledFork: forkInactive
      .filter(({ path, state }) => local.has(path) && state !== "deleted")
      .sort(byPath),
    // Listed as deleted but present here: this branch restores it, so warn instead of failing.
    deletedLocalFork: forkInactive
      .filter(({ path, state }) => local.has(path) && state === "deleted")
      .sort(byPath),
    forkInactive,
    unlistedInherited: unlisted.filter((path) => !isForkWorkflowPath(path)),
    unlistedFork: unlisted.filter((path) => isForkWorkflowPath(path)),
  };
}

const describeWorkflow = ({ name, path, state }) =>
  `${JSON.stringify(name)} ${path} state=${state}`;
const fileName = (path) => path.slice(path.lastIndexOf("/") + 1);

async function auditWorkflowStates(deps, options, report) {
  const token = deps.env.GITHUB_TOKEN || deps.env.GH_TOKEN || "";
  if (!token && !options.checkApi) {
    report.info(
      `${STATES}: skipped, neither GITHUB_TOKEN nor GH_TOKEN is set; set one or pass --check-api to check them.`,
    );
    return;
  }
  const repo = deps.env.GITHUB_REPOSITORY || DEFAULT_REPO;
  if (!REPO_NAME.test(repo)) {
    report.fail(`${STATES}: GITHUB_REPOSITORY ${JSON.stringify(repo)} is not <owner>/<repo>.`);
    return;
  }
  const localFiles = nulFields(
    gitOutput(deps.git, ["ls-tree", "-r", "-z", "--name-only", "HEAD", "--", WORKFLOWS_DIR]),
  )
    .filter((path) => TOP_LEVEL_WORKFLOW.test(path))
    .sort();
  const auth = token ? "authenticated" : "unauthenticated";
  const workflows = await listWorkflows(deps.fetch, repo, token);
  const result = evaluateWorkflowStates(workflows, localFiles);

  if (result.notInDir.length > 0) {
    report.info(
      `${STATES}: notice, not audited because not under ${WORKFLOWS_DIR}/: ${result.notInDir.map(describeWorkflow).join("; ")}`,
    );
  }
  if (result.unlistedInherited.length > 0) {
    report.info(
      `${STATES}: warning, GitHub does not list ${count(result.unlistedInherited.length, "local inherited workflow file")}, so their state is unknown (GitHub lists a workflow once it is on the default branch or has run): ${result.unlistedInherited.join(", ")}`,
    );
  }
  if (result.unlistedFork.length > 0) {
    report.info(
      `${STATES}: warning, GitHub does not list ${count(result.unlistedFork.length, "local fork workflow file")} yet: ${result.unlistedFork.join(", ")}`,
    );
  }
  for (const workflow of result.deletedLocalFork) {
    report.info(
      `${STATES}: warning, fork workflow ${describeWorkflow(workflow)} exists in HEAD; GitHub lists it as deleted until it is back on the default branch.`,
    );
  }

  const fixes = [];
  for (const workflow of result.activeInherited) {
    report.fail(`${STATES}: inherited workflow is active: ${describeWorkflow(workflow)}`);
    fixes.push(`gh workflow disable ${fileName(workflow.path)} --repo ${repo}`);
  }
  for (const workflow of result.disabledFork) {
    report.fail(`${STATES}: fork workflow is not active: ${describeWorkflow(workflow)}`);
    fixes.push(`gh workflow enable ${fileName(workflow.path)} --repo ${repo}`);
  }
  if (fixes.length > 0) {
    report.fail(`${STATES}: fix by hand (this audit only reads): ${fixes.join("; ")}`);
    return;
  }

  const parts = [
    `${result.forkActive.length} fork-owned active`,
    `${result.inherited.length} inherited${result.inherited.length > 0 ? ` (${stateSummary(result.inherited)})` : ""}`,
  ];
  if (result.forkInactive.length > 0) {
    parts.push(
      `${result.forkInactive.length} other fork-owned (${stateSummary(result.forkInactive)})`,
    );
  }
  if (result.notInDir.length > 0) parts.push(`${result.notInDir.length} not audited`);
  report.info(
    `${STATES}: ok, ${count(workflows.length, "workflow")} listed for ${repo} (${auth}): ${parts.join(", ")}.`,
  );
}

function createReport(deps, secrets) {
  let failed = false;
  const emit = (write, text) => {
    let line = `audit-workflows: ${text}`;
    for (const secret of secrets) line = line.split(secret).join("***");
    write(line);
  };
  return {
    info: (text) => emit(deps.stdout, text),
    fail: (text) => {
      failed = true;
      emit(deps.stderr, text);
    },
    get failed() {
      return failed;
    },
  };
}

const secretsOf = (env) => [env.GITHUB_TOKEN, env.GH_TOKEN].filter(Boolean);

// Both checks always run, so one run reports every problem.
export async function auditWorkflows(argv, deps) {
  const report = createReport(deps, secretsOf(deps.env));
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof AuditError)) throw error;
    report.fail(error.message);
    deps.stderr(USAGE);
    return error.exitCode;
  }
  const checks = [
    [FILES, async () => auditWorkflowFiles(deps.git, options, report)],
    [STATES, async () => auditWorkflowStates(deps, options, report)],
  ];
  for (const [label, check] of checks) {
    try {
      await check();
    } catch (error) {
      if (!(error instanceof AuditError)) throw error;
      report.fail(`${label}: ${error.message}`);
    }
  }
  return report.failed ? 1 : 0;
}

export function defaultDeps(repoRoot) {
  return {
    git: (args) =>
      NodeChildProcess.spawnSync("git", ["-c", "core.quotePath=false", ...args], {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      }),
    fetch: (url, init) => globalThis.fetch(url, init),
    env: process.env,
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
  auditWorkflows(process.argv.slice(2), defaultDeps(repoRoot)).then(
    (exitCode) => {
      process.exitCode = exitCode;
    },
    (error) => {
      let message = `audit-workflows: unexpected error: ${error?.stack ?? error}`;
      for (const secret of secretsOf(process.env)) message = message.split(secret).join("***");
      console.error(message);
      process.exitCode = 1;
    },
  );
}
