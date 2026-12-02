import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import { afterEach, assert, describe, it } from "vite-plus/test";

import {
  API_PAGE_SIZE,
  USAGE,
  apiUrl,
  auditWorkflows,
  isForkWorkflowPath,
} from "./audit-workflows.mjs";

const SCRIPT_PATH = NodeURL.fileURLToPath(new URL("./audit-workflows.mjs", import.meta.url));
const BASE = "909351f92e9a6ef8d01887972774967db4c98165";
const SHORT = BASE.slice(0, 10);
const TOKEN = "ghs_auditWorkflowsTestToken0123456789";
const READ_ONLY_GIT = new Set(["rev-parse", "merge-base", "ls-tree", "diff", "ls-files"]);
const createdRoots = [];

afterEach(() => {
  while (createdRoots.length > 0) {
    const dir = createdRoots.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

// GET repos/davidlokus/t3code-lmx/actions/workflows on 2026-12-02: 27 workflows, of 31 local files.
const LISTED = [
  ["Agent Context Budget", "agent-context-budget.yml"],
  ["CI", "ci.yml"],
  ["Deploy T3 Connect relay", "deploy-relay.yml"],
  ["Desktop macOS Preview Publish", "desktop-macos-preview-publish.yml"],
  ["Fork CI", "fork-ci.yml"],
  ["Fork Release", "fork-release.yml"],
  ["Issue Labels", "issue-labels.yml"],
  ["Issue Vouch", "issue-vouch.yml"],
  ["Mobile Android APK", "mobile-android-apk.yml"],
  ["Mobile Dev Client", "mobile-dev-client.yml"],
  ["Mobile EAS Preview Build", "mobile-eas-preview-build.yml"],
  ["Mobile EAS Preview (Fork)", "mobile-eas-preview-fork.yml"],
  ["Mobile EAS Preview", "mobile-eas-preview.yml"],
  ["Mobile EAS Production Build", "mobile-eas-production-build.yml"],
  ["Mobile EAS Production", "mobile-eas-production.yml"],
  ["Mobile Fingerprint Check", "mobile-fingerprint-check.yml"],
  ["Mobile Fingerprint Label", "mobile-fingerprint-label.yml"],
  ["PR Limits", "pr-limits.yml"],
  ["PR Size", "pr-size.yml"],
  ["PR Vouch", "pr-vouch.yml"],
  ["Clean up relay preview", "relay-preview-cleanup.yml"],
  ["Deploy relay preview", "relay-preview.yml"],
  ["Release desktop build", "release-desktop.yml"],
  ["Release", "release.yml"],
  ['Close stale "needs more info" issues', "stale-needs-more-info.yml"],
  ["Thread Transfer Report", "thread-transfer-report.yml"],
  ["Web Preview", "web-preview.yml"],
];
const UNLISTED = [
  "desktop-macos-preview.yml",
  "mobile-showcase-screenshots.yml",
  "publish-aur.yml",
  "windows-tests.yml",
];
const HEAD_FILES = [...LISTED.map(([, file]) => file), ...UNLISTED]
  .map((file) => `.github/workflows/${file}`)
  .sort();
const BASE_FILES = HEAD_FILES.filter((path) => !isForkWorkflowPath(path));

function apiWorkflow(id, name, path, state) {
  return {
    id,
    node_id: `W_test${id}`,
    name,
    path,
    state,
    created_at: "2026-11-23T04:05:48.000-08:00",
    updated_at: "2026-11-23T04:26:49.000-08:00",
    url: `https://api.github.com/repos/davidlokus/t3code-lmx/actions/workflows/${id}`,
    html_url: `https://github.com/davidlokus/t3code-lmx/blob/lmx-lab/${path}`,
    badge_url: `https://github.com/davidlokus/t3code-lmx/workflows/${encodeURIComponent(name)}/badge.svg`,
  };
}

// The real list, with the given files' states overridden.
function listedWorkflows(states = {}) {
  return LISTED.map(([name, file], index) =>
    apiWorkflow(
      427_000_000 + index,
      name,
      `.github/workflows/${file}`,
      states[file] ?? (file.startsWith("fork-") ? "active" : "disabled_manually"),
    ),
  );
}

function response(status, body, statusText = status === 200 ? "OK" : "") {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, statusText, text: async () => text };
}

// Serves `workflows` in pages of API_PAGE_SIZE, as GitHub's page parameter does.
function pagedApi(workflows, totalCount = workflows.length) {
  return (url) => {
    const page = Number(new URL(url).searchParams.get("page"));
    const slice = workflows.slice((page - 1) * API_PAGE_SIZE, page * API_PAGE_SIZE);
    return response(200, { total_count: totalCount, workflows: slice });
  };
}

function fakeGit({
  mainResolvable = true,
  merging = false,
  diff = [],
  untracked = [],
  baseFiles = BASE_FILES,
  headFiles = HEAD_FILES,
}) {
  const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
  const nul = (fields) => fields.map((field) => `${field}\0`).join("");
  return (args) => {
    assert.isTrue(READ_ONLY_GIT.has(args[0]), `git ${args.join(" ")} is not a read-only query`);
    if (args[0] === "rev-parse") {
      const resolvable = args[3] === "origin/main^{commit}" ? mainResolvable : merging;
      return { status: resolvable ? 0 : 1, stdout: "", stderr: "" };
    }
    if (args[0] === "merge-base") return ok(`${BASE}\n`);
    if (args[0] === "ls-tree") return ok(nul(args[4] === "HEAD" ? headFiles : baseFiles));
    if (args[0] === "diff") return ok(nul(diff.flat()));
    return ok(nul(untracked));
  };
}

function fakeDeps({ git = {}, api = pagedApi(listedWorkflows()), env = {} } = {}) {
  const calls = { git: [], fetch: [], stdout: [], stderr: [] };
  const runGit = fakeGit(git);
  const deps = {
    git: (args) => {
      calls.git.push(args);
      return runGit(args);
    },
    fetch: async (url, init) => {
      calls.fetch.push({ url, init });
      assert.strictEqual(init.method, "GET", `${url} must be fetched with GET`);
      return api(url, init);
    },
    env,
    stdout: (line) => calls.stdout.push(line),
    stderr: (line) => calls.stderr.push(line),
  };
  return { deps, calls, lines: () => [...calls.stdout, ...calls.stderr] };
}

const FILES_OK = `audit-workflows: workflow files: ok, 29 inherited workflow files compared, none differ from upstream base ${SHORT} (merge base of origin/main and HEAD).`;
const STATES_SKIPPED =
  "audit-workflows: GitHub workflow states: skipped, neither GITHUB_TOKEN nor GH_TOKEN is set; set one or pass --check-api to check them.";
const UNLISTED_WARNING = `audit-workflows: GitHub workflow states: warning, GitHub does not list 4 local inherited workflow files, so their state is unknown (GitHub lists a workflow once it is on the default branch or has run): ${UNLISTED.map((file) => `.github/workflows/${file}`).join(", ")}`;
const filesFix = (n) =>
  `audit-workflows: workflow files: ${n} from upstream base ${SHORT}. Restore each from upstream (git checkout ${SHORT} -- <path>; remove added or untracked files), or put fork-only automation in .github/workflows/fork-*.yml. A stale local origin/main also causes this: run git fetch origin main first.`;

function runGitSync(args, cwd) {
  return NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writeFile(root, relativePath, content, { append = false } = {}) {
  const file = NodePath.join(root, relativePath);
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  if (append) NodeFS.appendFileSync(file, content, "utf8");
  else NodeFS.writeFileSync(file, content, "utf8");
}

// An upstream commit on origin/main and an lmx-lab branch that adds a fork workflow and the script.
function createFixtureRepo() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3lab-audit-workflows-test-"));
  createdRoots.push(root);
  const repo = NodePath.join(root, "repo");
  NodeFS.mkdirSync(repo);
  const git = (...args) => runGitSync(args, repo);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "T3 Lab Test");
  git("config", "user.email", "t3lab-test@example.com");
  writeFile(repo, ".github/workflows/ci.yml", "name: CI\n");
  writeFile(repo, ".github/workflows/release.yml", "name: Release\n");
  git("add", "-A");
  git("commit", "-q", "-m", "upstream");
  const upstream = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", upstream);

  git("checkout", "-q", "-b", "lmx-lab");
  writeFile(repo, ".github/workflows/fork-ci.yml", "name: Fork CI\n");
  writeFile(repo, "fork/scripts/audit-workflows.mjs", NodeFS.readFileSync(SCRIPT_PATH, "utf8"));
  git("add", "-A");
  git("commit", "-q", "-m", "fork");

  const script = NodePath.join(repo, "fork", "scripts", "audit-workflows.mjs");
  // No token and no --check-api, so Check 2 is skipped and nothing touches the network.
  const env = Object.fromEntries(
    Object.entries(NodeProcess.env).filter(([key]) => key !== "GITHUB_TOKEN" && key !== "GH_TOKEN"),
  );
  const run = (args = []) =>
    NodeChildProcess.spawnSync(NodeProcess.execPath, [script, ...args], {
      cwd: repo,
      encoding: "utf8",
      env,
    });
  return { repo, git, upstream, run };
}

describe("fork/scripts/audit-workflows.mjs", () => {
  it("treats only fork-*.yml and fork-*.yaml directly in .github/workflows/ as fork-owned", () => {
    for (const path of [".github/workflows/fork-ci.yml", ".github/workflows/fork-release.yaml"]) {
      assert.isTrue(isForkWorkflowPath(path), path);
    }
    for (const path of [
      ".github/workflows/forkish.yml",
      ".github/workflows/ci.yml",
      ".github/workflows/sub/fork-x.yml",
      ".github/workflows-other/fork-x.yml",
      ".github/workflows/fork-ci.yml.bak",
      ".github/workflows/fork-ci.json",
      "fork-ci.yml",
    ]) {
      assert.isFalse(isForkWorkflowPath(path), path);
    }
  });

  it("fails naming each changed inherited workflow file, and ignores fork-owned ones", async () => {
    for (const [status, word] of [
      ["M", "modified"],
      ["A", "added"],
      ["D", "deleted"],
    ]) {
      const { deps, calls } = fakeDeps({ git: { diff: [[status, ".github/workflows/ci.yml"]] } });
      assert.strictEqual(await auditWorkflows([], deps), 1, word);
      assert.deepStrictEqual(calls.stderr, [
        `audit-workflows: workflow files: ${word} .github/workflows/ci.yml`,
        filesFix("1 inherited workflow file differs"),
      ]);
      assert.deepStrictEqual(calls.stdout, [STATES_SKIPPED]);
    }

    const mixed = fakeDeps({
      git: {
        diff: [
          ["M", ".github/workflows/release.yml"],
          ["M", ".github/workflows/fork-ci.yml"],
          ["A", ".github/workflows/fork-new.yaml"],
          ["A", ".github/workflows/sub/fork-x.yml"],
        ],
        untracked: [".github/workflows/new-upstream.yml", ".github/workflows/fork-draft.yml"],
      },
    });
    assert.strictEqual(await auditWorkflows([], mixed.deps), 1);
    assert.deepStrictEqual(mixed.calls.stderr, [
      "audit-workflows: workflow files: untracked .github/workflows/new-upstream.yml",
      "audit-workflows: workflow files: modified .github/workflows/release.yml",
      "audit-workflows: workflow files: added .github/workflows/sub/fork-x.yml",
      filesFix("3 inherited workflow files differ"),
    ]);
    assert.deepStrictEqual(mixed.calls.git.slice(0, 3), [
      ["rev-parse", "--verify", "--quiet", "origin/main^{commit}"],
      ["rev-parse", "--verify", "--quiet", "MERGE_HEAD^{commit}"],
      ["merge-base", "origin/main", "HEAD"],
    ]);

    const forkOnly = fakeDeps({
      git: {
        diff: [["M", ".github/workflows/fork-ci.yml"]],
        untracked: [".github/workflows/fork-new.yaml"],
      },
    });
    assert.strictEqual(await auditWorkflows([], forkOnly.deps), 0);
    assert.deepStrictEqual(forkOnly.calls.stdout, [FILES_OK, STATES_SKIPPED]);
    assert.lengthOf(forkOnly.calls.stderr, 0);
  });

  it("compares an uncommitted merge with the base its merge commit will have", async () => {
    const { deps, calls } = fakeDeps({ git: { merging: true } });
    assert.strictEqual(await auditWorkflows([], deps), 0);
    assert.deepStrictEqual(calls.git[2], ["merge-base", "origin/main", "HEAD", "MERGE_HEAD"]);
    assert.match(calls.stdout[0], /\(merge base of origin\/main and HEAD \+ MERGE_HEAD\)\.$/);
  });

  it("fails without origin/main unless --allow-missing-main turns it into a skip notice", async () => {
    const missing = fakeDeps({ git: { mainResolvable: false } });
    assert.strictEqual(await auditWorkflows([], missing.deps), 1);
    assert.deepStrictEqual(missing.calls.stderr, [
      "audit-workflows: workflow files: cannot resolve origin/main; run git fetch origin main and rerun, or pass --allow-missing-main to skip this check.",
    ]);
    assert.lengthOf(missing.calls.git, 1);

    const allowed = fakeDeps({ git: { mainResolvable: false } });
    assert.strictEqual(await auditWorkflows(["--allow-missing-main"], allowed.deps), 0);
    assert.deepStrictEqual(allowed.calls.stdout, [
      "audit-workflows: workflow files: skipped, origin/main is not available (--allow-missing-main); run git fetch origin main to check them.",
      STATES_SKIPPED,
    ]);
    assert.lengthOf(allowed.calls.stderr, 0);
  });

  it("passes when GitHub lists every inherited workflow as inactive and every fork one as active", async () => {
    const { deps, calls } = fakeDeps({ env: { GITHUB_TOKEN: TOKEN } });
    assert.strictEqual(await auditWorkflows([], deps), 0);
    assert.deepStrictEqual(calls.stdout, [
      FILES_OK,
      UNLISTED_WARNING,
      "audit-workflows: GitHub workflow states: ok, 27 workflows listed for davidlokus/t3code-lmx (authenticated): 2 fork-owned active, 25 inherited (25 disabled_manually).",
    ]);
    assert.lengthOf(calls.stderr, 0);
    assert.lengthOf(calls.fetch, 1);
    assert.strictEqual(
      calls.fetch[0].url,
      "https://api.github.com/repos/davidlokus/t3code-lmx/actions/workflows?per_page=100&page=1",
    );
    const { init } = calls.fetch[0];
    assert.strictEqual(init.method, "GET");
    assert.instanceOf(init.signal, AbortSignal);
    assert.deepStrictEqual(init.headers, {
      Accept: "application/vnd.github+json",
      "User-Agent": "t3lab-audit-workflows",
      "X-GitHub-Api-Version": "2022-11-28",
      Authorization: `Bearer ${TOKEN}`,
    });
  });

  it("fails naming an active inherited workflow or an inactive local fork workflow", async () => {
    const active = fakeDeps({
      env: { GH_TOKEN: TOKEN },
      api: pagedApi(listedWorkflows({ "ci.yml": "active", "release.yml": "active" })),
    });
    assert.strictEqual(await auditWorkflows([], active.deps), 1);
    assert.deepStrictEqual(active.calls.stderr, [
      'audit-workflows: GitHub workflow states: inherited workflow is active: "CI" .github/workflows/ci.yml state=active',
      'audit-workflows: GitHub workflow states: inherited workflow is active: "Release" .github/workflows/release.yml state=active',
      "audit-workflows: GitHub workflow states: fix by hand (this audit only reads): gh workflow disable ci.yml --repo davidlokus/t3code-lmx; gh workflow disable release.yml --repo davidlokus/t3code-lmx",
    ]);

    for (const state of ["disabled_manually", "disabled_inactivity", "disabled_fork"]) {
      const disabled = fakeDeps({
        env: { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: "someone/t3code-lmx" },
        api: pagedApi(listedWorkflows({ "fork-ci.yml": state })),
      });
      assert.strictEqual(await auditWorkflows([], disabled.deps), 1, state);
      assert.deepStrictEqual(disabled.calls.stderr, [
        `audit-workflows: GitHub workflow states: fork workflow is not active: "Fork CI" .github/workflows/fork-ci.yml state=${state}`,
        "audit-workflows: GitHub workflow states: fix by hand (this audit only reads): gh workflow enable fork-ci.yml --repo someone/t3code-lmx",
      ]);
      assert.match(
        disabled.calls.fetch[0].url,
        /\/repos\/someone\/t3code-lmx\/actions\/workflows\?/,
      );
    }

    // Deleted while present here (this branch restores it) warns; a fork file not here is no gate.
    const workflows = [
      ...listedWorkflows({ "fork-release.yml": "deleted" }),
      apiWorkflow(1, "Fork Old", ".github/workflows/fork-old.yml", "disabled_manually"),
    ];
    const deleted = fakeDeps({ env: { GITHUB_TOKEN: TOKEN }, api: pagedApi(workflows) });
    assert.strictEqual(await auditWorkflows([], deleted.deps), 0);
    assert.deepStrictEqual(deleted.calls.stdout.slice(2), [
      'audit-workflows: GitHub workflow states: warning, fork workflow "Fork Release" .github/workflows/fork-release.yml state=deleted exists in HEAD; GitHub lists it as deleted until it is back on the default branch.',
      "audit-workflows: GitHub workflow states: ok, 28 workflows listed for davidlokus/t3code-lmx (authenticated): 1 fork-owned active, 25 inherited (25 disabled_manually), 2 other fork-owned (1 deleted, 1 disabled_manually).",
    ]);
  });

  it("reads every page, notes entries outside .github/workflows/, and fails on a short read", async () => {
    const many = [
      apiWorkflow(1, "Fork CI", ".github/workflows/fork-ci.yml", "active"),
      apiWorkflow(2, "Dependabot Updates", "dynamic/dependabot/dependabot-updates", "active"),
      ...Array.from({ length: 103 }, (_, index) =>
        apiWorkflow(
          10 + index,
          `Upstream ${index}`,
          `.github/workflows/up-${index}.yml`,
          "disabled_manually",
        ),
      ),
    ];
    const paged = fakeDeps({ env: { GITHUB_TOKEN: TOKEN }, api: pagedApi(many) });
    assert.strictEqual(await auditWorkflows([], paged.deps), 0);
    assert.deepStrictEqual(
      paged.calls.fetch.map(({ url }) => new URL(url).searchParams.get("page")),
      ["1", "2"],
    );
    assert.include(
      paged.calls.stdout,
      'audit-workflows: GitHub workflow states: notice, not audited because not under .github/workflows/: "Dependabot Updates" dynamic/dependabot/dependabot-updates state=active',
    );
    assert.strictEqual(
      paged.calls.stdout.at(-1),
      "audit-workflows: GitHub workflow states: ok, 105 workflows listed for davidlokus/t3code-lmx (authenticated): 1 fork-owned active, 103 inherited (103 disabled_manually), 1 not audited.",
    );

    const short = fakeDeps({
      env: { GITHUB_TOKEN: TOKEN },
      api: pagedApi(many.slice(0, 100), 105),
    });
    assert.strictEqual(await auditWorkflows([], short.deps), 1);
    assert.deepStrictEqual(short.calls.stderr, [
      "audit-workflows: GitHub workflow states: cannot confirm the workflow states: read 100 of the 105 workflows GitHub reports for davidlokus/t3code-lmx.",
    ]);
  });

  it("fails closed on HTTP errors, network errors and malformed bodies, never printing the token", async () => {
    const url = apiUrl("davidlokus/t3code-lmx", 1);
    const cases = [
      [
        () => response(403, { message: `API rate limit exceeded for ${TOKEN}` }, "Forbidden"),
        `GET ${url} returned HTTP 403 Forbidden (API rate limit exceeded for ***).`,
      ],
      [
        () => response(500, "<html>oops</html>", "Internal Server Error"),
        `GET ${url} returned HTTP 500 Internal Server Error.`,
      ],
      [
        () => {
          throw new TypeError("fetch failed", {
            cause: new Error(`getaddrinfo ENOTFOUND ${TOKEN}`),
          });
        },
        `GET ${url} failed (TypeError: fetch failed: getaddrinfo ENOTFOUND ***).`,
      ],
      [
        () => {
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        },
        `GET ${url} failed (timed out after 15s).`,
      ],
      [
        () => response(200, "{not json"),
        `GET ${url} returned HTTP 200 OK with a body that is not valid JSON.`,
      ],
      [
        () => response(200, { total_count: 1, workflows: [{ path: ".github/workflows/ci.yml" }] }),
        `GET ${url} returned HTTP 200 OK with JSON that is not a workflow list.`,
      ],
    ];
    for (const [api, detail] of cases) {
      const { deps, calls, lines } = fakeDeps({ env: { GITHUB_TOKEN: TOKEN }, api });
      assert.strictEqual(await auditWorkflows([], deps), 1, detail);
      assert.deepStrictEqual(calls.stderr, [
        `audit-workflows: GitHub workflow states: cannot confirm the workflow states: ${detail}`,
      ]);
      assert.strictEqual(calls.fetch[0].init.headers.Authorization, `Bearer ${TOKEN}`);
      for (const line of lines()) assert.notInclude(line, TOKEN);
    }
  });

  it("calls the API unauthenticated with --check-api and skips it with neither token nor flag", async () => {
    const anonymous = fakeDeps();
    assert.strictEqual(await auditWorkflows(["--check-api"], anonymous.deps), 0);
    assert.notProperty(anonymous.calls.fetch[0].init.headers, "Authorization");
    assert.match(anonymous.calls.stdout.at(-1), /\(unauthenticated\): 2 fork-owned active/);

    const skipped = fakeDeps({ env: { GITHUB_TOKEN: "", GH_TOKEN: "" } });
    assert.strictEqual(await auditWorkflows([], skipped.deps), 0);
    assert.deepStrictEqual(skipped.calls.stdout, [FILES_OK, STATES_SKIPPED]);
    assert.lengthOf(skipped.calls.fetch, 0);
  });

  it("runs both checks and reports both failures in one run", async () => {
    const { deps, calls } = fakeDeps({
      env: { GITHUB_TOKEN: TOKEN },
      git: { diff: [["M", ".github/workflows/ci.yml"]] },
      api: pagedApi(listedWorkflows({ "ci.yml": "active" })),
    });
    assert.strictEqual(await auditWorkflows([], deps), 1);
    assert.deepStrictEqual(calls.stderr, [
      "audit-workflows: workflow files: modified .github/workflows/ci.yml",
      filesFix("1 inherited workflow file differs"),
      'audit-workflows: GitHub workflow states: inherited workflow is active: "CI" .github/workflows/ci.yml state=active',
      "audit-workflows: GitHub workflow states: fix by hand (this audit only reads): gh workflow disable ci.yml --repo davidlokus/t3code-lmx",
    ]);
  });

  it("exits 2 with the usage line on unknown options or arguments, before any git or network", async () => {
    for (const args of [["--bogus"], ["origin/main"], ["--check-api", "extra"], ["-h"]]) {
      const { deps, calls } = fakeDeps({ env: { GITHUB_TOKEN: TOKEN } });
      assert.strictEqual(await auditWorkflows(args, deps), 2, args.join(" "));
      assert.strictEqual(calls.stderr.at(-1), USAGE);
      assert.lengthOf(calls.git, 0);
      assert.lengthOf(calls.fetch, 0);
    }
  });

  it("audits a real repository: committed, uncommitted and untracked changes, full and sparse", () => {
    const { repo, git, upstream, run } = createFixtureRepo();
    const expectPass = (base, { heads = "HEAD", compared = 2 } = {}) => {
      const result = run();
      assert.strictEqual(result.status, 0, result.stderr);
      assert.strictEqual(
        result.stdout.split("\n")[0],
        `audit-workflows: workflow files: ok, ${compared} inherited workflow files compared, none differ from upstream base ${base.slice(0, 10)} (merge base of origin/main and ${heads}).`,
      );
    };
    const expectFail = (lines) => {
      const result = run();
      assert.strictEqual(result.status, 1, result.stdout);
      assert.deepStrictEqual(result.stderr.trim().split("\n").slice(0, -1), lines);
      return result.stderr;
    };

    expectPass(upstream);
    writeFile(repo, ".github/workflows/fork-ci.yml", "# fork change\n", { append: true });
    writeFile(repo, ".github/workflows/fork-new.yaml", "name: New\n");
    writeFile(repo, ".github/workflows-other/fork-x.yml", "name: X\n");
    expectPass(upstream);
    git("checkout", "--", ".github/workflows/fork-ci.yml");
    git("clean", "-fdq", "--", ".github");

    writeFile(repo, ".github/workflows/ci.yml", "\n", { append: true });
    expectFail(["audit-workflows: workflow files: modified .github/workflows/ci.yml"]);
    git("checkout", "--", ".github/workflows/ci.yml");
    writeFile(repo, ".github/workflows/new-upstream.yml", "name: New\n");
    expectFail(["audit-workflows: workflow files: untracked .github/workflows/new-upstream.yml"]);
    git("clean", "-fdq", "--", ".github");
    expectPass(upstream);

    writeFile(repo, ".github/workflows/ci.yml", "# fork edit\n", { append: true });
    git("rm", "-q", ".github/workflows/release.yml");
    git("commit", "-qam", "edit inherited workflows");
    const committed = [
      "audit-workflows: workflow files: modified .github/workflows/ci.yml",
      "audit-workflows: workflow files: deleted .github/workflows/release.yml",
    ];
    const fullVerdict = expectFail(committed);
    // Fork CI's plan job checks out neither file; skip-worktree entries compare from the index.
    git("sparse-checkout", "set", "--no-cone", "/fork/scripts/audit-workflows.mjs");
    assert.isFalse(NodeFS.existsSync(NodePath.join(repo, ".github")));
    assert.strictEqual(expectFail(committed), fullVerdict);
    git("reset", "-q", "--hard", "HEAD~1");
    expectPass(upstream);
    git("sparse-checkout", "disable");

    // Upstream moves on; until this branch merges it, the base stays where the branch forked.
    git("checkout", "-q", "--detach", upstream);
    writeFile(repo, ".github/workflows/ci.yml", "# upstream edit\n", { append: true });
    writeFile(repo, ".github/workflows/new-upstream.yml", "name: New\n");
    git("add", "-A");
    git("commit", "-q", "-m", "upstream moves on");
    const next = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/main", next);
    git("checkout", "-q", "lmx-lab");
    expectPass(upstream);
    git("merge", "-q", "--no-ff", "--no-commit", next);
    expectPass(next, { heads: "HEAD + MERGE_HEAD", compared: 3 });
    git("commit", "-q", "-m", "sync upstream");
    expectPass(next, { compared: 3 });

    git("update-ref", "-d", "refs/remotes/origin/main");
    const missing = run();
    assert.strictEqual(missing.status, 1);
    assert.include(missing.stderr, "cannot resolve origin/main; run git fetch origin main");
    const allowed = run(["--allow-missing-main"]);
    assert.strictEqual(allowed.status, 0, allowed.stderr);
    assert.include(allowed.stdout, "workflow files: skipped, origin/main is not available");
    assert.include(allowed.stdout, "GitHub workflow states: skipped");
  });
});
