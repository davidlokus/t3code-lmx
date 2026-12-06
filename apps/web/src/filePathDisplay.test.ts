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
