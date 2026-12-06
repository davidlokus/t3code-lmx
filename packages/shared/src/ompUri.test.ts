import { describe, expect, it } from "vite-plus/test";

import {
  classifyOmpSpecialTool,
  extractToolIntent,
  hasUriScheme,
  isOpenVikingToolName,
  parseOpenVikingShellCommand,
  parseOmpUri,
} from "./ompUri.ts";

describe("hasUriScheme", () => {
  it("accepts real schemes and rejects drive letters, positions and plain paths", () => {
    for (const value of [
      "skill://agents/openviking-memory",
      "https://github.com/hindsightai/hindsight",
      "HTTP://example.com",
      "xd://host/dir",
      "proc://1234",
    ]) {
      expect(hasUriScheme(value)).toBe(true);
    }
    for (const value of [
      "C:\\foo\\bar.ts",
      "C:/foo/bar.ts",
      "foo.ts:12:4",
      "src/a.ts:12",
      "/repo/src/a.ts",
      "relative/path.md",
      "./a.ts",
      "://",
      "1https://x",
    ]) {
      expect(hasUriScheme(value)).toBe(false);
    }
    expect(hasUriScheme("  skill://a/b  ")).toBe(true);
  });
});

describe("parseOmpUri", () => {
  it("classifies every OMP scheme with a short label", () => {
    expect(parseOmpUri("skill://agents/openviking-memory")).toEqual({
      kind: "skill",
      scheme: "skill",
      displayLabel: "openviking-memory",
    });
    expect(parseOmpUri("https://github.com/hindsightai/hindsight")).toEqual({
      kind: "web",
      scheme: "https",
      displayLabel: "github.com/hindsightai/hindsight",
    });
    expect(parseOmpUri("http://example.com/a/b/")).toEqual({
      kind: "web",
      scheme: "http",
      displayLabel: "example.com/a/b",
    });
    expect(parseOmpUri("https://user@Example.com/x?y=1#z")).toEqual({
      kind: "web",
      scheme: "https",
      displayLabel: "example.com/x",
    });
    expect(parseOmpUri("local://PLAN.md")?.kind).toBe("plan");
    expect(parseOmpUri("local://docs/REFACTOR_PLAN.md")?.kind).toBe("plan");
    expect(parseOmpUri("local://docs/release-plan.md")?.kind).toBe("plan");
    expect(parseOmpUri("local://notes.md")).toEqual({
      kind: "local",
      scheme: "local",
      displayLabel: "notes.md",
    });
    expect(parseOmpUri("artifact://run-42/out.txt")?.kind).toBe("artifact");
    expect(parseOmpUri("out://run-42/out.txt")?.kind).toBe("artifact");
    expect(parseOmpUri("xd://host/dir")?.kind).toBe("remote");
    expect(parseOmpUri("ssh://host/var/log")?.kind).toBe("remote");
    expect(parseOmpUri("memory://notes/a")?.kind).toBe("memory");
    expect(parseOmpUri("viking://store/b")?.kind).toBe("memory");
    expect(parseOmpUri("proc://1234")?.kind).toBe("process");
    expect(parseOmpUri("git://repo/file.ts")?.kind).toBe("vcs");
    expect(parseOmpUri("history://thread/1")?.kind).toBe("vcs");
    expect(parseOmpUri("agent://worker-7")?.kind).toBe("agent");
    expect(parseOmpUri("help://tools")?.kind).toBe("docs");
    expect(parseOmpUri("cfg://settings")?.kind).toBe("docs");
    expect(parseOmpUri("omp://root")?.kind).toBe("docs");
  });

  it("returns null instead of throwing on malformed or non-OMP input", () => {
    for (const value of [
      "https://",
      "skill://",
      "local://?q=1",
      "C:\\repo\\a.ts",
      "C:/repo/a.ts",
      "src/a.ts:12:4",
      "/repo/src/a.ts",
      "weird://thing",
      "",
    ]) {
      expect(parseOmpUri(value)).toBeNull();
    }
  });
});

