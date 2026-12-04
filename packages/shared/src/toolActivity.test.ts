import { describe, expect, it } from "vite-plus/test";

import {
  classifyToolActivity,
  dynamicToolSurface,
  dynamicToolTitle,
  mergeToolActivityData,
} from "./toolActivity.ts";

describe("toolActivity", () => {
  it("classifies from kind and toolName without sniffing titles", () => {
    expect(classifyToolActivity({ data: { kind: "read" } })).toBe("read");
    expect(classifyToolActivity({ data: { toolName: "Grep" } })).toBe("search");
    expect(classifyToolActivity({ data: { toolName: "Read" } })).toBe("read");
    for (const toolName of ["github.read_file", "mongodb.find", "mcp__github__read_file"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Find", data: {} })).toBe("other");
  });

  it("classifies Claude search tools ahead of their broad file-read request kind", () => {
    for (const toolName of ["Glob", "Grep", "LS"]) {
      expect(classifyToolActivity({ requestKind: "file-read", data: { toolName } })).toBe("search");
    }
    expect(classifyToolActivity({ requestKind: "file-read", data: { toolName: "Read" } })).toBe(
      "read",
    );
  });

  it("keeps the previous rawInput when a later update is empty and replaces it otherwise", () => {
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: {}, kind: "read" }),
    ).toEqual({
      rawInput: { path: "src/a.ts" },
      kind: "read",
    });
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });

  it("recognizes computer-use REPL calls before result metadata exists", () => {
    expect(dynamicToolSurface("cua_repl.js", {})).toBe("computer");
    for (const name of ["node_repl.js", "js"]) {
      expect(dynamicToolSurface(name, { code: "await sky.get_app_state(app);" })).toBe("computer");
      expect(dynamicToolSurface(name, { code: "const sky = await import('@oai/sky');" })).toBe(
        "computer",
      );
      expect(dynamicToolSurface(name, { code: "await fs.readFile(path);" })).toBeUndefined();
    }
    expect(dynamicToolSurface("github.js", { code: "await sky.click(app);" })).toBeUndefined();
  });
});

// fork: OMP special tools and virtual URI reads.
describe("dynamicToolTitle for OMP tools", () => {
  it("prefers the eval title, then the intent, then the language fallback", () => {
    expect(dynamicToolTitle("eval", { args: { language: "python", title: "Extract rows" } })).toBe(
      "Extract rows",
    );
    expect(dynamicToolTitle("eval", { args: { language: "python", i: "compute stats" } })).toBe(
      "compute stats",
    );
    expect(dynamicToolTitle("eval", { args: { language: "python" } })).toBe("Run Python");
    expect(dynamicToolTitle("eval", { args: { language: "python" } }, "eval")).toBe("Run Python");
    expect(dynamicToolTitle("eval", { args: { language: "javascript" } }, "Eval")).toBe(
      "Run JavaScript",
    );
    expect(dynamicToolTitle("eval", { args: { language: "javascript" } })).toBe("Run JavaScript");
    expect(dynamicToolTitle("eval", { args: {} })).toBe("Run code");
    expect(dynamicToolTitle("eval", {})).toBe("Run code");
  });

  it("titles wait and the memory tools from their intent", () => {
    expect(dynamicToolTitle("wait", { args: { i: "  wait for the\n build " } })).toBe(
      "wait for the build",
    );
    expect(dynamicToolTitle("wait", {})).toBe("Wait for background jobs");
    expect(dynamicToolTitle("learn", { args: { i: "save this insight" } })).toBe(
      "save this insight",
    );
    for (const name of [
      "learn",
      "manage_skill",
      "retain",
      "recall",
      "reflect",
      "memory_edit",
      "context_notes",
    ]) {
      expect(dynamicToolTitle(name, {})).toBe("Updated memory");
    }
    expect(dynamicToolTitle("lsp_diagnostics", {})).toBe("Checked diagnostics");
  });

  it("titles an OMP read from its virtual URI", () => {
    expect(dynamicToolTitle("read", { path: "skill://agents/openviking-memory" })).toBe(
      "Loaded skill openviking-memory",
    );
    expect(
      dynamicToolTitle("read", { args: { path: "https://github.com/hindsightai/hindsight" } }),
    ).toBe("Fetched github.com/hindsightai/hindsight");
    expect(dynamicToolTitle("read", { path: "local://PLAN.md" })).toBe("Read session doc PLAN.md");
    expect(dynamicToolTitle("read", { path: "local://notes.md" })).toBe("Read notes.md");
    expect(dynamicToolTitle("read", { path: "memory://notes/a" })).toBe("Read a");
    expect(dynamicToolTitle("read", { path: "https://" })).toBeUndefined();
  });

  it("leaves Claude Skill, the JS REPL and plain file reads unchanged", () => {
    expect(dynamicToolTitle("Skill", { skill: "dataviz", args: "chart" })).toBe("Skill: dataviz");
    expect(dynamicToolTitle("js", {})).toBe("Run JavaScript");
    expect(dynamicToolTitle("read", { path: "src/a.ts" })).toBeUndefined();
    expect(dynamicToolTitle("read", { path: "/repo/src/a.ts:12" })).toBeUndefined();
    expect(dynamicToolTitle("Read", { path: "C:\\repo\\a.ts" })).toBeUndefined();
    expect(dynamicToolTitle("github.read_file", { path: "skill://a/b" })).toBeUndefined();
  });
});
