import { describe, expect, it } from "vite-plus/test";

import { McpServerName } from "@t3tools/contracts/agentTools";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import {
  acpMcpContext,
  acpUnnamedTextEndsInsideCode,
  resolveAcpTurnTokenUsage,
} from "./adapter.ts";

describe("acpMcpContext", () => {
  it("reaches gateway-routed servers over the stdio bridge when the agent takes no HTTP", () => {
    const endpoint = "http://127.0.0.1:3773/mcp";
    const context = acpMcpContext(
      {
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
        providerSessionId: "session",
        providerInstanceId: ProviderInstanceId.make("fx"),
        endpoint,
        authorizationHeader: "Bearer session",
        browserToolsAvailable: false,
        tools: {
          servers: [
            {
              name: McpServerName.make("notes"),
              transport: {
                type: "http",
                url: `${endpoint}/up/notes`,
                headers: [{ name: "Authorization", value: "Bearer session", sensitive: true }],
              },
            },
          ],
          disabledSkills: [],
          fingerprint: "",
        },
      },
      { command: "/usr/bin/t3", entrypoint: undefined },
      true,
      undefined,
      undefined,
    );
    const bridged = context.servers.find((server) => server.name === "notes");
    expect(bridged).toMatchObject({
      command: "/usr/bin/t3",
      env: expect.arrayContaining([
        { name: "T3_ACP_MCP_ENDPOINT", value: `${endpoint}/up/notes` },
        { name: "T3_ACP_MCP_AUTHORIZATION", value: "Bearer session" },
      ]),
    });
    // An agent that takes HTTP gets the gateway address directly.
    expect(context.httpServers.find((server) => server.name === "notes")).toMatchObject({
      type: "http",
      url: `${endpoint}/up/notes`,
    });
  });
});

describe("acpUnnamedTextEndsInsideCode", () => {
  it("treats closed code and plain text as safe to split", () => {
    expect(acpUnnamedTextEndsInsideCode("Let me check `config.json`.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Use \\`escaped\\` ticks.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Here is the script:\n```bash\necho ok\n```\n")).toBe(
      false,
    );
    expect(acpUnnamedTextEndsInsideCode("I'll search **/*.ts for usages.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Checking")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("")).toBe(false);
  });
});

describe("resolveAcpTurnTokenUsage", () => {
  it("delegates to flavor.mapPromptUsage when provided and preserves acpPerTurnPromptUsage otherwise", () => {
    const sampleUsage = {
      totalTokens: 25_059,
      inputTokens: 21_470,
      outputTokens: 17,
      cachedReadTokens: 3_072,
      cachedWriteTokens: 500,
    };
    const sampleResponses = [
      {
        stopReason: "end_turn" as const,
        usage: sampleUsage,
        _meta: { "minimax-code/turn": { usageIncomplete: true } },
      },
    ];

    const custom = resolveAcpTurnTokenUsage(
      {
        mapPromptUsage: (usage, responses, hasSubagents, status) => ({
          usageScope: "main_agent",
          usageStatus: responses.length > 0 && status === "completed" ? "partial" : "unavailable",
          hasSubagents,
          inputTokens:
            (usage?.inputTokens ?? 0) +
            (usage?.cachedReadTokens ?? 0) +
            (usage?.cachedWriteTokens ?? 0),
          outputTokens: usage?.outputTokens ?? 0,
        }),
      },
      sampleUsage,
      sampleResponses,
      false,
      "completed",
    );
    expect(custom).toEqual({
      usageScope: "main_agent",
      usageStatus: "partial",
      hasSubagents: false,
      inputTokens: 25_042,
      outputTokens: 17,
    });

    // A prompt that ended without usage leaves even a flavor's complete mapping partial.
    const mapsComplete = {
      mapPromptUsage: () => ({
        usageScope: "main_agent" as const,
        usageStatus: "complete" as const,
        hasSubagents: false,
        inputTokens: 1,
        outputTokens: 1,
      }),
    };
    const statusOf = (partial: boolean) =>
      resolveAcpTurnTokenUsage(
        mapsComplete,
        sampleUsage,
        sampleResponses,
        false,
        "completed",
        partial,
      ).usageStatus;
    expect([statusOf(false), statusOf(true)]).toEqual(["complete", "partial"]);

    const fallback = resolveAcpTurnTokenUsage({}, sampleUsage, sampleResponses, true, "completed");
    expect(fallback).toEqual({
      usageScope: "main_agent",
      usageStatus: "complete",
      hasSubagents: true,
      inputTokens: 21_470,
      outputTokens: 17,
      cachedInputTokens: 3_072,
      cacheCreationTokens: 500,
    });
  });
});
