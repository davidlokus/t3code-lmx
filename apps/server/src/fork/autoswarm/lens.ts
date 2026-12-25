import type { AutoswarmNormalizedEvent, AutoswarmToolKind } from "@t3tools/contracts/autoswarm";

const MAX_RAW_CHARS = 2048;

const PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  "claude-code": "claude-code",
  claude: "claude-code",
  claude_code: "claude-code",
  codex: "codex",
  muse: "muse",
  "muse-code": "muse",
  "meta-muse-code": "muse",
  opencode: "opencode",
  cursor: "cursor",
  "cursor-agent": "cursor",
  copilot: "copilot",
  "github-copilot": "copilot",
  codebuddy: "codebuddy",
  "codebuddy-code": "codebuddy",
  hermes: "hermes",
  "hermes-agent": "hermes",
  nanobot: "nanobot",
  "nanobot-ai": "nanobot",
  dsh: "dsh",
  "deepseek-harness": "dsh",
  grok: "grok",
  "grok-build": "grok",
  grok_build: "grok",
  kimi: "kimi",
  "kimi-code": "kimi",
  "kimi-cli": "kimi",
  jiuwen: "jiuwen",
  jiuwenswarm: "jiuwen",
  "jiuwen-swarm": "jiuwen",
  workswarm: "jiuwen",
  openjiuwen: "jiuwen",
  agy: "agy",
  antigravity: "agy",
  "antigravity-cli": "agy",
  pi: "pi",
  "pi-agent": "pi",
  "pi-coding-agent": "pi",
  omp: "omp",
  "oh-my-pi": "omp",
  devin: "devin",
};

const ACP_PROVIDERS = new Set([
  "cursor",
  "copilot",
  "codebuddy",
  "hermes",
  "nanobot",
  "dsh",
  "grok",
  "kimi",
  "jiuwen",
  "agy",
  "devin",
]);

const PI_QUIET_TYPES = new Set([
  "agent_start",
  "turn_start",
  "turn_end",
  "message_start",
  "tool_execution_update",
  "auto_compaction_start",
  "auto_compaction_end",
  "auto_retry_start",
  "auto_retry_end",
  "extension_error",
  "session_created",
  "session_updated",
  "model_changed",
  "thinking_level_changed",
  "queue_updated",
  "heartbeat",
  "ping",
  // Observed noisy OMP lifecycle wrappers that crowd timelines.
  "prompt_result",
  "session_settled",
]);

const ACP_QUIET_UPDATES = new Set([
  "available_commands_update",
  "session_info_update",
  "config_option_update",
  "current_mode_update",
]);

export interface AutoswarmLensPageState {
  readonly claudeBlockIndexByMessageId: Map<string, number>;
}

export function createAutoswarmLensPageState(): AutoswarmLensPageState {
  return {
    claudeBlockIndexByMessageId: new Map(),
  };
}

export function canonicalizeProvider(provider: string): string {
  const key = provider.trim().toLowerCase();
  return PROVIDER_ALIASES[key] ?? (key || "unknown");
}

function normalizeToolKind(raw: string | undefined): AutoswarmToolKind {
  if (!raw) return "other";
  const key = raw.toLowerCase().replaceAll("_", "").replaceAll("-", "");
  if (key === "read" || key === "readfile") return "read";
  if (key === "glob" || key === "grep" || key === "ls" || key === "websearch") return "search";
  if (key === "edit" || key === "write" || key === "applypatch" || key === "patch") return "edit";
  if (key === "bash" || key === "shell" || key === "command" || key === "commandexecution") {
    return "execute";
  }
  if (key === "webfetch" || key === "fetch") return "fetch";
  if (key === "todowrite" || key === "think") return "think";
  return "other";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function stringifyBounded(value: unknown, maxChars = 4096): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === "string" ? value : safeJsonStringify(value);
  if (text.length === 0) return undefined;
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function stripAcpBackticks(title: string | undefined): string | undefined {
  if (!title) return undefined;
  return title.replaceAll("`", "").trim() || title;
}

type DraftEvent = Omit<AutoswarmNormalizedEvent, "seq" | "raw">;

function attachSeqAndRaw(
  drafts: ReadonlyArray<DraftEvent>,
  cursor: number,
  rawLine: string,
  includeRaw: boolean,
): ReadonlyArray<AutoswarmNormalizedEvent> {
  const raw = includeRaw
    ? rawLine.length > MAX_RAW_CHARS
      ? `${rawLine.slice(0, MAX_RAW_CHARS - 1)}…`
      : rawLine
    : undefined;
  return drafts.map((draft, index) => ({
    ...draft,
    seq: `${cursor}:${index}`,
    ...(raw === undefined ? {} : { raw }),
  }));
}

function extractTextFromBlocks(content: unknown, maxChars?: number): string {
  let result = "";
  if (typeof content === "string") {
    result = content;
  } else if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      const rec = asRecord(block);
      if (!rec) continue;
      const text = asString(rec["text"]) ?? asString(rec["thinking"]);
      if (text) parts.push(text);
    }
    result = parts.join("\n");
  }
  if (maxChars !== undefined && result.length > maxChars) {
    return `${result.slice(0, maxChars - 1)}…`;
  }
  return result;
}

