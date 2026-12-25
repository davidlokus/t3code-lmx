// oxlint-disable effecttsgo/node-builtin-import -- UTF-8 byte-offset backward paging requires node:fs/promises FileHandle.read.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type {
  AutoswarmNormalizedEvent,
  AutoswarmObserverWarning,
  AutoswarmStreamPage,
} from "@t3tools/contracts/autoswarm";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { createAutoswarmLensPageState, normalizeAutoswarmLine } from "./lens.ts";
import { checkRegularFileSafe } from "./paths.ts";

class StreamReadError extends Schema.TaggedError<StreamReadError>()("StreamReadError", {
  message: Schema.String,
}) {}

const PAGE_BYTES = 524_288;
const DEFAULT_PAGE_LINES = 400;
const MAX_PAGE_LINES = 1000;
const OVERSIZED_BACKSCAN_STEP_BYTES = 262_144;
const MAX_OVERSIZED_BACKSCAN_BYTES = 4 * 1024 * 1024;

export interface AutoswarmStreamReadResult {
  readonly page: AutoswarmStreamPage;
  readonly warnings: ReadonlyArray<AutoswarmObserverWarning>;
}

const emptyUnavailablePage: AutoswarmStreamPage = {
  available: false,
  source: "none",
  events: [],
  before: 0,
  end: 0,
  size: 0,
  captureTruncated: false,
  oversizedLinesSkipped: 0,
  replayedBoundaryHit: false,
};

async function readByteRange(
  handle: NodeFSP.FileHandle,
  start: number,
  length: number,
): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buffer = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const { bytesRead } = await handle.read(buffer, total, length - total, start + total);
    if (bytesRead <= 0) break;
    total += bytesRead;
  }
  return total === length ? buffer : buffer.subarray(0, total);
}

async function scanBackwardForNewline(
  handle: NodeFSP.FileHandle,
  fromOffset: number,
  maxBackscanBytes: number,
): Promise<{ readonly offset: number; readonly capped: boolean }> {
  let cursor = fromOffset;
  let scanned = 0;
  while (cursor > 0 && scanned < maxBackscanBytes) {
    const step = Math.min(OVERSIZED_BACKSCAN_STEP_BYTES, cursor, maxBackscanBytes - scanned);
    const readStart = cursor - step;
    const chunk = await readByteRange(handle, readStart, step);
    const nl = chunk.lastIndexOf(0x0a);
    if (nl >= 0) {
      return { offset: readStart + nl + 1, capped: false };
    }
    cursor = readStart;
    scanned += step;
  }
  return { offset: cursor, capped: cursor > 0 };
}

interface RawLineSlice {
  readonly offset: number;
  readonly byteLength: number;
  readonly text: string;
}

function splitCompleteLines(chunk: Buffer, baseOffset: number): ReadonlyArray<RawLineSlice> {
  const lines: RawLineSlice[] = [];
  let lineStart = 0;
  while (lineStart < chunk.length) {
    const nl = chunk.indexOf(0x0a, lineStart);
    if (nl < 0) break;
    const lineBytes = chunk.subarray(lineStart, nl);
    const stripped =
      lineBytes.length > 0 && lineBytes[lineBytes.length - 1] === 0x0d
        ? lineBytes.subarray(0, lineBytes.length - 1)
        : lineBytes;
    const byteLength = nl - lineStart + 1;
    lines.push({
      offset: baseOffset + lineStart,
      byteLength,
      text: stripped.toString("utf8"),
    });
    lineStart = nl + 1;
  }
  return lines;
}

function parseAutoswarmMarker(line: string): Record<string, unknown> | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{") || !trimmed.includes('"autoswarm"')) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as { readonly autoswarm?: unknown }).autoswarm === "string"
    ) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Non-JSON lines fall through to normal lens handling.
  }
  return undefined;
}

