// @effect-diagnostics nodeBuiltinImport:off - loads .github/scripts/ci-changes.cjs directly to guard Fork CI scoping.
import * as NodeModule from "node:module";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { forkIdentity, isForkDesktopProtocol } from "./forkIdentity.ts";
import { isDoNotTrackSet, isRelayTracingEnabled } from "./otelEnvironment.ts";

const readRepoFile = (relativePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repoRoot = path.resolve(import.meta.dirname, "../../..");
    return yield* fs.readFileString(path.join(repoRoot, relativePath));
  });

const repoFileExists = (relativePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repoRoot = path.resolve(import.meta.dirname, "../../..");
    return yield* fs.exists(path.join(repoRoot, relativePath));
  });

const repoFileType = (relativePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repoRoot = path.resolve(import.meta.dirname, "../../..");
    return (yield* fs.stat(path.join(repoRoot, relativePath))).type;
  });

// Headroom absorbs small upstream AGENTS.md edits and a few new lesson lines. When the budget is hit,
// move or compact text instead of raising it; a raise states its reason in the commit body.
const EAGER_CONTEXT_BYTE_BUDGET = 53_000;

// `LESSONS.md #<id>` citations in fork-ci.yml comments: 8 checkouts (#3) and 5 #11a settings.
// Removing an annotation on purpose lowers this in the same commit.
const FORK_CI_LESSON_CITATIONS = 13;

const lessonEntries = (lessons: string) =>
  lessons.split(/^(?=### )/m).filter((block) => block.startsWith("### "));
const LESSON_HEADING = /^### #(\d+[a-z]?) \S/;

// Each `run:` scalar of a workflow (single-line or block): the rest of its line plus every following
// line that is blank or indented deeper than the `run:` key.
const runScalars = (workflow: string) => {
  const lines = workflow.split("\n");
  return lines.flatMap((line, index) => {
    const key = line.match(/^(\s*(?:-\s+)?)run:(?:\s|$)/);
    if (key === null) return [];
    const keyIndent = key[1]?.length ?? 0;
    const body = [line.slice(keyIndent + "run:".length)];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() !== "" && next.search(/\S/) <= keyIndent) break;
      body.push(next);
    }
    return [{ line: index + 1, text: body.join("\n") }];
  });
};
const UNTRUSTED_IN_EXPRESSION =
  /\$\{\{(?:(?!\}\})[\s\S])*?\b(?:github\.event\.pull_request\.(?:body|title|head\.ref)|github\.head_ref)\b(?:(?!\}\})[\s\S])*?\}\}/i;

