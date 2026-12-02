import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import { afterEach, assert, describe, it } from "vite-plus/test";

import { SECTIONS, USAGE, checkBody, checkPrBody, matchLabel } from "./check-pr-body.mjs";

const SCRIPT_PATH = NodeURL.fileURLToPath(new URL("./check-pr-body.mjs", import.meta.url));
const createdRoots = [];

afterEach(() => {
  while (createdRoots.length > 0) {
    const dir = createdRoots.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function prBody({ verified = "- ran X", broken = "- broke Y", notTried = "- Windows" } = {}) {
  return [
    "Summary of the change.",
    "",
    "### Verified",
    verified,
    "",
    "### Broken by hand",
    broken,
    "",
    "### Not tried",
    notTried,
    "",
  ].join("\n");
}

const OK = { ok: true, missing: [], empty: [] };
const verdict = (body) => {
  const { ok, missing, empty } = checkBody(body);
  return { ok, missing, empty };
};
const sectionOf = (body, name) => checkBody(body).sections.find((section) => section.name === name);

// Shaped like PR #50's body (gh pr view 50 --repo davidlokus/t3code-lmx), shortened.
const REAL_PR_BODY = `Every agent session previously eagerly loaded 117.9 KB via \`CLAUDE.md\`.

### Changes
- **P0-1 (Ledger extraction)**: Moved the sync baseline table into \`FORK-LEDGER.md\`.

### Verified
- \`vp test run packages/shared/src/forkIdentity.guard.test.ts\`: 12/12 tests passed.
- \`vp run check:changed origin/lmx-lab\`: format, lint, knip, typecheck (38 packages), and tests (2 files) all passed.

### Broken by hand
- Replaced \`macos-26\` with \`macos-15\` in \`FORK.md\` → \`forkIdentity.guard.test.ts\` failed. Restored and re-verified 12/12 pass.

### Not tried
- Remote GitHub \`Fork CI\` (runs on this PR).

Orchestrated & reviewed by Gemini 4 Neon (High) (Antigravity); implemented by Claude Opus 5.5 xhigh subagents.
`;

// Shaped like the body of commit 1a54bb924a on this branch, shortened.
const REAL_COMMIT_BODY = `\`fork/scripts/*.test.mjs\` did not reliably run in CI.

Verified:
- \`vp test run fork/scripts/*.test.mjs\` (the exact workflow command, run
  under bash): 3 files, 25 tests passed.

Broken by hand (each restored and confirmed with \`cmp\`):
- Removed the hook: \`decide(["fork/scripts/worktree-task.mjs"])\` went
  back to 44 affected packages and the guard FAILED ("must affect no
  package").

Not tried:
- A GitHub Actions run.

Implemented by Claude Opus 5.5 (Claude Code subagent); reviewed and
verified by Claude Fable 5.2 (Claude Code).

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>
`;

function fakeDeps({ env = {}, stdin, stdinIsTTY = false, files = {} } = {}) {
  const calls = { stdout: [], stderr: [], readFile: [], readStdin: 0 };
  const deps = {
    env,
    readFile: (path) => {
      calls.readFile.push(path);
      if (!(path in files)) {
        throw Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: "ENOENT" });
      }
      return files[path];
    },
    readStdin: async () => {
      calls.readStdin += 1;
      return stdin ?? "";
    },
    stdinIsTTY,
    stdout: (line) => calls.stdout.push(line),
    stderr: (line) => calls.stderr.push(line),
  };
  return { deps, calls };
}

const ADVICE =
  /^check-pr-body: add "Verified", "Broken by hand" and "Not tried" sections .*FORK\.md requires \("Agent 交付、审查与自进化协议", rule 1;.*push a commit, or close and reopen the PR/;

describe("fork/scripts/check-pr-body.mjs", () => {
  it("accepts every heading and label form, with content below or on the same line", () => {
    const forms = [
      "# {}",
      "## {}",
      "###### {}",
      "### {}:",
      "## {} ##",
      "**{}**",
      "**{}:**",
      "**{}**:",
      "__{}__",
      "{}:",
      "{}：",
      "{}",
      "`{}`:",
      "- {}:",
      "* {}:",
      "+ {}:",
      "1. {}:",
      "2) {}:",
      "- **{}**:",
      "- **{}:**",
      "  - **{}:**",
      "- **`{}`**:",
      "{} (each restored and confirmed with `cmp`):",
      "### {} (macOS)",
    ];
    for (const form of forms) {
      for (const transform of [(s) => s, (s) => s.toLowerCase(), (s) => s.toUpperCase()]) {
        const lines = SECTIONS.flatMap((name) => [
          form.replace("{}", transform(name)),
          "- done",
          "",
        ]);
        assert.deepStrictEqual(verdict(lines.join("\n")), OK, transform(form));
      }
      for (const name of SECTIONS) {
        const label = matchLabel(form.replace("{}", name));
        assert.deepStrictEqual(label, { section: name, rest: "" }, form);
      }
    }

    for (const form of [
      "- **{}**: {}-text",
      "- {}: {}-text",
      "**{}:** {}-text",
      "1. {}: {}-text",
    ]) {
      const lines = SECTIONS.map((name) => form.replaceAll("{}", name));
      assert.deepStrictEqual(verdict(lines.join("\n")), OK, form);
      assert.deepStrictEqual(matchLabel(form.replaceAll("{}", "Not tried")), {
        section: "Not tried",
        rest: "Not tried-text",
      });
    }
    assert.deepStrictEqual(matchLabel("### Broken  by\thand"), {
      section: "Broken by hand",
      rest: "",
    });
  });

  it("does not count the words in prose, or labels with other words before the colon", () => {
    const prose = [
      "we verified that the guard fails",
      "Not tried yet on Windows.",
      "Not tried (yet).",
      "verified by Claude Fable 5.2 (Claude Code).",
      "- Verified locally: `vp fmt --check` PASS.",
      "- **Verified on the updated head:** 50 sidebar tests.",
      "The Not tried list is below.",
      "Broken by hand tests: none",
      "**Verified",
      "Verified**:",
      "**Verified__:",
      "#Verified",
      "Unverified:",
      "### Verification",
    ];
    for (const line of prose) assert.isNull(matchLabel(line), line);
    const { missing } = checkBody(prose.map((line) => `${line}\n- content`).join("\n"));
    assert.deepStrictEqual(missing, SECTIONS);
  });

  it("reports each missing section by name", () => {
    assert.deepStrictEqual(verdict(prBody()), OK);
    for (const name of SECTIONS) {
      const body = prBody().replace(`### ${name}\n`, "");
      assert.deepStrictEqual(verdict(body), { ok: false, missing: [name], empty: [] }, name);
      assert.strictEqual(sectionOf(body, name)?.status, "missing");
    }
    assert.deepStrictEqual(verdict(""), { ok: false, missing: SECTIONS, empty: [] });
  });

  it("reports each empty section: blank, HTML comments only, or a placeholder", () => {
    const blank = [
      "",
      "   \n\t",
      "<!-- describe what you ran -->",
      "<!--\nmulti\nline\n-->",
      "-",
      "- ",
      "- [ ]",
      "--- ***",
    ];
    const placeholders = [
      "TODO",
      "TBD",
      "...",
      "…",
      "xxx",
      "XXXX",
      "<fill in>",
      "<describe what you ran>",
      "- TODO",
      "**TBD**",
      "TODO TBD",
    ];
    const keys = { Verified: "verified", "Broken by hand": "broken", "Not tried": "notTried" };
    for (const name of SECTIONS) {
      for (const [content, reason] of [
        ...blank.map((text) => [text, "blank"]),
        ...placeholders.map((text) => [text, "placeholder"]),
      ]) {
        const body = prBody({ [keys[name]]: content });
        assert.deepStrictEqual(verdict(body), { ok: false, missing: [], empty: [name] }, content);
        assert.strictEqual(sectionOf(body, name)?.emptyReason, reason, content);
      }
    }
    // Template text is not content, but an autolink or a placeholder with real words is.
    assert.isTrue(checkBody(prBody({ verified: "<https://github.com/x/y/actions/runs/1>" })).ok);
    assert.isTrue(
      checkBody(prBody({ verified: "TODO: confirm on Linux; ran vp test locally" })).ok,
    );
    assert.isTrue(checkBody(prBody({ verified: "<!-- hint -->\n- ran X <!-- inline -->" })).ok);
  });

  it("accepts N/A for Broken by hand and Not tried, but not for Verified", () => {
    const notApplicable = [
      "N/A",
      "NA",
      "n/a",
      "N.A.",
      "none",
      "None.",
      "无",
      "不适用",
      "不适用于纯文档改动",
      "- N/A (docs-only change)",
      "N/A: docs only",
      "**N/A**",
      "N/A because docs only",
    ];
    for (const text of notApplicable) {
      assert.isTrue(checkBody(prBody({ broken: text })).ok, `Broken by hand: ${text}`);
      assert.isTrue(checkBody(prBody({ notTried: text })).ok, `Not tried: ${text}`);
      const body = prBody({ verified: text });
      assert.deepStrictEqual(verdict(body), { ok: false, missing: [], empty: ["Verified"] }, text);
      assert.strictEqual(sectionOf(body, "Verified")?.emptyReason, "not-applicable", text);
    }
    for (const text of ["none of the tests failed", "无报错，测试通过", "NAS backup restored"]) {
      assert.isTrue(checkBody(prBody({ verified: text })).ok, text);
    }
    // "N/A for mobile" starts with N/A, so a Verified section holding only it stays empty.
    assert.deepStrictEqual(verdict(prBody({ verified: "- N/A for mobile" })).empty, ["Verified"]);
    assert.isTrue(checkBody(prBody({ verified: "- N/A for mobile\n- ran web tests" })).ok);
  });

  it("ends a section at the next heading of any level, ignoring headings inside code fences", () => {
    const cut = "### Verified\n\n## Notes\nlong notes\n### Broken by hand\nx\n### Not tried\ny\n";
    assert.deepStrictEqual(verdict(cut), { ok: false, missing: [], empty: ["Verified"] });
    assert.deepStrictEqual(
      verdict("### Verified\n#### Details\n- ran X\n### Broken by hand\nx\n### Not tried\ny"),
      { ok: false, missing: [], empty: ["Verified"] },
    );

    const fenced = prBody({ verified: "```bash\n# run the guard\nvp test run\n```" });
    assert.deepStrictEqual(verdict(fenced), OK);
    const emptyFence = prBody({ verified: "```bash\n```" });
    assert.deepStrictEqual(verdict(emptyFence).empty, ["Verified"]);
    const fakeLabel = "### Verified\n~~~\n### Not tried\n~~~\n### Broken by hand\nx\n";
    assert.deepStrictEqual(verdict(fakeLabel), { ok: false, missing: ["Not tried"], empty: [] });
    // An unclosed fence runs to the end of the body, as in GitHub's renderer.
    assert.deepStrictEqual(verdict("```\n### Verified\nx").missing, SECTIONS);
    // Inline triple backticks do not open a fence.
    assert.deepStrictEqual(verdict(prBody({ verified: "```vp test run``` passed" })), OK);
    // A commented-out label does not count.
    assert.deepStrictEqual(
      verdict(prBody().replace("### Not tried", "<!-- ### Not tried -->")).missing,
      ["Not tried"],
    );
  });

  it("passes a section that appears twice when either occurrence has content", () => {
    const twice = `### Verified\n\n## Intro\n${prBody()}`;
    assert.deepStrictEqual(verdict(twice), OK);
    assert.strictEqual(sectionOf(twice, "Verified")?.occurrences, 2);
    const bothEmpty = `### Verified\nTODO\n## Intro\n${prBody({ verified: "" })}`;
    assert.deepStrictEqual(verdict(bothEmpty).empty, ["Verified"]);
  });

  it("handles CRLF and CR line endings and a byte order mark", () => {
    assert.deepStrictEqual(verdict(prBody().replaceAll("\n", "\r\n")), OK);
    assert.deepStrictEqual(verdict(prBody().replaceAll("\n", "\r")), OK);
    assert.deepStrictEqual(verdict(`\uFEFF${prBody()}`.replaceAll("\n", "\r\n")), OK);
    assert.deepStrictEqual(
      verdict(prBody({ broken: "\r\n<!--\r\nhint\r\n-->" }).replaceAll("\n", "\r\n")).empty,
      ["Broken by hand"],
    );
  });

  it("passes real-shaped PR and commit bodies", () => {
    assert.deepStrictEqual(verdict(REAL_PR_BODY), OK);
    assert.deepStrictEqual(verdict(REAL_COMMIT_BODY), OK);
    assert.deepStrictEqual(
      verdict(REAL_PR_BODY.replace("### Broken by hand\n", "### Broken by hand\n\n### Extra\n"))
        .empty,
      ["Broken by hand"],
    );
  });

  it("treats shell metacharacters in the body as inert text and never prints the body", async () => {
    const hostile = prBody({
      verified: "- $(rm -rf /) `id` \"quoted\" 'single' ${HOME} $((1+1)); echo pwned | sh",
      notTried: "- \\\n$(touch /tmp/never)\n`whoami`",
    });
    assert.deepStrictEqual(verdict(hostile), OK);
    const { deps, calls } = fakeDeps({ env: { PR_BODY: hostile } });
    assert.strictEqual(await checkPrBody([], deps), 0);
    for (const line of [...calls.stdout, ...calls.stderr]) {
      for (const fragment of ["rm -rf", "whoami", "pwned", "touch"])
        assert.notInclude(line, fragment);
    }
    const failing = fakeDeps({ env: { PR_BODY: hostile.replace("### Not tried", "") } });
    assert.strictEqual(await checkPrBody([], failing.deps), 1);
    for (const line of failing.calls.stderr) assert.notInclude(line, "whoami");
  });

  it("reads PR_BODY, then stdin, and --file before both", async () => {
    const env = fakeDeps({ env: { PR_BODY: prBody() }, stdin: "", stdinIsTTY: false });
    assert.strictEqual(await checkPrBody([], env.deps), 0);
    assert.deepStrictEqual(env.calls.stdout, [
      "check-pr-body: ok, PR_BODY has the Verified, Broken by hand and Not tried sections, each with content.",
    ]);
    assert.lengthOf(env.calls.stderr, 0);
    assert.strictEqual(env.calls.readStdin, 0);

    const stdin = fakeDeps({ stdin: prBody() });
    assert.strictEqual(await checkPrBody([], stdin.deps), 0);
    assert.strictEqual(stdin.calls.readStdin, 1);
    assert.match(stdin.calls.stdout[0], /^check-pr-body: ok, stdin has/);

    for (const argv of [["--file", "body.md"], ["--file=body.md"]]) {
      const file = fakeDeps({ env: { PR_BODY: "" }, files: { "body.md": prBody() } });
      assert.strictEqual(await checkPrBody(argv, file.deps), 0, argv.join(" "));
      assert.deepStrictEqual(file.calls.readFile, ["body.md"]);
      assert.strictEqual(file.calls.readStdin, 0);
    }

    const dash = fakeDeps({ env: { PR_BODY: "" }, stdin: prBody(), stdinIsTTY: true });
    assert.strictEqual(await checkPrBody(["--file", "-"], dash.deps), 0);
    assert.strictEqual(dash.calls.readStdin, 1);
  });

  it("exits 1 naming each missing or empty section, then says how to fix it", async () => {
    const empty = fakeDeps({ env: { PR_BODY: "" }, stdin: prBody() });
    assert.strictEqual(await checkPrBody([], empty.deps), 1);
    assert.strictEqual(empty.calls.readStdin, 0, "a set but empty PR_BODY is the body");
    assert.deepStrictEqual(empty.calls.stderr.slice(0, 3), [
      'check-pr-body: missing section "Verified": no heading or label line for it.',
      'check-pr-body: missing section "Broken by hand": no heading or label line for it.',
      'check-pr-body: missing section "Not tried": no heading or label line for it.',
    ]);
    assert.lengthOf(empty.calls.stderr, 4);
    assert.match(empty.calls.stderr[3], ADVICE);
    assert.lengthOf(empty.calls.stdout, 0);

    const body = prBody({ verified: "N/A", broken: "<!-- -->", notTried: "TODO" });
    const mixed = fakeDeps({ env: { PR_BODY: body } });
    assert.strictEqual(await checkPrBody([], mixed.deps), 1);
    assert.deepStrictEqual(mixed.calls.stderr.slice(0, 3), [
      'check-pr-body: empty section "Verified": N/A does not count for Verified: list the commands and tests you ran.',
      'check-pr-body: empty section "Broken by hand": nothing but whitespace, list markers, punctuation or HTML comments under it.',
      'check-pr-body: empty section "Not tried": only a placeholder under it (TODO, TBD, ..., xxx or <...>).',
    ]);
    assert.match(mixed.calls.stderr[3], ADVICE);
  });

  it("exits 2 with the usage line on bad usage or no input, before reading a body", async () => {
    const cases = [
      [["--bogus"], 'check-pr-body: unknown option "--bogus"'],
      [["-h"], 'check-pr-body: unknown option "-h"'],
      [["body.md"], 'check-pr-body: unexpected argument "body.md"'],
      [["--file"], 'check-pr-body: --file needs a path ("-" reads stdin)'],
      [["--file="], 'check-pr-body: --file needs a path ("-" reads stdin)'],
      [["--file", "--bogus"], 'check-pr-body: --file needs a path ("-" reads stdin)'],
      [["--file", "a.md", "--file", "b.md"], "check-pr-body: --file was given more than once"],
      [["--file", "missing.md"], "check-pr-body: cannot read --file missing.md: ENOENT"],
    ];
    for (const [argv, message] of cases) {
      const { deps, calls } = fakeDeps({ env: { PR_BODY: prBody() } });
      assert.strictEqual(await checkPrBody(argv, deps), 2, argv.join(" "));
      assert.deepStrictEqual(calls.stderr, [message, USAGE], argv.join(" "));
      assert.strictEqual(calls.readStdin, 0);
    }

    const tty = fakeDeps({ stdinIsTTY: true });
    assert.strictEqual(await checkPrBody([], tty.deps), 2);
    assert.deepStrictEqual(tty.calls.stderr, [
      "check-pr-body: no PR body: pass --file <path>, set PR_BODY, or pipe the body on stdin",
      USAGE,
    ]);
    assert.strictEqual(tty.calls.readStdin, 0);
  });

  it("runs end to end with PR_BODY in the environment", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3lab-check-pr-body-test-"));
    createdRoots.push(root);
    const marker = NodePath.join(root, "pwned");
    const run = (body) =>
      NodeChildProcess.spawnSync(NodeProcess.execPath, [SCRIPT_PATH], {
        cwd: root,
        encoding: "utf8",
        env: { ...NodeProcess.env, PR_BODY: body },
      });

    const passed = run(prBody({ verified: `- $(touch "${marker}") \`touch "${marker}"\`` }));
    assert.strictEqual(passed.status, 0, passed.stderr);
    assert.strictEqual(
      passed.stdout,
      "check-pr-body: ok, PR_BODY has the Verified, Broken by hand and Not tried sections, each with content.\n",
    );
    assert.isFalse(NodeFS.existsSync(marker));

    const failed = run(prBody().replace("### Not tried\n", ""));
    assert.strictEqual(failed.status, 1);
    assert.strictEqual(failed.stdout, "");
    const lines = failed.stderr.trim().split("\n");
    assert.deepStrictEqual(
      lines[0],
      'check-pr-body: missing section "Not tried": no heading or label line for it.',
    );
    assert.match(lines[1] ?? "", ADVICE);
  });
});
