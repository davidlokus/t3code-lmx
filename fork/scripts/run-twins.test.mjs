import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import { afterEach, assert, describe, it } from "vite-plus/test";

import {
  CONFIG_PATH,
  USAGE,
  matchesSource,
  parseConfig,
  runTwins,
  selectTwins,
  sourcePatternProblem,
} from "./run-twins.mjs";

const SCRIPT_PATH = NodeURL.fileURLToPath(new URL("./run-twins.mjs", import.meta.url));
const createdRoots = [];

afterEach(() => {
  while (createdRoots.length > 0) {
    const dir = createdRoots.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

const RULES = [
  {
    id: "one",
    description: "One.",
    sources: ["src/a.ts"],
    tests: ["t/shared.test.ts", "t/one.test.ts"],
  },
  {
    id: "two",
    description: "Two.",
    sources: ["src/b*"],
    tests: ["t/two.test.ts", "t/shared.test.ts"],
  },
  { id: "three", description: "Three.", sources: ["src/c.ts"], tests: ["t/three.test.ts"] },
];

function fakeDeps({
  rules = RULES,
  changed = [],
  untracked = [],
  resolvable = true,
  existing = RULES.flatMap((rule) => rule.tests),
  testStatus = 0,
} = {}) {
  const calls = { git: [], runTests: [], stdout: [], stderr: [] };
  const output = (stdout) => ({ status: 0, stdout, stderr: "" });
  const deps = {
    readConfig: () => JSON.stringify({ rules }),
    git: (args) => {
      calls.git.push(args);
      if (args[0] === "rev-parse") return { status: resolvable ? 0 : 1, stdout: "", stderr: "" };
      if (args[0] === "merge-base") return output("0123456789abcdef\n");
      if (args[0] === "diff") return output(changed.map((file) => `${file}\n`).join(""));
      if (args[0] === "ls-files") return output(untracked.map((file) => `${file}\n`).join(""));
      throw new Error(`unexpected git ${args.join(" ")}`);
    },
    isFile: (path) => existing.includes(path),
    runTests: (tests) => {
      calls.runTests.push(tests);
      return testStatus;
    },
    stdout: (line) => calls.stdout.push(line),
    stderr: (line) => calls.stderr.push(line),
  };
  return { deps, calls };
}

function runGit(args, cwd) {
  return NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writeFile(root, relativePath, content) {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, relativePath)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(root, relativePath), content, "utf8");
}

// A repo with the script at fork/scripts/, so it resolves this repo as its root.
function createFixtureRepo() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3lab-twins-test-"));
  createdRoots.push(root);
  const repo = NodePath.join(root, "repo");
  NodeFS.mkdirSync(repo);
  runGit(["init", "-b", "lmx-lab"], repo);
  runGit(["config", "user.name", "T3 Lab Test"], repo);
  runGit(["config", "user.email", "t3lab-test@example.com"], repo);

  const rule = (id, source) => ({
    id,
    description: `Fires on ${id} changes.`,
    sources: [source],
    tests: [`tests/${id}.test.ts`],
  });
  const rules = [
    rule("committed", "src/committed.ts"),
    rule("staged", "src/staged.ts"),
    rule("unstaged", "src/unstaged.ts"),
    rule("untracked", "src/new-*"),
    rule("base-only", "src/base-only.ts"),
    rule("untouched", "src/untouched.ts"),
  ];
  writeFile(repo, CONFIG_PATH, JSON.stringify({ rules }, null, 2));
  NodeFS.mkdirSync(NodePath.join(repo, "fork", "scripts"), { recursive: true });
  NodeFS.copyFileSync(SCRIPT_PATH, NodePath.join(repo, "fork", "scripts", "run-twins.mjs"));
  for (const { id } of rules) writeFile(repo, `tests/${id}.test.ts`, "\n");
  for (const name of ["committed", "staged", "unstaged", "base-only", "untouched"]) {
    writeFile(repo, `src/${name}.ts`, "export {};\n");
  }
  runGit(["add", "-A"], repo);
  runGit(["commit", "-m", "base"], repo);

  // A commit on the base branch after the feature forks must not count as a feature change.
  runGit(["checkout", "-b", "feature"], repo);
  runGit(["checkout", "lmx-lab"], repo);
  writeFile(repo, "src/base-only.ts", "export const base = 1;\n");
  runGit(["commit", "-am", "base moves on"], repo);
  runGit(["update-ref", "refs/remotes/origin/lmx-lab", "HEAD"], repo);
  runGit(["checkout", "feature"], repo);

  writeFile(repo, "src/committed.ts", "export const committed = 1;\n");
  runGit(["commit", "-am", "feature commit"], repo);
  writeFile(repo, "src/staged.ts", "export const staged = 1;\n");
  runGit(["add", "src/staged.ts"], repo);
  writeFile(repo, "src/unstaged.ts", "export const unstaged = 1;\n");
  writeFile(repo, "src/new-file.ts", "export {};\n");

  const fakeBin = NodePath.join(root, "fake-bin");
  const vpLog = NodePath.join(root, "vp.log");
  NodeFS.mkdirSync(fakeBin);
  NodeFS.writeFileSync(
    NodePath.join(fakeBin, "vp"),
    `#!/bin/sh\nprintf '%s|%s\\n' "$PWD" "$*" >> "${vpLog}"\nexit "\${FAKE_VP_STATUS:-0}"\n`,
    { mode: 0o755 },
  );
  const script = NodePath.join(repo, "fork", "scripts", "run-twins.mjs");
  const run = (args, env = {}) =>
    NodeChildProcess.spawnSync(NodeProcess.execPath, [script, ...args], {
      cwd: repo,
      encoding: "utf8",
      env: { ...NodeProcess.env, PATH: `${fakeBin}:${NodeProcess.env.PATH ?? ""}`, ...env },
    });
  return { repo, vpLog, run };
}

describe("fork/scripts/run-twins.mjs", () => {
  it("matches exact paths and trailing-* prefixes only", () => {
    assert.isTrue(matchesSource("pkg/adapter.ts", "pkg/adapter.ts"));
    assert.isFalse(matchesSource("pkg/adapter.ts", "pkg/adapter.tsx"));
    assert.isFalse(matchesSource("pkg/adapter.ts", "other/pkg/adapter.ts"));
    assert.isTrue(matchesSource("pkg/connection*", "pkg/connection.ts"));
    assert.isTrue(matchesSource("pkg/connection*", "pkg/connection.test.ts"));
    assert.isFalse(matchesSource("pkg/connection*", "pkg/conn.ts"), "shorter sibling");
    assert.isFalse(matchesSource("pkg/connection*", "pkg/connectio.ts"));
    assert.isTrue(matchesSource("pkg/dir/*", "pkg/dir/deep/file.ts"));
    assert.isFalse(matchesSource("pkg/dir/*", "pkg/dirx/file.ts"));

    for (const valid of ["pkg/adapter.ts", "pkg/connection*", "pkg/dir/*", "README.md"]) {
      assert.isNull(sourcePatternProblem(valid), valid);
    }
    for (const wildcard of [
      "*",
      "pkg/**",
      "**/adapter.ts",
      "pkg/*/adapter.ts",
      "pkg/*.ts",
      "pkg/adapter.ts**",
      "pkg/adapter?.ts",
      "pkg/[ab].ts",
      "pkg/{a,b}.ts",
    ]) {
      assert.match(sourcePatternProblem(wildcard) ?? "", /wildcard|path before/, wildcard);
    }
    for (const badPath of [
      "",
      "/abs/a.ts",
      "./a.ts",
      "pkg/../a.ts",
      "pkg//a.ts",
      "pkg\\a.ts",
      "pkg/",
    ]) {
      assert.isString(sourcePatternProblem(badPath), JSON.stringify(badPath));
    }
  });

  it("selects each matched rule's tests once, in rule order", () => {
    const files = ["docs/readme.md", "src/a.ts", "src/b1.ts", "src/b2.ts"];
    const selection = selectTwins(RULES, files);
    assert.deepStrictEqual(selection, {
      matched: [
        { id: "one", changedFiles: ["src/a.ts"], tests: RULES[0].tests },
        { id: "two", changedFiles: ["src/b1.ts", "src/b2.ts"], tests: RULES[1].tests },
      ],
      tests: ["t/shared.test.ts", "t/one.test.ts", "t/two.test.ts"],
    });
    assert.deepStrictEqual(selectTwins(RULES, [...files].reverse()).tests, selection.tests);
    assert.deepStrictEqual(selectTwins(RULES, ["docs/readme.md", "src/d.ts"]), {
      matched: [],
      tests: [],
    });
  });

  it("rejects invalid config naming the rule and field", () => {
    const rule = { id: "ok", description: "Ok.", sources: ["src/a.ts"], tests: ["t/a.test.ts"] };
    const cases = [
      [[rule, { ...rule }], /rule "ok" field "id": is used by more than one rule/],
      [[{ ...rule, tests: [] }], /rule "ok" field "tests": must be a non-empty array/],
      [
        [{ ...rule, sources: ["src/**"] }],
        /rule "ok" field "sources\[0\]": "src\/\*\*" uses a wildcard/,
      ],
      [
        [{ ...rule, tests: ["t/*.test.ts"] }],
        /rule "ok" field "tests\[0\]": .* must be an exact path/,
      ],
      [
        [{ ...rule, sources: ["src/a.ts", "src/a.ts"] }],
        /field "sources\[1\]": .* is listed twice/,
      ],
      [[{ ...rule, id: "Not_Kebab" }], /rule "Not_Kebab" field "id": must be a kebab-case string/],
      [[{ ...rule, description: " " }], /rule "ok" field "description"/],
      [[rule, { description: "No id." }], /rule #2 field "id"/],
      [[{ ...rule, test: [] }], /rule "ok" field "test": is not one of/],
    ];
    for (const [rules, message] of cases) {
      assert.throws(() => parseConfig(JSON.stringify({ rules })), message);
    }
    assert.throws(() => parseConfig("{"), /is not valid JSON/);
    assert.throws(() => parseConfig("[]"), /must be an object with a "rules" array/);

    const { deps, calls } = fakeDeps({ rules: [rule, rule], changed: ["src/a.ts"] });
    assert.strictEqual(runTwins(["--dry-run"], deps), 1);
    assert.match(calls.stderr.join("\n"), /^run-twins: fork\/ci-twins\.json rule "ok" field "id"/);
    assert.lengthOf(calls.git, 0, "config is validated before git runs");
  });

  it("exits 0 without running tests when no rule matches", () => {
    const { deps, calls } = fakeDeps({ changed: ["docs/readme.md"], untracked: ["notes.txt"] });
    assert.strictEqual(runTwins([], deps), 0);
    assert.lengthOf(calls.runTests, 0);
    assert.deepStrictEqual(calls.stdout, [
      "run-twins: no twin rule matches the 2 changed files since 0123456789 (merge base with origin/lmx-lab).",
    ]);
  });

  it("runs the selected tests, changed ones included, and exits with their status", () => {
    const { deps, calls } = fakeDeps({
      changed: ["src/a.ts", "src/b1.ts", "t/one.test.ts"],
      testStatus: 3,
    });
    assert.strictEqual(runTwins(["abc123"], deps), 3);
    assert.deepStrictEqual(calls.runTests, [
      ["t/shared.test.ts", "t/one.test.ts", "t/two.test.ts"],
    ]);
    assert.include(calls.stdout, "run-twins: rule one matched by src/a.ts");
    assert.include(calls.stdout, "run-twins: twin test t/two.test.ts");
    assert.deepStrictEqual(calls.git[0], ["rev-parse", "--verify", "--quiet", "abc123^{commit}"]);
  });

  it("previews with --dry-run and --json without running tests", () => {
    const dryRun = fakeDeps({ changed: ["src/c.ts"] });
    assert.strictEqual(runTwins(["--dry-run"], dryRun.deps), 0);
    assert.lengthOf(dryRun.calls.runTests, 0);
    assert.include(dryRun.calls.stdout, "run-twins: twin test t/three.test.ts");

    const json = fakeDeps({ changed: ["src/a.ts", "src/c.ts"], untracked: ["src/b9.ts"] });
    assert.strictEqual(runTwins(["--json", "origin/main"], json.deps), 0);
    assert.lengthOf(json.calls.runTests, 0);
    assert.lengthOf(json.calls.stdout, 1);
    assert.deepStrictEqual(JSON.parse(json.calls.stdout[0]), {
      baseRef: "origin/main",
      mergeBase: "0123456789abcdef",
      changedFileCount: 3,
      matchedRules: [
        { id: "one", changedFiles: ["src/a.ts"] },
        { id: "two", changedFiles: ["src/b9.ts"] },
        { id: "three", changedFiles: ["src/c.ts"] },
      ],
      tests: ["t/shared.test.ts", "t/one.test.ts", "t/two.test.ts", "t/three.test.ts"],
    });
  });

  it("fails without running anything on a missing test, unresolved base, or bad arguments", () => {
    for (const flags of [[], ["--dry-run"], ["--json"]]) {
      const missing = fakeDeps({ changed: ["src/b1.ts"], existing: ["t/shared.test.ts"] });
      assert.strictEqual(runTwins(flags, missing.deps), 1);
      assert.lengthOf(missing.calls.runTests, 0);
      assert.lengthOf(missing.calls.stdout, 0);
      assert.deepStrictEqual(missing.calls.stderr, [
        "run-twins: rule two lists missing test file t/two.test.ts",
      ]);
    }

    const unresolved = fakeDeps({ resolvable: false });
    assert.strictEqual(runTwins([], unresolved.deps), 1);
    assert.match(unresolved.calls.stderr[0], /"origin\/lmx-lab".*git fetch origin lmx-lab/);

    for (const args of [["--bogus"], ["one", "two"], ["-n"]]) {
      const bad = fakeDeps();
      assert.strictEqual(runTwins(args, bad.deps), 2, args.join(" "));
      assert.strictEqual(bad.calls.stderr.at(-1), USAGE);
      assert.lengthOf(bad.calls.git, 0);
    }
  });

  it("collects committed, staged, unstaged, and untracked changes against the merge base", () => {
    const { repo, vpLog, run } = createFixtureRepo();

    const json = run(["--json"]);
    assert.strictEqual(json.status, 0, json.stderr);
    const report = JSON.parse(json.stdout);
    assert.strictEqual(report.baseRef, "origin/lmx-lab");
    assert.strictEqual(report.mergeBase, runGit(["merge-base", "HEAD", "origin/lmx-lab"], repo));
    assert.strictEqual(report.changedFileCount, 4);
    assert.deepStrictEqual(
      report.matchedRules.map(({ id }) => id),
      ["committed", "staged", "unstaged", "untracked"],
    );
    assert.deepStrictEqual(report.matchedRules.find(({ id }) => id === "untracked").changedFiles, [
      "src/new-file.ts",
    ]);

    const passing = run([]);
    assert.strictEqual(passing.status, 0, passing.stderr);
    const failing = run(["origin/lmx-lab"], { FAKE_VP_STATUS: "7" });
    assert.strictEqual(failing.status, 7);
    const tests = report.tests.join(" ");
    assert.deepStrictEqual(NodeFS.readFileSync(vpLog, "utf8").trim().split("\n"), [
      `${NodeFS.realpathSync(repo)}|test run ${tests}`,
      `${NodeFS.realpathSync(repo)}|test run ${tests}`,
    ]);

    const unresolved = run(["origin/nope", "--dry-run"]);
    assert.strictEqual(unresolved.status, 1);
    assert.match(
      unresolved.stderr,
      /cannot resolve base ref "origin\/nope".*git fetch origin nope/,
    );

    const badFlag = run(["--nope"]);
    assert.strictEqual(badFlag.status, 2);
    assert.include(badFlag.stderr, USAGE);
  });
});