function normalizeUsageFields(obj: Record<string, unknown> | undefined): DraftEvent["usage"] {
  if (!obj) return undefined;
  const inputTokens =
    asNonNegativeInt(obj["input_tokens"]) ??
    asNonNegativeInt(obj["inputTokens"]) ??
    asNonNegativeInt(obj["promptTokens"]) ??
    asNonNegativeInt(obj["prompt_tokens"]);
  const outputTokens =
    asNonNegativeInt(obj["output_tokens"]) ??
    asNonNegativeInt(obj["outputTokens"]) ??
    asNonNegativeInt(obj["completionTokens"]) ??
    asNonNegativeInt(obj["completion_tokens"]);
  const cachedTokens =
    asNonNegativeInt(obj["cache_read_input_tokens"]) ??
    asNonNegativeInt(obj["cachedInputTokens"]) ??
    asNonNegativeInt(obj["cachedTokens"]) ??
    asNonNegativeInt(obj["cached_tokens"]);
  const costUsd =
    asNumber(obj["total_cost_usd"]) ??
    asNumber(obj["costUsd"]) ??
    asNumber(obj["cost"]) ??
    asNumber(asRecord(obj["cost"])?.["total"]);
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedTokens === undefined &&
    costUsd === undefined
  ) {
    return undefined;
  }
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cachedTokens === undefined ? {} : { cachedTokens }),
    ...(costUsd === undefined ? {} : { costUsd }),
  };
}

