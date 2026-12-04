import { describe, expect, it } from "vite-plus/test";

import { formatWorkspaceRelativePath } from "./filePathDisplay";

describe("formatWorkspaceRelativePath", () => {
  it("labels only relative paths, not Windows paths outside the workspace", () => {
    const workspaceRoot = "C:\\Users\\mike\\dev-stuff\\t3code";
    expect(
      formatWorkspaceRelativePath("C:\\Users\\mike\\.claude\\settings.json:3", workspaceRoot),
    ).toBe("C:/Users/mike/.claude/settings.json:3");
    expect(formatWorkspaceRelativePath("D:/data/report.csv", workspaceRoot)).toBe(
      "D:/data/report.csv",
    );
    expect(formatWorkspaceRelativePath("src/app.ts", workspaceRoot)).toBe("t3code/src/app.ts");
  });

  it("keeps home paths as written instead of labelling them as workspace paths", () => {
    expect(formatWorkspaceRelativePath("~/.claude/CLAUDE.md", "/workspace/t3code")).toBe(
      "~/.claude/CLAUDE.md",
    );
    expect(formatWorkspaceRelativePath("~\\.claude\\CLAUDE.md:3", "C:\\dev\\t3code")).toBe(
      "~/.claude/CLAUDE.md:3",
    );
  });

  it("keeps backslashes in POSIX file names literal", () => {
    expect(formatWorkspaceRelativePath(String.raw`/repo/back\slash.txt:4`, "/repo")).toBe(
      String.raw`repo/back\slash.txt:4`,
    );
    expect(formatWorkspaceRelativePath(String.raw`/C:/repo/src\a.ts:2`, String.raw`C:\repo`)).toBe(
      "repo/src/a.ts:2",
    );
    expect(
      formatWorkspaceRelativePath(String.raw`//server/share/repo/src\a.ts`, "//server/share/repo"),
    ).toBe("repo/src/a.ts");
  });

  it("never prefixes an OMP virtual URI with the workspace folder", () => {
    const workspaceRoot = "/Users/liamx/github/fork/t3code";
    for (const uri of [
      "skill://agents/openviking-memory",
      "https://github.com/hindsightai/hindsight",
      "local://PLAN.md",
      "xd://host/path",
      "proc://123",
    ]) {
      expect(formatWorkspaceRelativePath(uri, workspaceRoot)).toBe(uri);
      expect(formatWorkspaceRelativePath(uri, workspaceRoot)).not.toContain("liamx/");
    }
  });

  it("keeps a URI intact when it carries a port, query or fragment", () => {
    const workspaceRoot = "/Users/liamx/github/fork/t3code";
    expect(formatWorkspaceRelativePath("https://example.com:8443/a?b=1#c", workspaceRoot)).toBe(
      "https://example.com:8443/a?b=1#c",
    );
    expect(formatWorkspaceRelativePath("  skill://agents/x  ", workspaceRoot)).toBe(
      "skill://agents/x",
    );
  });

  it("still labels plain relative, absolute and positioned paths", () => {
    expect(formatWorkspaceRelativePath("src/app.ts", "/repo")).toBe("repo/src/app.ts");
    expect(formatWorkspaceRelativePath("/repo/src/a.ts:12:4", "/repo")).toBe("repo/src/a.ts:12:4");
    expect(formatWorkspaceRelativePath("/other/place/a.ts", "/repo")).toBe("/other/place/a.ts");
    expect(formatWorkspaceRelativePath("C:\\repo\\a.ts:3", "C:\\repo")).toBe("repo/a.ts:3");
  });
});
