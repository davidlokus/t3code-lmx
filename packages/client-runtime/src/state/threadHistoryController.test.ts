import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as ThreadHistoryController from "./threadHistoryController.ts";

const ENV = "env-history" as EnvironmentId;
const THREAD = "thread-history" as ThreadId;

function handler(
  tag: string,
): ThreadHistoryController.ThreadHistoryHandler & { readonly tag: string; readonly calls: number } {
  const state = { tag, calls: 0 };
  return {
    get tag() {
      return state.tag;
    },
    get calls() {
      return state.calls;
    },
    loadEarlier: () => {
      state.calls += 1;
      return Effect.succeed({
        _tag: "loaded",
      } satisfies ThreadHistoryController.ThreadHistoryLoadEarlierResult);
    },
    reconcilePendingWork: () => Effect.void,
  };
}

describe("ThreadHistoryController", () => {
  it.effect("does not let an older finalizer delete a newer registration", () =>
    Effect.gen(function* () {
      const controller = yield* ThreadHistoryController.ThreadHistoryController;
      const older = handler("older");
      const newer = handler("newer");

      const olderRegistration = yield* controller.register(ENV, THREAD, older);
      const newerRegistration = yield* controller.register(ENV, THREAD, newer);

      yield* controller.unregister(olderRegistration);

      const result = yield* controller.loadEarlier(ENV, THREAD);
      expect(result).toEqual({ _tag: "loaded" });
      expect(newer.calls).toBe(1);
      expect(older.calls).toBe(0);

      yield* controller.unregister(newerRegistration);
      expect(yield* controller.loadEarlier(ENV, THREAD)).toEqual({ _tag: "noop" });
    }).pipe(Effect.provide(ThreadHistoryController.layer)),
  );

  it.effect(
    "wakes only matching mounted handlers via wakeMissingThread and wakeMissingThreads",
    () =>
      Effect.gen(function* () {
        const controller = yield* ThreadHistoryController.ThreadHistoryController;
        const otherEnv = "env-other" as EnvironmentId;
        const otherThread = "thread-other" as ThreadId;
        const woken: Array<string> = [];
        const makeWakeHandler = (label: string): ThreadHistoryController.ThreadHistoryHandler => ({
          ...handler(label),
          wakeMissingThread: () =>
            Effect.sync(() => {
              woken.push(label);
            }),
        });

        yield* controller.register(ENV, THREAD, makeWakeHandler("target"));
        yield* controller.register(ENV, otherThread, makeWakeHandler("sibling"));
        yield* controller.register(otherEnv, THREAD, makeWakeHandler("other-env"));

        yield* controller.wakeMissingThread(ENV, THREAD);
        expect(woken).toEqual(["target"]);

        yield* controller.wakeMissingThreads(ENV, new Set([THREAD, otherThread]));
        expect(woken).toEqual(["target", "target", "sibling"]);
      }).pipe(Effect.provide(ThreadHistoryController.layer)),
  );
});