function normalizeClaude(
  obj: Record<string, unknown>,
  state: AutoswarmLensPageState,
): ReadonlyArray<DraftEvent> {
  const type = asString(obj["type"]);
  if (type === "system" || type === "rate_limit_event" || type === "control_response") {
    return [];
  }

  if (type === "stream_event") {
    const event = asRecord(obj["event"]);
    if (!event) return [];
    const evType = asString(event["type"]);
    const messageId =
      asString(asRecord(event["message"])?.["id"]) ??
      asString(obj["parent_tool_use_id"]) ??
      "claude_stream";
    if (evType === "content_block_start") {
      const idx = asNumber(event["index"]) ?? 0;
      state.claudeBlockIndexByMessageId.set(messageId, idx);
      const block = asRecord(event["content_block"]);
      if (block && asString(block["type"]) === "tool_use") {
        const name = asString(block["name"]) ?? "tool";
        const blockInput = stringifyBounded(block["input"]);
        return [
          {
            kind: "tool",
            id: asString(block["id"]) ?? `${messageId}:${idx}`,
            title: name,
            toolKind: normalizeToolKind(name),
            status: "running",
            ...(blockInput === undefined ? {} : { input: blockInput }),
          },
        ];
      }
      return [];
    }
    if (evType === "content_block_delta") {
      const idx = asNumber(event["index"]) ?? state.claudeBlockIndexByMessageId.get(messageId) ?? 0;
      const delta = asRecord(event["delta"]);
      if (!delta) return [];
      const deltaType = asString(delta["type"]);
      if (deltaType === "text_delta") {
        const text = asString(delta["text"]);
        return text ? [{ kind: "message", id: `${messageId}:${idx}`, text }] : [];
      }
      if (deltaType === "thinking_delta") {
        const text = asString(delta["thinking"]);
        return text ? [{ kind: "thought", id: `${messageId}:${idx}`, text }] : [];
      }
      return [];
    }
    return [];
  }

  if (type === "assistant" || type === "user") {
    const msg = asRecord(obj["message"]);
    const msgId = asString(msg?.["id"]) ?? asString(obj["uuid"]) ?? type;
    const content = msg?.["content"] ?? obj["content"];
    if (typeof content === "string") {
      return content.length > 0
        ? [{ kind: type === "user" ? "user" : "message", text: content }]
        : [];
    }
    if (!Array.isArray(content)) return [];
    const drafts: DraftEvent[] = [];
    for (let i = 0; i < content.length; i += 1) {
      const block = asRecord(content[i]);
      if (!block) continue;
      const blockType = asString(block["type"]);
      if (blockType === "text") {
        const text = asString(block["text"]);
        if (text) {
          drafts.push({
            kind: type === "user" ? "user" : "message",
            id: `${msgId}:${i}`,
            text,
            replace: true,
          });
        }
      } else if (blockType === "thinking") {
        const text = asString(block["thinking"]) ?? asString(block["text"]);
        if (text) {
          drafts.push({
            kind: "thought",
            id: `${msgId}:${i}`,
            text,
            replace: true,
          });
        }
      } else if (blockType === "tool_use") {
        const name = asString(block["name"]) ?? "tool";
        const blockInput = stringifyBounded(block["input"]);
        drafts.push({
          kind: "tool",
          id: asString(block["id"]) ?? `${msgId}:${i}`,
          title: name,
          toolKind: normalizeToolKind(name),
          status: "running",
          ...(blockInput === undefined ? {} : { input: blockInput }),
        });
      } else if (blockType === "tool_result") {
        const output =
          extractTextFromBlocks(block["content"], 4096) || stringifyBounded(block["content"]);
        drafts.push({
          kind: "tool",
          id: asString(block["tool_use_id"]) ?? `${msgId}:${i}`,
          status: block["is_error"] === true ? "failed" : "completed",
          ...(output ? { output } : {}),
        });
      }
    }
    return drafts;
  }

  if (type === "result") {
    const drafts: DraftEvent[] = [];
    const isError = obj["is_error"] === true;
    if (isError) {
      const text = asString(obj["result"]) ?? asString(obj["error"]) ?? "Claude execution error";
      drafts.push({ kind: "error", text });
    }
    const usage = normalizeUsageFields(asRecord(obj["usage"]) ?? obj);
    if (usage !== undefined) {
      drafts.push({ kind: "usage", usage });
    }
    const subtype = asString(obj["subtype"]);
    drafts.push({
      kind: "turn",
      status: isError ? "failed" : subtype === "cancelled" ? "cancelled" : "completed",
    });
    return drafts;
  }

  return [];
}

