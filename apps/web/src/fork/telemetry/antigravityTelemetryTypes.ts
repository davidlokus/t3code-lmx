export interface AntigravityContextCategoryChild {
  readonly label: string;
  readonly tokens: number;
  readonly percent: number | null;
}

export interface AntigravityContextCategory {
  readonly key: string;
  readonly label: string;
  readonly tokens: number;
  readonly reportedTokens: number;
  readonly percent: number | null;
  readonly tone: "active" | "free";
  readonly children: ReadonlyArray<AntigravityContextCategoryChild>;
}

export interface AntigravityModelContextEntry {
  readonly key: string;
  readonly role: string;
  readonly shortName: string;
  readonly fullName: string;
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly usedPercent: number | null;
  readonly compactions: number;
  readonly isCurrent: boolean;
}

export interface AntigravityContextTelemetry {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly reportedMaxTokens: number | null;
  readonly usedPercent: number | null;
  readonly freePercent: number | null;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
  readonly compactedPending: boolean;
  readonly preCompactUsedTokens: number | null;
  readonly preCompactPercent: number | null;
  readonly compactions: number;
  readonly hasOrchestrator: boolean;
  readonly models: ReadonlyArray<AntigravityModelContextEntry>;
  readonly categories: ReadonlyArray<AntigravityContextCategory>;
}

export interface AntigravityRequestTelemetry {
  readonly id: string;
  readonly index: number;
  readonly timestampMs: number | null;
  readonly model: string;
  readonly role: string;
  readonly kind: "generation" | "compaction" | "checkpoint";
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
  readonly thinkingTokens: number;
  readonly ttftMs: number | null;
  readonly streamingMs: number | null;
  readonly durationMs: number | null;
  readonly tpsDurationMs: number | null;
  readonly tps: number | null;
  readonly wholeTps: number | null;
  readonly tpsMode: "stream" | "whole" | null;
  readonly retries: number;
  readonly retryErrors: ReadonlyArray<string>;
  readonly error: string;
}

export interface AntigravitySessionStatsTelemetry {
  readonly turnCount: number;
  readonly stepCount: number;
  readonly totalTokens: number;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
  readonly thinkingTokens: number;
  readonly cacheHitPercent: number | null;
  readonly tps: number | null;
  readonly peakTps: number | null;
  readonly latestTps: number | null;
  readonly avgTtftMs: number | null;
  readonly p50TtftMs: number | null;
  readonly p90TtftMs: number | null;
  readonly lastTtftMs: number | null;
  readonly modelTimeMs: number | null;
  readonly toolTimeMs: number | null;
  readonly requestCount: number;
  readonly errorCount: number;
  readonly retryCount: number;
  readonly toolCount: number;
}

export interface AntigravitySessionTelemetryResult {
  readonly available: boolean;
  readonly conversationId: string | null;
  readonly modelName: string | null;
  readonly updatedAt: string;
  readonly context: AntigravityContextTelemetry | null;
  readonly stats: AntigravitySessionStatsTelemetry | null;
  readonly recentRequests: ReadonlyArray<AntigravityRequestTelemetry>;
}
