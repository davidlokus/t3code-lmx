import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import { threadKey } from "./entities.ts";

export type ThreadHistoryLoadEarlierResult =
  | { readonly _tag: "loaded" }
  | { readonly _tag: "noop" }
  | { readonly _tag: "busy" }
  | { readonly _tag: "error"; readonly message: string };

/** How a load may leave or fill a gap in the timeline. Only a client that draws gaps asks. */
export type ThreadHistoryRangeRequest = {
  /** Load back to the first page of the thread. */
  readonly throughStart?: boolean;
  /** With a target: take the page around it when it is far back, leaving a gap. */
  readonly detach?: boolean;
  /** Load the newest unloaded rows of the gap before this row. */
  readonly gapSeamItemId?: string;
  /** With a target: narrow loaded deferred-turn expansion to this run when known. */
  readonly runId?: RunId | null;
};

export type ThreadHistoryHandler = {
  readonly loadEarlier: (
    throughEntryId?: string,
    workAnchorId?: string,
    range?: ThreadHistoryRangeRequest,
  ) => Effect.Effect<ThreadHistoryLoadEarlierResult>;
  readonly reconcilePendingWork: () => Effect.Effect<void>;
  readonly wakeMissingThread?: () => Effect.Effect<void>; // fork:
};

export type ThreadHistoryRegistration = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly handler: ThreadHistoryHandler;
};

export class ThreadHistoryController extends Context.Service<
  ThreadHistoryController,
  {
    readonly register: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
      handler: ThreadHistoryHandler,
    ) => Effect.Effect<ThreadHistoryRegistration>;
    readonly unregister: (registration: ThreadHistoryRegistration) => Effect.Effect<void>;
    readonly loadEarlier: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
      throughEntryId?: string,
      workAnchorId?: string,
      range?: ThreadHistoryRangeRequest,
    ) => Effect.Effect<ThreadHistoryLoadEarlierResult>;
    readonly reconcilePendingWork: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<void>;
    // fork: wake mounted thread detail streams parked in missing-thread backoff once the thread exists.
    readonly wakeMissingThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<void>;
    readonly wakeMissingThreads: (
      environmentId: EnvironmentId,
      threadIds: ReadonlySet<ThreadId>,
    ) => Effect.Effect<void>;
  }
>()("@t3tools/client-runtime/state/threadHistoryController") {}

export const layer: Layer.Layer<ThreadHistoryController> = Layer.effect(
  ThreadHistoryController,
  Effect.gen(function* () {
    const handlers = yield* Ref.make(new Map<string, ThreadHistoryRegistration>());
    return ThreadHistoryController.of({
      register: Effect.fn("ThreadHistoryController.register")(
        function (environmentId, threadId, handler) {
          const registration: ThreadHistoryRegistration = {
            environmentId,
            threadId,
            handler,
          };
          return Ref.update(handlers, (current) => {
            const next = new Map(current);
            next.set(threadKey({ environmentId, threadId }), registration);
            return next;
          }).pipe(Effect.as(registration));
        },
      ),
      unregister: Effect.fn("ThreadHistoryController.unregister")(function (registration) {
        return Ref.update(handlers, (current) => {
          const key = threadKey({
            environmentId: registration.environmentId,
            threadId: registration.threadId,
          });
          // Only remove when this registration still owns the slot. An older
          // fiber finalizer must not delete a newer handler for the same key.
          if (current.get(key)?.handler !== registration.handler) {
            return current;
          }
          const next = new Map(current);
          next.delete(key);
          return next;
        });
      }),
      loadEarlier: Effect.fn("ThreadHistoryController.loadEarlier")(
        function (environmentId, threadId, throughEntryId, workAnchorId, range) {
          return Ref.get(handlers).pipe(
            Effect.flatMap((current) => {
              const registration = current.get(threadKey({ environmentId, threadId }));
              if (registration === undefined) {
                return Effect.succeed({ _tag: "noop" } satisfies ThreadHistoryLoadEarlierResult);
              }
              return registration.handler.loadEarlier(throughEntryId, workAnchorId, range);
            }),
          );
        },
      ),
      reconcilePendingWork: Effect.fn("ThreadHistoryController.reconcilePendingWork")(
        function (environmentId, threadId) {
          return Ref.get(handlers).pipe(
            Effect.flatMap(
              (current) =>
                current
                  .get(threadKey({ environmentId, threadId }))
                  ?.handler.reconcilePendingWork() ?? Effect.void,
            ),
          );
        },
      ),
      wakeMissingThread: Effect.fn("ThreadHistoryController.wakeMissingThread")(
        function (environmentId, threadId) {
          return Ref.get(handlers).pipe(
            Effect.flatMap(
              (current) =>
                current
                  .get(threadKey({ environmentId, threadId }))
                  ?.handler.wakeMissingThread?.() ?? Effect.void,
            ),
          );
        },
      ),
      wakeMissingThreads: Effect.fn("ThreadHistoryController.wakeMissingThreads")(
        function (environmentId, threadIds) {
          return Ref.get(handlers).pipe(
            Effect.flatMap((current) => {
              if (current.size === 0 || threadIds.size === 0) return Effect.void;
              const wakes: Array<Effect.Effect<void>> = [];
              for (const registration of current.values()) {
                if (
                  registration.environmentId === environmentId &&
                  threadIds.has(registration.threadId) &&
                  registration.handler.wakeMissingThread !== undefined
                ) {
                  wakes.push(registration.handler.wakeMissingThread());
                }
              }
              return wakes.length === 0
                ? Effect.void
                : Effect.forEach(wakes, (wake) => wake, { discard: true });
            }),
          );
        },
      ),
    });
  }),
);