function normalizeCodexOrMuse(
  obj: Record<string, unknown>,
  isMuse: boolean,
): ReadonlyArray<DraftEvent> {
  const method = asString(obj["method"]);
  const params = asRecord(obj["params"]) ?? {};

  // Silence high-frequency Muse telemetry and internal hooks that otherwise drown timelines.
  if (
    isMuse &&
    (method === "session/contextUsage" ||
      method === "session/tokenUsage" ||
      method === "turn/modelAttemptStarted")
  ) {
    return [];
  }

  if (method === "item/agentMessage/delta") {
    const text = asString(params["delta"]) ?? asString(params["text"]);
    const id = asString(params["itemId"]) ?? asString(params["id"]);
    return text ? [{ kind: "message", ...(id ? { id } : {}), text }] : [];
  }

  if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") {
    const text = asString(params["delta"]) ?? asString(params["text"]);
    const id = asString(params["itemId"]) ?? asString(params["id"]);
    return text ? [{ kind: "thought", ...(id ? { id } : {}), text }] : [];
  }

  if (method === "item/commandExecution/outputDelta") {
    const output = asString(params["delta"]) ?? asString(params["output"]);
    const id = asString(params["itemId"]) ?? asString(params["id"]);
    return output
      ? [{ kind: "tool", ...(id ? { id } : {}), toolKind: "execute", output, outputDelta: true }]
      : [];
  }

  if (isMuse && (method === "item/delta" || method === "item/updated")) {
    const itemKind = asString(params["kind"]) ?? asString(asRecord(params["item"])?.["kind"]);
    if (itemKind === "hookRun" || itemKind === "reminderChild") return [];
    const delta = asString(params["delta"]) ?? asString(params["text"]);
    const id = asString(params["itemId"]) ?? asString(params["id"]);
    if (delta) {
      return [
        {
          kind: itemKind === "reasoning" ? "thought" : "message",
          ...(id ? { id } : {}),
          text: delta,
        },
      ];
    }
    return [];
  }

  if (method === "item/started" || method === "item/completed") {
    const item = asRecord(params["item"]) ?? params;
    const itemType = asString(item["type"]) ?? asString(item["kind"]) ?? "";
    const id = asString(item["id"]) ?? asString(params["itemId"]);
    if (isMuse && (itemType === "hookRun" || itemType === "reminderChild")) {
      return [];
    }
    if (itemType === "userMessage") {
      const text = asString(item["text"]) ?? extractTextFromBlocks(item["content"]);
      return text ? [{ kind: "user", ...(id ? { id } : {}), text, replace: true }] : [];
    }
    if (itemType === "agentMessage") {
      const text = asString(item["text"]) ?? extractTextFromBlocks(item["content"]);
      return text ? [{ kind: "message", ...(id ? { id } : {}), text, replace: true }] : [];
    }
    if (itemType === "reasoning") {
      const text =
        asString(item["text"]) ??
        extractTextFromBlocks(item["summary"]) ??
        extractTextFromBlocks(item["content"]);
      return text ? [{ kind: "thought", ...(id ? { id } : {}), text, replace: true }] : [];
    }
    if (
      itemType === "commandExecution" ||
      itemType === "fileChange" ||
      itemType === "mcpToolCall" ||
      itemType === "webSearch" ||
      itemType === "toolCall"
    ) {
      const status =
        asString(item["status"]) ?? (method === "item/completed" ? "completed" : "running");
      const title =
        asString(item["title"]) ??
        asString(item["tool"]) ??
        asString(item["name"]) ??
        asString(item["command"]) ??
        itemType;
      const input = stringifyBounded(
        item["command"] ?? item["arguments"] ?? item["input"] ?? item["query"] ?? item["changes"],
      );
      const output = stringifyBounded(
        item["aggregatedOutput"] ?? item["output"] ?? item["result"] ?? item["error"],
      );
      return [
        {
          kind: "tool",
          ...(id ? { id } : {}),
          title,
          toolKind: normalizeToolKind(
            itemType === "fileChange"
              ? "edit"
              : itemType === "webSearch"
                ? "websearch"
                : (asString(item["tool"]) ?? asString(item["name"]) ?? itemType),
          ),
          status,
          ...(input ? { input } : {}),
          ...(output ? { output } : {}),
        },
      ];
    }
    return [];
  }

  if (method === "turn/plan/updated") {
    const planText =
      asString(params["explanation"]) ??
      stringifyBounded(params["plan"] ?? params["steps"] ?? params);
    return planText ? [{ kind: "plan", text: planText, replace: true }] : [];
  }

  if (method === "thread/tokenUsage/updated") {
    const usage = normalizeUsageFields(asRecord(params["tokenUsage"]) ?? params);
    return usage ? [{ kind: "usage", usage }] : [];
  }

  if (method === "turn/completed") {
    const turn = asRecord(params["turn"]) ?? params;
    const status = asString(turn["status"]) ?? "completed";
    return [{ kind: "turn", status }];
  }

  if (method === "error" || obj["error"] !== undefined) {
    const err = asRecord(obj["error"]) ?? asRecord(params["error"]) ?? params;
    const text = asString(err["message"]) ?? stringifyBounded(obj["error"]) ?? "Provider error";
    return [{ kind: "error", text }];
  }

  return [];
}