export const readAutoswarmStreamPage = Effect.fn("AutoswarmObserver.readStreamPage")(
  function* (input: {
    readonly callDir: string;
    readonly callId: string;
    readonly canonicalHome: string;
    readonly platform: NodeJS.Platform;
    readonly provider: string;
    readonly nativeSessionId: string | null;
    readonly hasResult: boolean;
    readonly before?: number;
    readonly maxLines?: number;
    readonly includeRaw: boolean;
  }): Effect.fn.Return<AutoswarmStreamReadResult> {
    const warnings: AutoswarmObserverWarning[] = [];
    const eventsPath = NodePath.join(input.callDir, "events.jsonl");
    const livePath = NodePath.join(input.callDir, "live.jsonl");

    let selectedSource: "events" | "live" | "none" = "none";
    let selectedPath = "";
    let fileSize = 0;

    const eventsCheck = yield* checkRegularFileSafe(
      eventsPath,
      input.canonicalHome,
      input.platform,
    );
    if (eventsCheck.status === "ok") {
      selectedSource = "events";
      selectedPath = eventsCheck.canonicalPath;
      fileSize = eventsCheck.size;
    } else {
      if (eventsCheck.status === "symlink") {
        warnings.push({
          code: "symlink_skipped",
          message: "Skipped symbolic link for events.jsonl.",
          target: input.callId,
        });
      }
      if (!input.hasResult) {
        const liveCheck = yield* checkRegularFileSafe(
          livePath,
          input.canonicalHome,
          input.platform,
        );
        if (liveCheck.status === "ok") {
          selectedSource = "live";
          selectedPath = liveCheck.canonicalPath;
          fileSize = liveCheck.size;
        } else if (liveCheck.status === "symlink") {
          warnings.push({
            code: "symlink_skipped",
            message: "Skipped symbolic link for live.jsonl.",
            target: input.callId,
          });
        }
      }
    }

    if (selectedSource === "none") {
      return { page: emptyUnavailablePage, warnings };
    }

    const maxLines = Math.min(MAX_PAGE_LINES, Math.max(1, input.maxLines ?? DEFAULT_PAGE_LINES));
    const requestedEnd =
      input.before !== undefined
        ? Math.min(fileSize, Math.max(0, Math.floor(input.before)))
        : fileSize;

    if (requestedEnd === 0) {
      return {
        page: {
          available: true,
          source: selectedSource,
          events: [],
          before: 0,
          end: 0,
          size: fileSize,
          captureTruncated: false,
          oversizedLinesSkipped: 0,
          replayedBoundaryHit: false,
        },
        warnings,
      };
    }

    const pageResult = yield* Effect.tryPromise({
      try: async (): Promise<AutoswarmStreamReadResult> => {
        const handle = await NodeFSP.open(selectedPath, "r");
        try {
          const readStart = Math.max(0, requestedEnd - PAGE_BYTES);
          const rawChunk = await readByteRange(handle, readStart, requestedEnd - readStart);

          // Trim any trailing partial UTF-8/JSON line that does not yet terminate with 0x0a.
          const lastNl = rawChunk.lastIndexOf(0x0a);
          if (lastNl < 0) {
            if (readStart === 0) {
              return {
                page: {
                  available: true,
                  source: selectedSource,
                  events: [],
                  before: 0,
                  end: 0,
                  size: fileSize,
                  captureTruncated: false,
                  oversizedLinesSkipped: 0,
                  replayedBoundaryHit: false,
                },
                warnings,
              };
            }
            // Entire window sits inside a > PAGE_BYTES line; scan backward to make guaranteed progress.
            const backscan = await scanBackwardForNewline(
              handle,
              readStart,
              MAX_OVERSIZED_BACKSCAN_BYTES,
            );
            const skippedBytes = requestedEnd - backscan.offset;
            const notice: AutoswarmNormalizedEvent = {
              seq: `${backscan.offset}:0`,
              kind: "notice",
              text: backscan.capped
                ? `Skipped oversized stream segment (${skippedBytes} bytes, 4 MiB backscan limit).`
                : `Skipped oversized stream line (${skippedBytes} bytes).`,
              truncated: true,
              limitBytes: PAGE_BYTES,
            };
            warnings.push({
              code: "oversized_line_skipped",
              message: notice.text ?? "Skipped oversized stream line.",
              target: input.callId,
            });
            return {
              page: {
                available: true,
                source: selectedSource,
                events: [notice],
                before: backscan.offset,
                end: requestedEnd,
                size: fileSize,
                captureTruncated: false,
                oversizedLinesSkipped: 1,
                replayedBoundaryHit: false,
              },
              warnings,
            };
          }

          let chunk = rawChunk.subarray(0, lastNl + 1);
          let effectiveStart = readStart;
          const effectiveEnd = readStart + lastNl + 1;

          if (readStart > 0) {
            const firstNl = chunk.indexOf(0x0a);
            if (firstNl < 0 || firstNl + 1 >= chunk.length) {
              // Only the terminating newline of a single oversized line fell inside [readStart, effectiveEnd).
              const backscan = await scanBackwardForNewline(
                handle,
                readStart,
                MAX_OVERSIZED_BACKSCAN_BYTES,
              );
              const skippedBytes = effectiveEnd - backscan.offset;
              const notice: AutoswarmNormalizedEvent = {
                seq: `${backscan.offset}:0`,
                kind: "notice",
                text: backscan.capped
                  ? `Skipped oversized stream segment (${skippedBytes} bytes, 4 MiB backscan limit).`
                  : `Skipped oversized stream line (${skippedBytes} bytes).`,
                truncated: true,
                limitBytes: PAGE_BYTES,
              };
              warnings.push({
                code: "oversized_line_skipped",
                message: notice.text ?? "Skipped oversized stream line.",
                target: input.callId,
              });
              return {
                page: {
                  available: true,
                  source: selectedSource,
                  events: [notice],
                  before: backscan.offset,
                  end: effectiveEnd,
                  size: fileSize,
                  captureTruncated: false,
                  oversizedLinesSkipped: 1,
                  replayedBoundaryHit: false,
                },
                warnings,
              };
            }
            effectiveStart = readStart + firstNl + 1;
            chunk = chunk.subarray(firstNl + 1);
          }

          const allLines = splitCompleteLines(chunk, effectiveStart);
          let slicedLines = allLines;
          if (allLines.length > maxLines) {
            const dropCount = allLines.length - maxLines;
            slicedLines = allLines.slice(dropCount);
            const firstKept = slicedLines[0];
            if (firstKept !== undefined) {
              effectiveStart = firstKept.offset;
            }
          }

          const lensState = createAutoswarmLensPageState();
          const events: AutoswarmNormalizedEvent[] = [];
          let captureTruncated = false;
          let replayedBoundaryHit = false;
          let cursorEnd = effectiveStart;

          for (const line of slicedLines) {
            cursorEnd = line.offset + line.byteLength;
            const marker = parseAutoswarmMarker(line.text);
            if (marker !== undefined) {
              const mark = marker["autoswarm"];
              if (mark === "prompt") {
                events.length = 0;
                captureTruncated = false;
                replayedBoundaryHit = true;
              } else if (mark === "capture_truncated") {
                captureTruncated = true;
                const rawLimit = marker["limit_bytes"];
                const limitBytes =
                  typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit >= 0
                    ? Math.floor(rawLimit)
                    : undefined;
                events.push({
                  seq: `${line.offset}:0`,
                  kind: "notice",
                  text:
                    limitBytes !== undefined
                      ? `Event capture reached the ${Math.round(limitBytes / (1024 * 1024))} MiB limit.`
                      : "Event capture limit reached.",
                  truncated: true,
                  ...(limitBytes === undefined ? {} : { limitBytes }),
                });
                warnings.push({
                  code: "capture_truncated",
                  message: "Call event stream reached AutoSwarm capture limit.",
                  target: input.callId,
                });
              }
              continue;
            }

            const normalized = normalizeAutoswarmLine({
              provider: input.provider,
              rawLine: line.text,
              cursor: line.offset,
              state: lensState,
              includeRaw: input.includeRaw,
              nativeSessionId: input.nativeSessionId,
            });
            for (const event of normalized) {
              events.push(event);
            }
          }

          return {
            page: {
              available: true,
              source: selectedSource,
              events,
              before: replayedBoundaryHit ? 0 : effectiveStart,
              end: cursorEnd,
              size: fileSize,
              captureTruncated,
              oversizedLinesSkipped: 0,
              replayedBoundaryHit,
            },
            warnings,
          };
        } finally {
          await handle.close().catch(() => undefined);
        }
      },
      catch: (error) =>
        new StreamReadError({
          message: error instanceof Error ? error.message : String(error),
        }),
    }).pipe(Effect.result);

    if (pageResult._tag === "Failure") {
      return { page: emptyUnavailablePage, warnings };
    }

    return pageResult.success;
  },
);