describe("classifyOmpSpecialTool", () => {
  it("recognizes OMP special tools and directory reads", () => {
    expect(classifyOmpSpecialTool("eval")).toBe("code-eval");
    expect(classifyOmpSpecialTool("EVAL")).toBe("code-eval");
    expect(classifyOmpSpecialTool("wait")).toBe("bg-wait");
    for (const name of [
      "learn",
      "manage_skill",
      "retain",
      "recall",
      "reflect",
      "memory_edit",
      "context_notes",
    ]) {
      expect(classifyOmpSpecialTool(name)).toBe("memory");
    }
    expect(classifyOmpSpecialTool("lsp_diagnostics")).toBe("diagnostics");
    expect(
      classifyOmpSpecialTool(
        "read",
        { path: "/x" },
        { structuredContent: { ompRead: { isDirectory: true } } },
      ),
    ).toBe("dir-read");
    expect(
      classifyOmpSpecialTool("read", { path: "/x/a.ts" }, { structuredContent: { ompRead: {} } }),
    ).toBeNull();
    expect(classifyOmpSpecialTool("read", { path: "skill://a/b" })).toBeNull();
    expect(classifyOmpSpecialTool("Skill", { skill: "x" })).toBeNull();
    expect(classifyOmpSpecialTool(undefined)).toBeNull();
  });
});

describe("OpenViking tools", () => {
  it("classifies bridge, MCP and server.tool names as memory", () => {
    for (const name of [
      "openviking_read",
      "OpenViking_Find",
      "openviking_rule_search",
      "mcp__openviking__search",
      "mcp__openviking-memory__find",
      "openviking:remember",
      "openviking-memory.find",
      "openviking/read",
    ]) {
      expect(isOpenVikingToolName(name)).toBe(true);
      expect(classifyOmpSpecialTool(name)).toBe("memory");
    }
    for (const name of [
      "openviking",
      "openviking_",
      "mcp__openviking",
      "viking_read",
      "bash",
      "",
    ]) {
      expect(isOpenVikingToolName(name)).toBe(false);
    }
    expect(isOpenVikingToolName(undefined)).toBe(false);
    expect(classifyOmpSpecialTool("mcp__context7__query_docs")).toBeNull();
  });

  it("parses a command made only of OpenViking bridge calls", () => {
    expect(
      parseOpenVikingShellCommand(
        "openviking_read --uris 'viking://user/a/memories/x y.md' \"viking://user/a/b; c.md\"",
      ),
    ).toEqual([
      {
        tool: "openviking_read",
        words: ["--uris", "viking://user/a/memories/x y.md", "viking://user/a/b; c.md"],
      },
    ]);
    expect(
      parseOpenVikingShellCommand(
        'openviking_find "q && more" --limit 3; openviking_read --uris a && openviking_rule_search x\nOpenViking_Remember -j \'{"messages":[]}\'',
      )?.map((call) => [call.tool, call.words]),
    ).toEqual([
      ["openviking_find", ["q && more", "--limit", "3"]],
      ["openviking_read", ["--uris", "a"]],
      ["openviking_rule_search", ["x"]],
      ["openviking_remember", ["-j", '{"messages":[]}']],
    ]);
    expect(
      parseOpenVikingShellCommand("openviking_find --help; openviking_read --help")?.map(
        (call) => call.tool,
      ),
    ).toEqual(["openviking_find", "openviking_read"]);
    expect(parseOpenVikingShellCommand('openviking_find a\\ b "x\\"y" \'\'')?.[0]?.words).toEqual([
      "a b",
      'x"y',
      "",
    ]);
  });

  it("rejects commands mixing plain shell, pipes, redirects or substitutions", () => {
    for (const command of [
      "openviking_find q && git status",
      "command -v vp; openviking_session_history --help",
      "cd /repo\nopenviking_read --help",
      "openviking_read --uris a | head",
      "openviking_read --uris a > out.txt",
      "openviking_read --uris a &",
      'openviking_find "$(whoami)"',
      "openviking_find `date`",
      "(openviking_find q)",
      "FOO=1 openviking_find q",
      "openviking_find 'unterminated",
      "",
      "   ",
    ]) {
      expect(parseOpenVikingShellCommand(command)).toBeNull();
    }
    expect(parseOpenVikingShellCommand(undefined)).toBeNull();
  });
});

describe("extractToolIntent", () => {
  it("reads args.i or args.title, collapses whitespace and clips", () => {
    expect(extractToolIntent({ args: { i: "  wait for\n  the build " } })).toBe(
      "wait for the build",
    );
    // args.i wins; args.title is the eval-only fallback.
    expect(extractToolIntent({ args: { title: "Extract rows", i: "use i" } })).toBe("use i");
    expect(extractToolIntent({ args: { title: "Extract rows" } })).toBe("Extract rows");
    expect(extractToolIntent({ i: "top level" })).toBe("top level");
    expect(extractToolIntent({ args: { i: "   " } })).toBeUndefined();
    expect(extractToolIntent({ args: { i: 42 } })).toBeUndefined();
    expect(extractToolIntent(undefined)).toBeUndefined();
    expect(extractToolIntent("nope")).toBeUndefined();
    const long = extractToolIntent({ args: { i: "x".repeat(200) } });
    expect(long?.length).toBe(120);
  });
});