function normalizeAcp(obj: Record<string, unknown>): ReadonlyArray<DraftEvent> {
  const method = asString(obj["method"]);
  const hasId = obj["id"] !== undefined && obj["id"] !== null;

  // Silence vendor-private notifications and JSON-RPC requests/non-error acks.
  if (method && method.startsWith("_")) return [];
  if (method && hasId) return [];

  if (obj["error"] !== undefined && obj["error"] !== null) {
    const err = asRecord(obj["error"]);
    const text = asString(err?.["message"]) ?? stringifyBounded(obj["error"]) ?? "ACP error";
    return [{ kind: "error", text }];
  }

  const result = asRecord(obj["result"]);
  if (result !== undefined) {
    const stopReason = asString(result["stopReason"]);
    if (stopReason) {
      return [{ kind: "turn", status: stopReason }];
    }
    return [];
  }

  if (method !== "session/update") {
    return [];
  }

  const params = asRecord(obj["params"]);
  const update = asRecord(params?.["update"]) ?? params;
  if (!update) return [];
  const updateKind = asString(update["sessionUpdate"]) ?? asString(update["kind"]) ?? "";

  if (ACP_QUIET_UPDATES.has(updateKind) || updateKind.startsWith("_")) {
    return [];
  }

  if (
    updateKind === "agent_message_chunk" ||
    updateKind === "agent_thought_chunk" ||
    updateKind === "user_message_chunk"
  ) {
    const content = update["content"];
    const text =
      typeof content === "string"
        ? content
        : (asString(asRecord(content)?.["text"]) ?? extractTextFromBlocks(content));
    if (!text) return [];
    const kind =
      updateKind === "agent_thought_chunk"
        ? "thought"
        : updateKind === "user_message_chunk"
          ? "user"
          : "message";
    return [{ kind, text }];
  }

  if (updateKind === "tool_call" || updateKind === "tool_call_update") {
    const id = asString(update["toolCallId"]) ?? asString(update["id"]);
    const rawTitle = asString(update["title"]) ?? asString(update["name"]);
    const title = stripAcpBackticks(rawTitle);
    const kindHint = asString(update["kind"]) ?? rawTitle;
    const status = asString(update["status"]);
    const input = stringifyBounded(update["rawInput"] ?? update["input"]);
    const output =
      extractTextFromBlocks(update["content"], 4096) ||
      stringifyBounded(update["rawOutput"] ?? update["output"]);
    return [
      {
        kind: "tool",
        ...(id ? { id } : {}),
        ...(title ? { title } : {}),
        toolKind: normalizeToolKind(kindHint),
        ...(status ? { status } : {}),
        ...(input ? { input } : {}),
        ...(output ? { output } : {}),
      },
    ];
  }

  if (updateKind === "plan") {
    const entries = update["entries"];
    const text = Array.isArray(entries)
      ? entries
          .map((entry) => {
            const rec = asRecord(entry);
            if (!rec) return "";
            const status = asString(rec["status"]) ?? "";
            const content = asString(rec["content"]) ?? asString(rec["title"]) ?? "";
            return status ? `[${status}] ${content}` : content;
          })
          .filter((line) => line.length > 0)
          .join("\n")
      : stringifyBounded(update);
    return text ? [{ kind: "plan", text, replace: true }] : [];
  }

  if (updateKind === "usage_update") {
    const usage = normalizeUsageFields(asRecord(update["usage"]) ?? update);
    return usage ? [{ kind: "usage", usage }] : [];
  }

  return [];
}

