import { assert, describe, it } from "@effect/vitest";
import type * as EffectAcpSchema from "effect-acp/compat";

import {
  MCODE_CONTEXT_WINDOW_CONFIG_ID,
  MCODE_DEFAULT_MODEL_SLUG,
  MCODE_EFFORT_CONFIG_ID,
  mergeMcodeProviderModels,
  parseMcodeLiveConfiguration,
  parseMcodeProviderListJson,
  partitionMcodeAvailableCommands,
} from "./modelCatalog.ts";

describe("MiniMax Code model catalog parsing", () => {
  it("parses mcode provider list --json custom providers with subProvider grouping and context limits", () => {
    const raw = JSON.stringify({
      minimaxModelSource: "oauth",
      providers: [
        {
          providerId: "minimax_oauth",
          name: "MiniMax OAuth",
          kind: "minimax-oauth",
          active: true,
          enabled: true,
          hasApiKey: false,
          models: [],
        },
        {
          providerId: "custom_provider:deepseek",
          name: "DeepSeek",
          kind: "custom",
          active: false,
          enabled: true,
          hasApiKey: true,
          models: [
            {
              modelId: "deepseek-v4-pro",
              displayName: "DeepSeek V4 Pro",
              contextLimit: 1_000_000,
              maxOutputTokens: 393_216,
            },
          ],
        },
        {
          providerId: "custom_provider:disabled",
          name: "Disabled Source",
          kind: "custom",
          active: false,
          enabled: false,
          hasApiKey: false,
          models: [{ modelId: "ignored-model", displayName: "Ignored" }],
        },
      ],
    });

    const parsed = parseMcodeProviderListJson(raw);
    assert.isDefined(parsed);
    assert.equal(parsed?.minimaxModelSource, "oauth");
    assert.equal(parsed?.passiveModels.length, 1);
    assert.deepEqual(parsed?.passiveModels[0], {
      slug: "custom_provider:deepseek/deepseek-v4-pro",
      name: "DeepSeek V4 Pro",
      subProvider: "DeepSeek",
      isCustom: false,
      supportsTextGeneration: false,
      capabilities: { optionDescriptors: [] },
    });
    assert.equal(
      parsed?.contextLimitsBySlug.get("custom_provider:deepseek/deepseek-v4-pro"),
      1_000_000,
    );
  });

  it("extracts subProvider, thinkingEffort (including default), and contextWindow from live _meta", () => {
    const configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> = [
      {
        id: "model",
        type: "select",
        name: "Model",
        category: "model",
        currentValue: "minimax/MiniMax-M4",
        options: [
          {
            value: "minimax/MiniMax-M4",
            name: "M4",
            _meta: {
              "minimax-code/model": {
                providerId: "minimax",
                modelId: "MiniMax-M4",
                providerName: "MiniMax",
                variant: "thinking",
                contextLimit: 400_000,
                contextWindowOptions: [400_000, 1_000_000],
                contextWindowOptionHints: { "1000000": "higher_usage" },
                thinking: {
                  mode: "forced_on",
                  defaultEffort: "default",
                  effortOptions: ["low", "medium", "high", "xhigh", "max", "default"],
                },
              },
            },
          },
          {
            value: "minimax/MiniMax-M3#none-thinking",
            name: "M3",
            _meta: {
              "minimax-code/model": {
                providerId: "minimax",
                modelId: "MiniMax-M3",
                providerName: "MiniMax",
                variant: "",
                contextLimit: 512_000,
                contextWindowOptions: [512_000, 1_000_000],
                contextWindowOptionHints: { "1000000": "higher_usage" },
                thinking: { mode: "switchable" },
              },
            },
          },
          {
            value: "custom_provider:provider-fcda1f/glm-5.3-flash",
            name: "GLM-5.3-Flash",
            _meta: {
              "minimax-code/model": {
                providerId: "custom_provider:provider-fcda1f",
                modelId: "glm-5.3-flash",
                providerName: "Z.AI Coding Plan",
                contextLimit: 1_000_000,
                contextWindowOptions: [1_000_000],
              },
            },
          },
        ],
      },
    ];

    const live = parseMcodeLiveConfiguration(configOptions);
    assert.isDefined(live);
    assert.equal(live?.currentModelId, "minimax/MiniMax-M4");
    assert.equal(live?.models.length, 3);

    const m4 = live?.models[0];
    assert.equal(m4?.subProvider, "MiniMax");
    assert.equal(m4?.supportsTextGeneration, false);
    const m4Descriptors = m4?.capabilities?.optionDescriptors ?? [];
    assert.equal(m4Descriptors.length, 2);

    const effort = m4Descriptors.find((d) => d.id === MCODE_EFFORT_CONFIG_ID);
    assert.isDefined(effort);
    if (effort?.type === "select") {
      assert.equal(effort.role, "reasoning");
      assert.equal(effort.currentValue, "default");
      assert.isTrue(effort.options.some((opt) => opt.id === "default" && opt.isDefault === true));
      assert.deepEqual(
        effort.options.map((opt) => opt.id),
        ["low", "medium", "high", "xhigh", "max", "default"],
      );
    }

    const contextWindow = m4Descriptors.find((d) => d.id === MCODE_CONTEXT_WINDOW_CONFIG_ID);
    assert.isDefined(contextWindow);
    if (contextWindow?.type === "select") {
      assert.equal(contextWindow.currentValue, "400000");
      assert.deepEqual(contextWindow.options, [
        { id: "400000", label: "400K", isDefault: true },
        {
          id: "1000000",
          label: "1M",
          description: "Higher usage with this context window.",
        },
      ]);
    }

    // M3#none-thinking has no effortOptions, only contextWindow (2 options).
    const m3 = live?.models[1];
    assert.deepEqual(
      (m3?.capabilities?.optionDescriptors ?? []).map((d) => d.id),
      [MCODE_CONTEXT_WINDOW_CONFIG_ID],
    );

    // Single-window custom model gets no redundant contextWindow selector and keeps Z.AI subProvider.
    const glm = live?.models[2];
    assert.equal(glm?.subProvider, "Z.AI Coding Plan");
    assert.deepEqual(glm?.capabilities?.optionDescriptors ?? [], []);
    assert.equal(live?.contextLimitsBySlug.get("minimax/MiniMax-M4"), 400_000);
  });

  it("merges default sentinel, live models, passive models, and customModels without duplicates", () => {
    const merged = mergeMcodeProviderModels({
      currentModelId: "minimax/MiniMax-M4",
      liveModels: [
        {
          slug: "minimax/MiniMax-M4",
          name: "M4",
          subProvider: "MiniMax",
          isCustom: false,
          supportsTextGeneration: false,
          capabilities: { optionDescriptors: [] },
        },
      ],
      passiveModels: [
        {
          slug: "minimax/MiniMax-M4",
          name: "Duplicate M4",
          subProvider: "MiniMax",
          isCustom: false,
          supportsTextGeneration: false,
          capabilities: { optionDescriptors: [] },
        },
        {
          slug: "custom_provider:deepseek/deepseek-v4-pro",
          name: "DeepSeek V4 Pro",
          subProvider: "DeepSeek",
          isCustom: false,
          supportsTextGeneration: false,
          capabilities: { optionDescriptors: [] },
        },
      ],
      customModels: ["custom/override-model"],
    });

    assert.deepEqual(
      merged.map((m) => m.slug),
      [
        MCODE_DEFAULT_MODEL_SLUG,
        "minimax/MiniMax-M4",
        "custom_provider:deepseek/deepseek-v4-pro",
        "custom/override-model",
      ],
    );
    assert.deepEqual(merged[0]?.aliases, ["minimax/MiniMax-M4"]);
    assert.isTrue(merged.every((m) => m.supportsTextGeneration === false));
  });

  it("partitions mcode 0.8.9 [Skill]-prefixed commands into skills and always preserves compact", () => {
    const partitioned = partitionMcodeAvailableCommands([
      { name: "/review", description: "Review diff" },
      {
        name: "t3lab-dev",
        description: "[Skill] Fork dev router",
        input: { type: "text", hint: "[instructions]" },
      },
      {
        name: "bare-skill",
        description: "[Skill]",
        input: { type: "text", hint: "[instructions]" },
      },
    ]);
    assert.deepEqual(
      partitioned.slashCommands.map((c) => c.name),
      ["review", "compact"],
    );
    assert.deepEqual(
      partitioned.skills.map((s) => ({ name: s.name, path: s.path, description: s.description })),
      [
        { name: "t3lab-dev", path: "acp://skill/t3lab-dev", description: "Fork dev router" },
        { name: "bare-skill", path: "acp://skill/bare-skill", description: undefined },
      ],
    );
  });
});