it.layer(NodeServices.layer)("T3 Lab (Extend) fork invariants", (it) => {
  it.effect("keeps fork identity isolated from official T3 Code defaults", () =>
    Effect.sync(() => {
      assert.strictEqual(forkIdentity.displayName, "T3 Lab (Extend)");
      assert.notStrictEqual(forkIdentity.appId, "com.t3tools.t3code");
      assert.notStrictEqual(forkIdentity.homeDirectoryName, ".t3");
      assert.notStrictEqual(forkIdentity.userDataDirectoryName, "t3code-v2");
      assert.notStrictEqual(forkIdentity.developmentUserDataDirectoryName, "t3code-dev");
      assert.notStrictEqual(forkIdentity.protocolScheme, "t3code");
      assert.notStrictEqual(forkIdentity.developmentProtocolScheme, "t3code-dev");
      assert.notStrictEqual(forkIdentity.cliCommand, "t3");
      assert.notStrictEqual(forkIdentity.desktopBackendPort, 3773);
      assert.strictEqual(forkIdentity.upstreamUpdateRepository, "pingdotgg/t3code");
      assert.isTrue(isForkDesktopProtocol(`${forkIdentity.protocolScheme}:`));
      assert.isTrue(isForkDesktopProtocol(`${forkIdentity.developmentProtocolScheme}:`));
      assert.isFalse(isForkDesktopProtocol("t3code:"));
      assert.isFalse(isForkDesktopProtocol("t3code-dev:"));
    }),
  );

  it.effect("keeps desktop productName aligned with forkIdentity", () =>
    Effect.gen(function* () {
      const raw = yield* readRepoFile("apps/desktop/package.json");
      const parsed = JSON.parse(raw) as { productName?: string };
      assert.strictEqual(parsed.productName, forkIdentity.displayName);
    }),
  );

  it.effect("prevents desktop profile code from reading official T3 Code profiles", () =>
    Effect.gen(function* () {
      const userDataSource = yield* readRepoFile("apps/desktop/src/app/DesktopUserData.ts");
      assert.notInclude(userDataSource, "T3 Code (Alpha)");
      assert.notInclude(userDataSource, "T3 Code (Dev)");
      assert.notInclude(userDataSource, "t3code-v2");

      const legacySource = yield* readRepoFile("apps/desktop/src/app/DesktopLegacyLocalStorage.ts");
      assert.match(legacySource, /const V1_PROFILE_NAMES(?::[^=]+)?\s*=\s*\[\s*\];/);
    }),
  );

  it.effect("keeps boot/compileCache bundler entry inlining @t3tools/shared/forkIdentity", () =>
    Effect.gen(function* () {
      const viteConfig = yield* readRepoFile("apps/desktop/vite.config.ts");
      const bootPackMatch = viteConfig.match(
        /entry:\s*\[\s*"src\/boot\.ts"\s*,\s*"src\/compileCache\.ts"\s*,\s*"src\/serverCompileCache\.ts"\s*\][\s\S]*?deps:\s*\{([\s\S]*?)\}/,
      );
      assert.isNotNull(bootPackMatch, "boot/compileCache pack entry must exist");
      assert.include(
        bootPackMatch![1],
        "@t3tools/shared/forkIdentity",
        "boot/compileCache pack entry must alwaysBundle @t3tools/shared/forkIdentity",
      );
    }),
  );

  it.effect("keeps upstream pingdotgg/t3code rejected as a desktop update repository", () =>
    Effect.gen(function* () {
      const buildScript = yield* readRepoFile("scripts/build-desktop-artifact.ts");
      assert.include(buildScript, "forkIdentity.upstreamUpdateRepository");
    }),
  );

  it.effect("keeps the native omp provider registered on the server and clients", () =>
    Effect.gen(function* () {
      const drivers = yield* readRepoFile("apps/server/src/provider/builtInDrivers.ts");
      const driverList = drivers.match(/^export const BUILT_IN_DRIVERS[^=]*=\s*\[([\s\S]*?)^\];/m);
      assert.match(driverList?.[1] ?? "", /^\s*OmpDriver\s*,/m, "native server driver");

      const clients = yield* readRepoFile("packages/client-runtime/src/providerClients.ts");
      const clientList = clients.match(
        /^export const providerClients = makeProviderClientRegistry\(\[([\s\S]*?)^\]\);/m,
      );
      assert.match(clientList?.[1] ?? "", /^\s*ompClient\s*,/m, "shared client registration");

      const raw = yield* readRepoFile("apps/server/src/provider/model-manifest.json");
      const manifest = JSON.parse(raw) as { compatibility: Array<{ driver: string }> };
      assert.isTrue(manifest.compatibility.some(({ driver }) => driver === "omp"));
    }),
  );

  it.effect("preserves fork governance files and AGENTS/CLAUDE override wiring", () =>
    Effect.gen(function* () {
      const agents = yield* readRepoFile("AGENTS.md");
      assert.isTrue(
        agents.startsWith("<!-- FORK-OVERRIDE:START -->"),
        "AGENTS.md must start with FORK-OVERRIDE block so harnesses never truncate it",
      );
      assert.include(agents, "<!-- FORK-OVERRIDE:END -->");
      assert.include(agents, "FORK.md");
      assert.include(agents, "LESSONS.md");

      const claude = yield* readRepoFile("CLAUDE.md");
      assert.include(claude, "@FORK.md");
      assert.include(claude, "@LESSONS.md");
      assert.include(claude, "@AGENTS.md");

      for (const required of [
        "FORK.md",
        "FORK-LEDGER.md",
        "LESSONS.md",
        ".github/workflows/fork-ci.yml",
        ".github/workflows/fork-release.yml",
        "fork/scripts/release-preflight.mjs",
        "fork/scripts/sync-upstream.mjs",
        "fork/scripts/worktree-task.mjs",
        "fork/scripts/verify-mac-dmg.sh",
        "fork/scripts/install-local-mac.sh",
      ]) {
        assert.isTrue(yield* repoFileExists(required), `missing required fork file: ${required}`);
      }

      const installScript = yield* readRepoFile("fork/scripts/install-local-mac.sh");
      assert.include(installScript, "verify-mac-dmg.sh");
      assert.include(installScript, "smoke-desktop-app.ts");
      assert.include(installScript, "T3CODE_DESKTOP_UNTRUSTED_BUNDLE");

      const forkCi = yield* readRepoFile(".github/workflows/fork-ci.yml");
      assert.include(forkCi, "name: Fork checks");
      assert.include(forkCi, "mode=sharded");
      assert.include(forkCi, "test_server:");
      assert.include(forkCi, "!/.repos/");
      assert.notInclude(forkCi, "persist-credentials: false");

      const forkRelease = yield* readRepoFile(".github/workflows/fork-release.yml");
      assert.include(forkRelease, "runs-on: macos-26");
      assert.include(forkRelease, "!/.repos/");
      assert.notInclude(forkRelease, "persist-credentials: false");
      assert.notInclude(
        forkRelease,
        "--filter=@t3tools/shared...",
        "preflight runs root `vp test run`, which loads all workspace vite configs",
      );
      assert.include(
        forkRelease,
        "unset GITHUB_REPOSITORY",
        "GitHub Actions ignores step env overrides of built-in GITHUB_* variables",
      );
      assert.notInclude(
        forkRelease,
        'GITHUB_REPOSITORY: ""',
        "step-level GITHUB_REPOSITORY overrides are ignored by GitHub Actions runners",
      );
    }),
  );

  it.effect("keeps FORK.md macOS runner labels in sync with fork-release.yml build_mac_arm64", () =>
    Effect.gen(function* () {
      const forkRelease = yield* readRepoFile(".github/workflows/fork-release.yml");
      const releaseRunner = forkRelease.match(
        /^ {2}build_mac_arm64:[ \t]*\n(?:(?: {4}.*)?\n)*? {4}runs-on:[ \t]*["']?([\w.-]+)/m,
      )?.[1];
      assert.isDefined(
        releaseRunner,
        "cannot parse the job-level `runs-on` of `build_mac_arm64` in .github/workflows/fork-release.yml",
      );

      const forkDoc = yield* readRepoFile("FORK.md");
      const docRunnerLabels = new Set(forkDoc.match(/\bmacos-\d+\b/g) ?? []);
      assert.isAbove(
        docRunnerLabels.size,
        0,
        `FORK.md must name the Fork Release runner label (fork-release.yml build_mac_arm64 runs-on ${releaseRunner})`,
      );
      for (const label of docRunnerLabels) {
        assert.strictEqual(
          label,
          releaseRunner,
          `FORK.md names stale runner label ${label}; fork-release.yml build_mac_arm64 runs-on ${releaseRunner}`,
        );
      }
    }),
  );

  it.effect("keeps the sync baseline and divergence ledger in FORK-LEDGER.md, not FORK.md", () =>
    Effect.gen(function* () {
      const ledger = yield* readRepoFile("FORK-LEDGER.md");
      assert.include(ledger, "## 分叉改动台账");
      assert.include(ledger, "## 上游同步基线");

      const forkDoc = yield* readRepoFile("FORK.md");
      assert.notInclude(forkDoc, "## 分叉改动台账", "divergence ledger belongs in FORK-LEDGER.md");
      assert.notInclude(
        forkDoc,
        "| PR / 分支",
        "divergence ledger table belongs in FORK-LEDGER.md",
      );
      assert.notMatch(
        forkDoc,
        /^\| 日期\s*\| 上游基线/m,
        "sync baseline table belongs in FORK-LEDGER.md",
      );
      assert.include(forkDoc, "FORK-LEDGER.md", "FORK.md must point agents at FORK-LEDGER.md");
    }),
  );

  it.effect("keeps the CLAUDE.md eager agent context within EAGER_CONTEXT_BYTE_BUDGET", () =>
    Effect.gen(function* () {
      const claude = yield* readRepoFile("CLAUDE.md");
      const imports = claude
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => /^@\S+$/.test(line))
        .map((line) => line.slice(1));
      assert.isAbove(imports.length, 0, "parsed zero `@<path>` import lines from CLAUDE.md");
      assert.notInclude(
        imports,
        "FORK-LEDGER.md",
        "FORK-LEDGER.md must stay out of the eager agent context",
      );

      const encoder = new TextEncoder();
      const sizes = yield* Effect.forEach(["CLAUDE.md", ...imports], (file) =>
        readRepoFile(file).pipe(
          Effect.map((text) => ({ file, bytes: encoder.encode(text).byteLength })),
        ),
      );
      const total = sizes.reduce((sum, { bytes }) => sum + bytes, 0);
      const breakdown = sizes.map(({ file, bytes }) => `${file}: ${bytes}`).join(", ");
      assert.isAtMost(
        total,
        EAGER_CONTEXT_BYTE_BUDGET,
        `eager agent context is ${total} bytes, over EAGER_CONTEXT_BYTE_BUDGET ${EAGER_CONTEXT_BYTE_BUDGET} (${breakdown}); move or compact text instead of raising the budget`,
      );
    }),
  );

  it.effect("keeps every LESSONS.md entry parseable and its guard files present", () =>
    Effect.gen(function* () {
      const lessons = yield* readRepoFile("LESSONS.md");
      const entries = lessonEntries(lessons);
      assert.isAtLeast(
        entries.length,
        25,
        "parsed fewer than 25 `### #<id>` entries from LESSONS.md",
      );

      const ids = new Set<string>();
      const guardPaths = new Set<string>();
      for (const entry of entries) {
        const lines = entry.split("\n");
        const id = lines[0]?.match(LESSON_HEADING)?.[1];
        if (id === undefined) {
          assert.fail(`LESSONS.md heading must read "### #<number>[letter] <title>": ${lines[0]}`);
        }
        assert.isFalse(ids.has(id), `LESSONS.md #${id} is used by more than one entry`);
        ids.add(id);

        const field = (label: string) => lines.filter((line) => line.startsWith(`- ${label}：`));
        assert.lengthOf(field("规则"), 1, `LESSONS.md #${id} needs exactly one "- 规则：" line`);
        const seen = field("Seen");
        assert.lengthOf(seen, 1, `LESSONS.md #${id} needs exactly one "- Seen：" line`);
        assert.match(
          seen[0] ?? "",
          /^- Seen：[1-9]\d*(?!\d)/,
          `LESSONS.md #${id} Seen must start with a positive integer`,
        );
        const guard = field("守卫");
        assert.lengthOf(guard, 1, `LESSONS.md #${id} needs exactly one "- 守卫：" line`);

        const guardValue = (guard[0] ?? "").slice("- 守卫：".length);
        const tokens = Array.from(guardValue.matchAll(/`([^`]+)`/g), (match) => match[1] ?? "");
        if (tokens.length === 0) {
          assert.isTrue(
            guardValue.startsWith("无"),
            `LESSONS.md #${id} 守卫 must list backticked repo files or start with 无`,
          );
        }
        for (const token of tokens) {
          assert.isTrue(
            yield* repoFileExists(token),
            `LESSONS.md #${id} names missing guard path ${token}`,
          );
          assert.strictEqual(
            yield* repoFileType(token),
            "File",
            `LESSONS.md #${id} guard path ${token} must be a file, not a directory`,
          );
          guardPaths.add(token);
        }
      }
      assert.isAtLeast(guardPaths.size, 15, "LESSONS.md names fewer than 15 distinct guard paths");
    }),
  );

  it.effect("keeps OpenSpec tiered workflow, router skill, and CI/fmt isolation intact", () =>
    Effect.gen(function* () {
      for (const required of [
        "openspec/config.yaml",
        "openspec/epics/README.md",
        "openspec/schemas/t3lab-light/schema.yaml",
        "openspec/schemas/t3lab-light/templates/proposal.md",
        "openspec/schemas/t3lab-light/templates/tasks.md",
        ".agents/skills/t3lab-dev/SKILL.md",
        ".agents/skills/t3lab-dev/references/direct-flow.md",
        ".agents/skills/t3lab-dev/references/light-spec-flow.md",
        ".agents/skills/t3lab-dev/references/fork-gates.md",
        ".agents/skills/t3lab-dev/references/handoff.md",
        ".agents/skills/openspec/SKILL.md",
      ]) {
        assert.isTrue(
          yield* repoFileExists(required),
          `missing required OpenSpec fork file: ${required}`,
        );
      }

      const openspecConfig = yield* readRepoFile("openspec/config.yaml");
      assert.match(
        openspecConfig,
        /^skillsScope:\s*project\s*$/m,
        "openspec/config.yaml must keep OpenSpec skills in the repo via top-level skillsScope: project",
      );

      const handoffDoc = yield* readRepoFile(".agents/skills/t3lab-dev/references/handoff.md");
      assert.include(handoffDoc, "hc run --bg", "handoff runbook must use hc run --bg");
      assert.notInclude(handoffDoc, "hc spawn", "handoff runbook must not use removed hc spawn");
      assert.include(handoffDoc, "Pre-Review Gate");
      assert.include(handoffDoc, "Author ≠ Reviewer");
      assert.include(handoffDoc, "fresh read-only");
      assert.include(handoffDoc, "4-Quadrant Defense Matrix");
      assert.include(handoffDoc, "worktree-task.mjs");

      const viteConfig = yield* readRepoFile("vite.config.ts");
      assert.include(
        viteConfig,
        '".agents/skills/openspec-*/**"',
        "vite.config.ts must ignore OpenSpec-generated skills in fmt.ignorePatterns",
      );
      assert.include(
        viteConfig,
        '".agents/skills/openspec/**"',
        "vite.config.ts must ignore the OpenSpec-generated /openspec router skill in fmt.ignorePatterns",
      );

      const require = NodeModule.createRequire(import.meta.url);
      const ciChanges = require("../../../.github/scripts/ci-changes.cjs") as {
        readonly readWorkspace: () => ReadonlyArray<unknown>;
        readonly decide: (
          files: ReadonlyArray<string>,
          packages: ReadonlyArray<unknown>,
          full: boolean,
        ) => { readonly affected: ReadonlyArray<string> };
      };
      const decision = ciChanges.decide(
        [
          "openspec/config.yaml",
          "openspec/epics/usage-subscriptions.md",
          "openspec/changes/demo/proposal.md",
          ".agents/skills/t3lab-dev/SKILL.md",
          ".agents/skills/openspec/SKILL.md",
        ],
        ciChanges.readWorkspace(),
        false,
      );
      assert.deepStrictEqual(
        decision.affected,
        [],
        "openspec/** and .agents/skills/** changes must stay inert in ci-changes.cjs",
      );
    }),
  );

  it.effect("keeps fork/ci-twins.json rules live and run by Fork CI and the push gate", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repoRoot = path.resolve(import.meta.dirname, "../../..");
      const require = NodeModule.createRequire(import.meta.url);
      const ciChanges = require("../../../.github/scripts/ci-changes.cjs") as {
        readonly readWorkspace: () => ReadonlyArray<unknown>;
        readonly decide: (
          files: ReadonlyArray<string>,
          packages: ReadonlyArray<unknown>,
          full: boolean,
        ) => { readonly outputs: { readonly test_web: boolean; readonly test_server: boolean } };
      };
      const workspace = ciChanges.readWorkspace();
      const isStringList = (value: unknown): value is ReadonlyArray<string> =>
        Array.isArray(value) &&
        value.length > 0 &&
        value.every((entry: unknown) => typeof entry === "string");
      // The syntax run-twins.mjs accepts: a repo-relative path, exact or with one trailing `*`.
      const isSourcePattern = (pattern: string) => {
        const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
        const segments = (prefix.endsWith("/") ? prefix.slice(0, -1) : prefix).split("/");
        return (
          !/[*?[\]{}\\]/.test(prefix) &&
          segments.every((segment) => segment !== "" && segment !== "." && segment !== "..")
        );
      };
      const firstMatch = (pattern: string) =>
        Effect.gen(function* () {
          if (!pattern.endsWith("*")) {
            const isFile =
              (yield* repoFileExists(pattern)) && (yield* repoFileType(pattern)) === "File";
            return isFile ? pattern : undefined;
          }
          const prefix = pattern.slice(0, -1);
          const dir = prefix.slice(0, Math.max(prefix.lastIndexOf("/"), 0));
          const rest = prefix.slice(prefix.lastIndexOf("/") + 1);
          const entries = yield* fs
            .readDirectory(path.join(repoRoot, dir))
            .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
          const entry = [...entries].sort().find((name) => name.startsWith(rest));
          return entry === undefined ? undefined : dir ? `${dir}/${entry}` : entry;
        });

      const parsed: unknown = JSON.parse(yield* readRepoFile("fork/ci-twins.json"));
      const rules: unknown =
        typeof parsed === "object" && parsed !== null && "rules" in parsed
          ? parsed.rules
          : undefined;
      if (!Array.isArray(rules)) {
        assert.fail("fork/ci-twins.json must hold a `rules` array");
      }
      const ruleList: ReadonlyArray<unknown> = rules;
      assert.isAtLeast(ruleList.length, 4, "fork/ci-twins.json has fewer than 4 twin rules");

      const ids = new Set<string>();
      for (const [index, rule] of ruleList.entries()) {
        const field = (key: string): unknown =>
          typeof rule === "object" && rule !== null
            ? (rule as Record<string, unknown>)[key]
            : undefined;
        const id = field("id");
        if (typeof id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
          assert.fail(`fork/ci-twins.json rule #${index + 1} needs a kebab-case id`);
        }
        assert.isFalse(ids.has(id), `fork/ci-twins.json rule id ${id} is used more than once`);
        ids.add(id);
        const description = field("description");
        assert.isTrue(
          typeof description === "string" && description.trim().length > 0,
          `fork/ci-twins.json rule ${id} needs a description`,
        );
        const sources = field("sources");
        const tests = field("tests");
        if (!isStringList(sources) || !isStringList(tests)) {
          assert.fail(`fork/ci-twins.json rule ${id} needs at least one source and one test`);
        }

        for (const test of tests) {
          assert.isTrue(
            yield* repoFileExists(test),
            `fork/ci-twins.json rule ${id} names missing test ${test}`,
          );
          assert.strictEqual(
            yield* repoFileType(test),
            "File",
            `fork/ci-twins.json rule ${id} test ${test} must be a file`,
          );
        }

        const browserTwin = tests.find((test) => /\.browser\.test\.[cm]?[jt]sx?$/.test(test));
        for (const source of sources) {
          assert.isTrue(
            isSourcePattern(source),
            `fork/ci-twins.json rule ${id} source ${source} must be an exact path or end in one *`,
          );
          const match = yield* firstMatch(source);
          if (match === undefined) {
            assert.fail(`fork/ci-twins.json rule ${id} source ${source} matches no file`);
          }
          // The fast job installs Chromium only when ci-changes.cjs reports web or server tests.
          if (browserTwin !== undefined) {
            const { outputs } = ciChanges.decide([match], workspace, false);
            assert.isTrue(
              outputs.test_web || outputs.test_server,
              `fork/ci-twins.json rule ${id}: a change to ${match} selects ${browserTwin}, but ci-changes.cjs would not install Chromium`,
            );
          }
        }
      }

      const forkCi = yield* readRepoFile(".github/workflows/fork-ci.yml");
      const fastJob = forkCi.match(/^ {2}fast:\n(?:(?: {4}.*)?\n)*/m)?.[0] ?? "";
      assert.match(
        fastJob,
        /if: github\.event_name == 'pull_request'\n\s+run: node fork\/scripts\/run-twins\.mjs origin\/lmx-lab\n/,
        "Fork CI fast job must run the twin tests against origin/lmx-lab for pull requests",
      );
      assert.match(
        fastJob,
        /if: github\.event_name == 'push'\n\s+env:\n\s+BEFORE_SHA: \$\{\{ github\.event\.before \}\}\n\s+run: node fork\/scripts\/run-twins\.mjs "\$BEFORE_SHA"\n/,
        "Fork CI fast job must run the twin tests against $BEFORE_SHA for pushes to lmx-lab",
      );

      const gates = yield* readRepoFile(".agents/skills/t3lab-dev/references/fork-gates.md");
      assert.include(
        gates,
        "fork/scripts/run-twins.mjs",
        "fork-gates.md push gate must run run-twins.mjs",
      );
    }),
  );

  it.effect("keeps the read-only inherited-workflow audit in the Fork CI plan job", () =>
    Effect.gen(function* () {
      const forkCi = yield* readRepoFile(".github/workflows/fork-ci.yml");
      const planJob = forkCi.match(/^ {2}plan:\n(?:(?: {4}.*)?\n)*/m)?.[0] ?? "";
      const permissions = planJob.match(/^ {4}permissions:\n((?: {6}.*\n)+)/m)?.[1] ?? "";
      assert.match(permissions, /^ {6}contents: read$/m, "plan job must keep contents: read");
      assert.match(
        permissions,
        /^ {6}actions: read$/m,
        "plan job needs actions: read for the audit",
      );
      assert.match(
        planJob,
        /^ {10}sparse-checkout: \|\n(?: {12}.*\n)*? {12}\/fork\/scripts\/audit-workflows\.mjs\n/m,
        "plan job sparse checkout must include fork/scripts/audit-workflows.mjs",
      );

      const steps = planJob.match(/^ {6}- name: .*\n(?:(?: {8}.*)?\n)*/gm) ?? [];
      const auditIndex = steps.findIndex((step) =>
        /^ +node fork\/scripts\/audit-workflows\.mjs$/m.test(step),
      );
      const modeIndex = steps.findIndex((step) => step.includes("- name: Decide fast vs sharded"));
      const audit = steps[auditIndex] ?? "";
      assert.isAtLeast(auditIndex, 0, "plan job must run node fork/scripts/audit-workflows.mjs");
      assert.isBelow(auditIndex, modeIndex, "the audit must run before the mode decision");
      assert.match(
        audit,
        /^ {8}env:\n(?: {10}.*\n)*? {10}GITHUB_TOKEN: \$\{\{ github\.token \}\}\n/m,
        "the audit step must pass GITHUB_TOKEN so Check 2 runs in CI",
      );
      for (const loophole of [/^ {8}if:/m, /continue-on-error/, /--allow-missing-main/]) {
        assert.notMatch(audit, loophole, "the audit step must run and fail on every event");
      }

      // Textual sentinel. It catches a literal non-GET method, a `method` set to anything but "GET",
      // a child process other than git, and a quoted "push" argument. It cannot catch a method or
      // command assembled at runtime, nor git subcommands that write (the script's tests pin those).
      assert.isTrue(yield* repoFileExists("fork/scripts/audit-workflows.mjs"));
      const script = yield* readRepoFile("fork/scripts/audit-workflows.mjs");
      assert.notMatch(script, /\b(?:POST|PUT|PATCH|DELETE)\b/, "the audit only sends GET");
      const methods = Array.from(script.matchAll(/\bmethod\s*[:=]\s*([^,;}\n]*)/g), (m) => m[1]);
      assert.isAbove(methods.length, 0, "the audit must set its fetch method explicitly");
      for (const method of methods) {
        assert.strictEqual(method?.trim(), '"GET"', "the audit must fetch with GET only");
      }
      assert.deepStrictEqual(
        script.match(/^.*child_process.*$/gm),
        ['import * as NodeChildProcess from "node:child_process";'],
        "the audit must reach child_process only through NodeChildProcess",
      );
      const children = Array.from(script.matchAll(/\bNodeChildProcess\.\w+\(\s*[^,)]*/g));
      assert.strictEqual(
        script.split("NodeChildProcess").length - 2,
        children.length,
        "every NodeChildProcess use after the import must be a plain call",
      );
      assert.isAbove(children.length, 0);
      for (const [call] of children) {
        assert.match(call, /^NodeChildProcess\.spawnSync\(\s*"git"$/, "the audit runs only git");
      }
      assert.notMatch(script, /["'`]push\b/, "the audit must never run git push");
    }),
  );

  it.effect("runs every fork script test in both Fork CI modes, without a full run", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repoRoot = path.resolve(import.meta.dirname, "../../..");
      const require = NodeModule.createRequire(import.meta.url);
      const ciChanges = require("../../../.github/scripts/ci-changes.cjs") as {
        readonly readWorkspace: () => ReadonlyArray<unknown>;
        readonly decide: (
          files: ReadonlyArray<string>,
          packages: ReadonlyArray<unknown>,
          full: boolean,
        ) => {
          readonly affected: ReadonlyArray<string>;
          readonly outputs: {
            readonly test: boolean;
            readonly test_packages: string;
            readonly test_web: boolean;
            readonly test_server: boolean;
          };
        };
      };
      const workspace = ciChanges.readWorkspace();
      // The plan job's `everything`, which sends Fork CI to sharded mode.
      const runsEverything = (file: string) => {
        const { outputs } = ciChanges.decide([file], workspace, false);
        return outputs.test && outputs.test_packages === "";
      };
      for (const file of ["fork/scripts/worktree-task.mjs", "fork/ci-twins.json"]) {
        const { affected, outputs } = ciChanges.decide([file], workspace, false);
        assert.deepStrictEqual(affected, [], `ci-changes.cjs: ${file} must affect no package`);
        assert.isFalse(outputs.test, `ci-changes.cjs: ${file} must request no package tests`);
        assert.isFalse(outputs.test_web || outputs.test_server, `${file} must not need Chromium`);
        assert.isFalse(runsEverything(file), `ci-changes.cjs: ${file} must not run everything`);
      }
      assert.isTrue(
        runsEverything("fork/unclassified/example.ts"),
        "the ci-changes.cjs fork tooling hook must stay narrow: other fork/ paths run everything",
      );

      const command = "vp test run fork/scripts/*.test.mjs";
      const forkCi = yield* readRepoFile(".github/workflows/fork-ci.yml");
      for (const job of ["fast", "static"]) {
        const block = forkCi.match(new RegExp(`^ {2}${job}:\\n(?:(?: {4}.*)?\\n)*`, "m"))?.[0];
        const steps = block?.match(/^ {6}- name: .*\n(?:(?: {8}.*)?\n)*/gm) ?? [];
        const index = steps.findIndex((step) =>
          step.split("\n").includes(`        run: ${command}`),
        );
        const setupIndex = steps.findIndex((step) =>
          step.includes("        uses: ./.github/actions/setup-ci-deps\n"),
        );
        assert.isAtLeast(index, 0, `Fork CI ${job} job must run \`${command}\``);
        assert.isAtLeast(setupIndex, 0, `Fork CI ${job} job must install dependencies`);
        assert.isAbove(index, setupIndex, `Fork CI ${job} job must install dependencies first`);
        for (const loophole of [/^ {8}if:/m, /continue-on-error/, /working-directory/]) {
          assert.notMatch(
            steps[index] ?? "",
            loophole,
            `Fork CI ${job} job: \`${command}\` must always run`,
          );
        }
      }

      // `command`'s glob runs fork/scripts/*.test.mjs; a test file anywhere else in fork/ never runs.
      const testFiles = (yield* fs.readDirectory(path.join(repoRoot, "fork"), { recursive: true }))
        .map((entry) => `fork/${entry.replaceAll("\\", "/")}`)
        .filter((file) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file))
        .sort();
      assert.isAtLeast(testFiles.length, 3, "found fewer than 3 fork/scripts test files");
      for (const file of testFiles) {
        assert.match(file, /^fork\/scripts\/[^./][^/]*\.test\.mjs$/, `${command} skips ${file}`);
        const source = yield* readRepoFile(file);
        assert.match(
          source,
          /^import [^;]+ from "vite-plus\/test";$/m,
          `${file} must import vite-plus/test: \`${command}\` runs it with Vitest`,
        );
        assert.notMatch(source, /["']node:test["']/, `${file} must not use node:test`);
      }
    }),
  );

  it.effect("checks PR body sections in the Fork CI plan job, body passed only by env", () =>
    Effect.gen(function* () {
      assert.isTrue(yield* repoFileExists("fork/scripts/check-pr-body.mjs"));
      const forkCi = yield* readRepoFile(".github/workflows/fork-ci.yml");
      const planJob = forkCi.match(/^ {2}plan:\n(?:(?: {4}.*)?\n)*/m)?.[0] ?? "";
      assert.match(
        planJob,
        /^ {10}sparse-checkout: \|\n(?: {12}.*\n)*? {12}\/fork\/scripts\/check-pr-body\.mjs\n/m,
        "plan job sparse checkout must include fork/scripts/check-pr-body.mjs",
      );

      const steps = planJob.match(/^ {6}- name: .*\n(?:(?: {8}.*)?\n)*/gm) ?? [];
      const bodyIndex = steps.findIndex((step) =>
        step.split("\n").includes("        run: node fork/scripts/check-pr-body.mjs"),
      );
      const modeIndex = steps.findIndex((step) => step.includes("- name: Decide fast vs sharded"));
      const body = steps[bodyIndex] ?? "";
      assert.isAtLeast(
        bodyIndex,
        0,
        "plan job must run exactly `node fork/scripts/check-pr-body.mjs`",
      );
      assert.isBelow(bodyIndex, modeIndex, "the PR body check must run before the mode decision");
      assert.match(
        body,
        /^ {8}if: github\.event_name == 'pull_request'\n/m,
        "the PR body check must run on every pull request event, and only there",
      );
      assert.match(
        body,
        /^ {8}env:\n(?: {10}.*\n)*? {10}PR_BODY: \$\{\{ github\.event\.pull_request\.body \}\}\n/m,
        "the PR body check must receive the body as PR_BODY through env",
      );
      assert.notMatch(body, /continue-on-error/, "a failing PR body check must fail the plan job");

      // Text check for `${{ }}` holding PR-controlled text inside a run: script, where the runner
      // substitutes it before the shell parses it. It cannot catch other spellings (index syntax such as
      // github.event['pull_request'].body, toJSON(github.event)), other untrusted fields, values relayed
      // through step outputs or GITHUB_ENV, or run: keys in flow mappings or other files.
      for (const snippet of [
        '      - run: echo "${{ github.event.pull_request.body }}" | node x.mjs\n',
        "      - name: x\n        run: |\n          set -e\n\n          echo ${{ format('{0}', GitHub.Head_Ref) }}\n",
      ]) {
        assert.isTrue(
          runScalars(snippet).some(({ text }) => UNTRUSTED_IN_EXPRESSION.test(text)),
          `the run: scanner must flag ${JSON.stringify(snippet)}`,
        );
      }
      assert.isFalse(
        runScalars("        env:\n          PR_BODY: ${{ github.event.pull_request.body }}\n").some(
          ({ text }) => UNTRUSTED_IN_EXPRESSION.test(text),
        ),
      );
      for (const workflow of [
        ".github/workflows/fork-ci.yml",
        ".github/workflows/fork-release.yml",
      ]) {
        const scripts = runScalars(yield* readRepoFile(workflow));
        assert.isAtLeast(scripts.length, 5, `parsed fewer than 5 run: scripts from ${workflow}`);
        for (const { line, text } of scripts) {
          assert.notMatch(
            text,
            UNTRUSTED_IN_EXPRESSION,
            `${workflow}:${line}: a run: script interpolates PR-controlled text; pass it through env instead`,
          );
        }
      }
    }),
  );

  it.effect("keeps Fork CI incident annotations pointing at existing LESSONS.md entries", () =>
    Effect.gen(function* () {
      const lessons = yield* readRepoFile("LESSONS.md");
      const ids = new Set(lessonEntries(lessons).map((entry) => entry.match(LESSON_HEADING)?.[1]));
      const forkCi = yield* readRepoFile(".github/workflows/fork-ci.yml");
      const citationsIn = (text: string) =>
        Array.from(text.matchAll(/LESSONS\.md\s*#([\w-]*)/g), (match) => match[1] ?? "");
      const commentCitations = forkCi
        .split("\n")
        .filter((line) => /^\s*#/.test(line))
        .flatMap(citationsIn);
      assert.isAtLeast(
        commentCitations.length,
        FORK_CI_LESSON_CITATIONS,
        `fork-ci.yml comments cite LESSONS.md ${commentCitations.length} times, below FORK_CI_LESSON_CITATIONS ${FORK_CI_LESSON_CITATIONS}`,
      );
      for (const id of citationsIn(forkCi)) {
        assert.isTrue(
          ids.has(id),
          `fork-ci.yml cites LESSONS.md #${id}, which is no LESSONS.md entry`,
        );
      }
    }),
  );

  it.effect(
    "keeps upstream telemetry, PostHog ingest, Axiom tracing, and agent feedback disabled by default",
    () =>
      Effect.gen(function* () {
        assert.isFalse(isRelayTracingEnabled({}));
        assert.isTrue(isRelayTracingEnabled({ T3CODE_TELEMETRY_ENABLED: "true" }));
        assert.isFalse(
          isRelayTracingEnabled({ T3CODE_TELEMETRY_ENABLED: "true", DO_NOT_TRACK: "1" }),
        );
        assert.isTrue(isDoNotTrackSet({ DO_NOT_TRACK: "1" }));
        assert.isFalse(isDoNotTrackSet({ DO_NOT_TRACK: "0" }));

        const analyticsSource = yield* readRepoFile(
          "apps/server/src/telemetry/AnalyticsService.ts",
        );
        assert.notInclude(
          analyticsSource,
          "phc_XOWci4oZP4VvLiEyrFqkFjP4CZn55mjYYBMREK5Wd6m",
          "official T3 PostHog key must not be bundled in T3 Lab",
        );
        assert.notInclude(
          analyticsSource,
          "https://ingest.t3.codes",
          "official T3 ingest host must not be bundled as a default in T3 Lab",
        );
        assert.include(
          analyticsSource,
          'Config.Boolean("T3CODE_TELEMETRY_ENABLED").pipe(Config.withDefault(false))',
          "T3CODE_TELEMETRY_ENABLED must default to false",
        );
        assert.include(
          analyticsSource,
          "isDoNotTrackSet",
          "AnalyticsService must honor DO_NOT_TRACK",
        );

        const serverEnvSource = yield* readRepoFile(
          "apps/server/src/environment/ServerEnvironment.ts",
        );
        assert.match(serverEnvSource, /\bagentFeedback:\s*false\b/);
        assert.notMatch(serverEnvSource, /\bagentFeedback:\s*true\b/);

        const onboardingSource = yield* readRepoFile(
          "apps/web/src/components/cloud/ConnectOnboardingDialog.tsx",
        );
        assert.notMatch(onboardingSource, /publishAgentActivity.*useState\(true\)/);
        assert.notInclude(onboardingSource, "setPublishAgentActivity(true)");

        const mobileAppConfig = yield* readRepoFile("apps/mobile/app.config.ts");
        assert.notInclude(
          mobileAppConfig,
          "https://api.axiom.co/v1/traces",
          "mobile config must not fall back to the upstream Axiom endpoint",
        );

        const mobileDiagnostics = yield* readRepoFile(
          "apps/mobile/src/features/observability/diagnosticsSetting.ts",
        );
        assert.include(mobileDiagnostics, "preferences.connectionTracesEnabled === true");
        assert.notInclude(mobileDiagnostics, "preferences.connectionTracesEnabled !== false");

        const mobileObserve = yield* readRepoFile(
          "apps/mobile/src/features/observability/observe.ts",
        );
        assert.include(mobileObserve, "preferences.crashReportsEnabled === true");
        assert.notInclude(mobileObserve, "preferences.crashReportsEnabled !== false");
      }),
  );
});