function normalizeOpenCode(
  obj: Record<string, unknown>,
  expectedSessionId?: string | null,
): ReadonlyArray<DraftEvent> {
  const payload = asRecord(obj["payload"]) ?? obj;
  const sessionId =
    asString(payload["sessionID"]) ??
    asString(asRecord(payload["properties"])?.["sessionID"]) ??
    asString(obj["sessionID"]);
  if (
    expectedSessionId &&
    sessionId &&
    expectedSessionId.length > 0 &&
    sessionId !== expectedSessionId
  ) {
    return [];
  }

  if (
    asString(payload["method"]) === "session/update" ||
    asString(asRecord(payload["result"])?.["stopReason"]) !== undefined
  ) {
    return normalizeAcp(payload);
  }

  const type = asString(payload["type"]);
  const props = asRecord(payload["properties"]) ?? payload;

  if (type === "message.part.updated") {
    const part = asRecord(props["part"]) ?? props;
    const partType = asString(part["type"]);
    const id = asString(part["id"]);
    if (partType === "text") {
      const text = asString(part["text"]);
      return text ? [{ kind: "message", ...(id ? { id } : {}), text, replace: true }] : [];
    }
    if (partType === "reasoning") {
      const text = asString(part["text"]);
      return text ? [{ kind: "thought", ...(id ? { id } : {}), text, replace: true }] : [];
    }
    if (partType === "tool") {
      const stateRec = asRecord(part["state"]);
      const name = asString(part["tool"]) ?? asString(part["name"]) ?? "tool";
      const status = asString(stateRec?.["status"]) ?? asString(part["status"]);
      const input = stringifyBounded(stateRec?.["input"] ?? part["input"]);
      const output = stringifyBounded(stateRec?.["output"] ?? stateRec?.["error"]);
      return [
        {
          kind: "tool",
          ...(id ? { id } : {}),
          title: name,
          toolKind: normalizeToolKind(name),
          ...(status ? { status } : {}),
          ...(input ? { input } : {}),
          ...(output ? { output } : {}),
        },
      ];
    }
    return [];
  }

  if (type === "message.part.delta") {
    const delta = asString(props["delta"]);
    if (!delta) return [];
    const id = asString(props["partID"]) ?? asString(props["id"]);
    const field = asString(props["field"]);
    return [
      {
        kind: field === "reasoning" ? "thought" : "message",
        ...(id ? { id } : {}),
        text: delta,
      },
    ];
  }

  if (type === "session.idle") {
    return [{ kind: "turn", status: "completed" }];
  }

  if (type === "session.error") {
    const err = asRecord(props["error"]);
    const text =
      asString(err?.["message"]) ??
      asString(asRecord(err?.["data"])?.["message"]) ??
      stringifyBounded(props["error"]) ??
      "OpenCode session error";
    return [{ kind: "error", text }];
  }

  return [];
}

function normalizePiOrOmp(obj: Record<string, unknown>): ReadonlyArray<DraftEvent> {
  const type = asString(obj["type"]);
  if (!type || PI_QUIET_TYPES.has(type)) return [];

  if (type === "message_update") {
    const ev = asRecord(obj["assistantMessageEvent"]) ?? asRecord(obj["event"]) ?? obj;
    const evType = asString(ev["type"]);
    const delta = asString(ev["delta"]) ?? asString(ev["text"]);
    if (!delta) return [];
    if (evType === "text_delta") {
      return [{ kind: "message", text: delta }];
    }
    if (evType === "thinking_delta") {
      return [{ kind: "thought", text: delta }];
    }
    return [];
  }

  if (type === "message_end") {
    const message = asRecord(obj["message"]) ?? obj;
    const role = asString(message["role"]);
    const drafts: DraftEvent[] = [];
    if (role === "assistant" || role === undefined) {
      const content = message["content"];
      if (typeof content === "string" && content.length > 0) {
        drafts.push({ kind: "message", text: content, replace: true });
      } else if (Array.isArray(content)) {
        for (const block of content) {
          const rec = asRecord(block);
          if (!rec) continue;
          const bType = asString(rec["type"]);
          if (bType === "text" && asString(rec["text"])) {
            drafts.push({ kind: "message", text: asString(rec["text"])!, replace: true });
          } else if (bType === "thinking" && (asString(rec["thinking"]) ?? asString(rec["text"]))) {
            drafts.push({
              kind: "thought",
              text: (asString(rec["thinking"]) ?? asString(rec["text"]))!,
              replace: true,
            });
          }
        }
      }
      const usage = normalizeUsageFields(asRecord(message["usage"]));
      if (usage) drafts.push({ kind: "usage", usage });
      const stopReason = asString(message["stopReason"]);
      const errorMessage = asString(message["errorMessage"]);
      if (stopReason === "error" || errorMessage) {
        drafts.push({ kind: "error", text: errorMessage ?? "Assistant returned error" });
      }
    }
    return drafts;
  }

  if (type === "tool_execution_start") {
    const name = asString(obj["toolName"]) ?? asString(obj["name"]) ?? "tool";
    const id = asString(obj["toolCallId"]) ?? asString(obj["id"]);
    const input = stringifyBounded(obj["args"] ?? obj["input"]);
    return [
      {
        kind: "tool",
        ...(id ? { id } : {}),
        title: name,
        toolKind: normalizeToolKind(name),
        status: "running",
        ...(input ? { input } : {}),
      },
    ];
  }

  if (type === "tool_execution_end") {
    const name = asString(obj["toolName"]) ?? asString(obj["name"]);
    const id = asString(obj["toolCallId"]) ?? asString(obj["id"]);
    const isError = obj["isError"] === true;
    const output =
      extractTextFromBlocks(asRecord(obj["result"])?.["content"], 4096) ||
      stringifyBounded(obj["result"] ?? obj["output"] ?? obj["error"]);
    return [
      {
        kind: "tool",
        ...(id ? { id } : {}),
        ...(name ? { title: name, toolKind: normalizeToolKind(name) } : {}),
        status: isError ? "failed" : "completed",
        ...(output ? { output } : {}),
      },
    ];
  }

  if (type === "agent_settled") {
    return [{ kind: "turn", status: obj["aborted"] === true ? "cancelled" : "completed" }];
  }

  if (type === "agent_end") {
    if (obj["willContinue"] === true || obj["willRetry"] === true) {
      return [];
    }
    return [{ kind: "turn", status: obj["aborted"] === true ? "cancelled" : "completed" }];
  }

  if (type === "response") {
    if (obj["success"] === false) {
      const text = asString(obj["error"]) ?? "Provider RPC error";
      return [{ kind: "error", text }];
    }
    return [];
  }

  if (type === "notice" || type === "todo_reminder") {
    const text = asString(obj["message"]) ?? asString(obj["text"]) ?? stringifyBounded(obj, 512);
    return text ? [{ kind: "notice", text }] : [];
  }

  return [];
}

function looksLikeAcpEvent(obj: Record<string, unknown>): boolean {
  const method = asString(obj["method"]);
  if (method === "session/update") {
    return asRecord(asRecord(obj["params"])?.["update"]) !== undefined;
  }
  if (method !== undefined && method.startsWith("_")) {
    return true;
  }
  const result = asRecord(obj["result"]);
  const stopReason = asString(result?.["stopReason"]);
  if (stopReason !== undefined && stopReason.length > 0) {
    return true;
  }
  const hasId = obj["id"] !== undefined && obj["id"] !== null;
  if (hasId && (method === "session/request_permission" || method === "elicitation/create")) {
    return true;
  }
  if (hasId && obj["jsonrpc"] === "2.0" && obj["error"] !== undefined && obj["error"] !== null) {
    return true;
  }
  return false;
}

export function normalizeAutoswarmLine(input: {
  readonly provider: string;
  readonly rawLine: string;
  readonly cursor: number;
  readonly state: AutoswarmLensPageState;
  readonly includeRaw: boolean;
  readonly nativeSessionId?: string | null;
}): ReadonlyArray<AutoswarmNormalizedEvent> {
  const trimmed = input.rawLine.trim();
  if (trimmed.length === 0) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return attachSeqAndRaw(
      [{ kind: "notice", text: trimmed.slice(0, 512) }],
      input.cursor,
      trimmed,
      input.includeRaw,
    );
  }

  const obj = asRecord(parsed);
  if (!obj) {
    return attachSeqAndRaw(
      [{ kind: "notice", text: trimmed.slice(0, 512) }],
      input.cursor,
      trimmed,
      input.includeRaw,
    );
  }

  const canonical = canonicalizeProvider(input.provider);
  let drafts: ReadonlyArray<DraftEvent>;
  if (canonical === "claude-code") {
    drafts = normalizeClaude(obj, input.state);
  } else if (canonical === "codex" || canonical === "muse") {
    drafts = normalizeCodexOrMuse(obj, canonical === "muse");
  } else if (canonical === "opencode") {
    drafts = normalizeOpenCode(obj, input.nativeSessionId);
  } else if (ACP_PROVIDERS.has(canonical)) {
    drafts = normalizeAcp(obj);
  } else if (canonical === "pi" || canonical === "omp") {
    drafts = normalizePiOrOmp(obj);
  } else if (looksLikeAcpEvent(obj)) {
    drafts = normalizeAcp(obj);
  } else {
    drafts = [{ kind: "notice", text: trimmed.slice(0, 512) }];
  }

  return attachSeqAndRaw(drafts, input.cursor, trimmed, input.includeRaw);
}
