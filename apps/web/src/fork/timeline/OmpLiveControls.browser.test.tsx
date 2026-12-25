import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OmpBtwRecord,
  OmpGetBtwHistoryResult,
  OmpGetCapabilitiesResult,
  OmpGetGoalResult,
  OmpGoal,
} from "@t3tools/contracts/ompLiveControls";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { render } from "../../../test/render";
import { OmpBtwControl } from "./OmpBtwControl";
import { OmpGoalStrip } from "./OmpGoalStrip";

vi.mock("../../state/session", { spy: true });

/** The write commands are plain `{ label, run }` objects, so they are swapped rather than spied. */
const mutableServerEnvironment = serverEnvironment as unknown as Record<string, unknown>;

// The strip packs fixed siblings around a truncating objective, so it needs a real width.
async function wideViewport() {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1400, 900);
  return { [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height) };
}

const ENV_ID = EnvironmentId.make("env-omp-live");
const THREAD_ID = ThreadId.make("thread-omp-live");

const CAPABILITIES: OmpGetCapabilitiesResult = {
  available: true,
  capabilities: {
    subagentMessages: true,
    steerSubagent: true,
    cancelSubagent: true,
    setTodos: true,
    goal: true,
    btw: true,
  },
};

function goal(overrides: Partial<OmpGoal> = {}): OmpGoal {
  return {
    id: "goal-1",
    objective: "Ship the live controls",
    status: "active",
    tokenBudget: 1_000,
    tokensUsed: 800,
    timeUsedSeconds: 192,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function record(overrides: Partial<OmpBtwRecord> = {}): OmpBtwRecord {
  return {
    id: "btw-1",
    question: "Why is the build slow?",
    answer: "Cold cache.",
    status: "complete",
    createdAt: 0,
    updatedAt: 0,
    leafId: null,
    ...overrides,
  };
}

function resultAtom<A>(value: A) {
  return Atom.make(AsyncResult.success(value)).pipe(Atom.keepAlive);
}

function fakeCommand(calls: unknown[], value: unknown) {
  return {
    label: "omp-live-controls-test",
    run: (_registry: unknown, input: unknown) => {
      calls.push(input);
      return Effect.succeed(value);
    },
  };
}

function setup(input: {
  readonly canOperate: boolean;
  readonly capabilities?: OmpGetCapabilitiesResult;
  readonly goal?: OmpGetGoalResult;
  readonly btw?: OmpGetBtwHistoryResult;
}) {
  const setGoalCalls: unknown[] = [];
  const askCalls: unknown[] = [];
  const cancelCalls: unknown[] = [];
  const originals = {
    ompSetGoal: mutableServerEnvironment.ompSetGoal,
    ompAskBtw: mutableServerEnvironment.ompAskBtw,
    ompCancelBtw: mutableServerEnvironment.ompCancelBtw,
  };
  mutableServerEnvironment.ompSetGoal = fakeCommand(setGoalCalls, {
    ok: true,
    goal: goal(),
    state: null,
  });
  mutableServerEnvironment.ompAskBtw = fakeCommand(askCalls, { ok: true, record: record() });
  mutableServerEnvironment.ompCancelBtw = fakeCommand(cancelCalls, { ok: true, cancelled: true });
  vi.mocked(useEnvironmentScope).mockReturnValue(input.canOperate);
  const capabilitySpy = vi
    .spyOn(serverEnvironment, "ompCapabilities")
    .mockReturnValue(resultAtom(input.capabilities ?? CAPABILITIES) as never);
  const goalSpy = vi
    .spyOn(serverEnvironment, "ompGoal")
    .mockReturnValue(
      resultAtom(input.goal ?? { available: true, goal: goal(), state: null }) as never,
    );
  const btwSpy = vi
    .spyOn(serverEnvironment, "ompBtwHistory")
    .mockReturnValue(resultAtom(input.btw ?? { available: true, records: [record()] }) as never);
  return {
    setGoalCalls,
    askCalls,
    cancelCalls,
    [Symbol.dispose]: () => {
      capabilitySpy.mockRestore();
      goalSpy.mockRestore();
      btwSpy.mockRestore();
      mutableServerEnvironment.ompSetGoal = originals.ompSetGoal;
      mutableServerEnvironment.ompAskBtw = originals.ompAskBtw;
      mutableServerEnvironment.ompCancelBtw = originals.ompCancelBtw;
      vi.mocked(useEnvironmentScope).mockReset();
    },
  };
}

describe("OmpGoalStrip", () => {
  it("shows the status, objective, budget bar, elapsed time, and Pause and Drop", async () => {
    await using _viewport = await wideViewport();
    using _env = setup({ canOperate: true });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OmpGoalStrip environmentId={ENV_ID} threadId={THREAD_ID} isOmpThread />
      </AppAtomRegistryProvider>,
    );

    const strip = screen.getByTestId("omp-goal-strip");
    await expect.element(strip.getByText("Active")).toBeVisible();
    await expect.element(strip.getByText("Ship the live controls")).toBeVisible();
    await expect.element(strip.getByText("800 / 1k")).toBeVisible();
    await expect.element(strip.getByText("3m 12s")).toBeVisible();
    await expect
      .element(strip.getByRole("progressbar", { name: "Goal token budget" }))
      .toHaveAttribute("aria-valuenow", "80");
    await expect.element(strip.getByRole("button", { name: "Pause" })).toBeVisible();
    await expect.element(strip.getByRole("button", { name: "Drop" })).toBeVisible();
    await expect.element(strip.getByRole("button", { name: "Resume" })).not.toBeInTheDocument();
  });

  it("offers Resume instead of Pause for a paused goal and writes the op back", async () => {
    await using _viewport = await wideViewport();
    using env = setup({
      canOperate: true,
      goal: { available: true, goal: goal({ status: "paused" }), state: null },
    });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OmpGoalStrip environmentId={ENV_ID} threadId={THREAD_ID} isOmpThread />
      </AppAtomRegistryProvider>,
    );

    const strip = screen.getByTestId("omp-goal-strip");
    await expect.element(strip.getByText("Paused")).toBeVisible();
    await expect.element(strip.getByRole("button", { name: "Pause" })).not.toBeInTheDocument();
    await strip.getByRole("button", { name: "Resume" }).click();
    await vi.waitFor(() => {
      expect(env.setGoalCalls).toEqual([
        { environmentId: ENV_ID, input: { threadId: THREAD_ID, op: "resume" } },
      ]);
    });
  });

  it("hides every write control from a read-only viewer but keeps the strip", async () => {
    await using _viewport = await wideViewport();
    using _env = setup({ canOperate: false });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OmpGoalStrip environmentId={ENV_ID} threadId={THREAD_ID} isOmpThread />
      </AppAtomRegistryProvider>,
    );

    const strip = screen.getByTestId("omp-goal-strip");
    await expect.element(strip.getByText("Ship the live controls")).toBeVisible();
    await expect.element(strip.getByRole("button", { name: "Pause" })).not.toBeInTheDocument();
    await expect.element(strip.getByRole("button", { name: "Drop" })).not.toBeInTheDocument();
    await expect.element(strip.getByRole("button", { name: "Refresh goal" })).toBeVisible();
  });

  it("omits the budget bar when the goal runs without one", async () => {
    await using _viewport = await wideViewport();
    const { tokenBudget: _tokenBudget, ...goalWithoutBudget } = goal();
    using _env = setup({
      canOperate: true,
      goal: { available: true, goal: goalWithoutBudget, state: null },
    });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OmpGoalStrip environmentId={ENV_ID} threadId={THREAD_ID} isOmpThread />
      </AppAtomRegistryProvider>,
    );

    await expect
      .element(screen.getByRole("progressbar", { name: "Goal token budget" }))
      .not.toBeInTheDocument();
  });

  it("renders nothing and asks nothing for a non-omp thread", async () => {
    await using _viewport = await wideViewport();
    using _env = setup({ canOperate: true });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OmpGoalStrip environmentId={ENV_ID} threadId={THREAD_ID} isOmpThread={false} />
      </AppAtomRegistryProvider>,
    );

    await expect.element(screen.getByTestId("omp-goal-strip")).not.toBeInTheDocument();
    expect(serverEnvironment.ompCapabilities).not.toHaveBeenCalled();
    expect(serverEnvironment.ompGoal).not.toHaveBeenCalled();
  });

  it("renders nothing when the server reports no live omp session", async () => {
    await using _viewport = await wideViewport();
    using _env = setup({
      canOperate: true,
      capabilities: {
        available: false,
        capabilities: {
          subagentMessages: false,
          steerSubagent: false,
          cancelSubagent: false,
          setTodos: false,
          goal: false,
          btw: false,
        },
      },
    });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OmpGoalStrip environmentId={ENV_ID} threadId={THREAD_ID} isOmpThread />
      </AppAtomRegistryProvider>,
    );

    await expect.element(screen.getByTestId("omp-goal-strip")).not.toBeInTheDocument();
  });
});

describe("OmpBtwControl", () => {
  it("opens a single popover with the history, copies an answer, and asks a follow-up", async () => {
    await using _viewport = await wideViewport();
    using env = setup({
      canOperate: true,
      btw: {
        available: true,
        records: [
          record({
            followUps: [
              {
                question: "And the tests?",
                answer: "Also cold.",
                status: "complete",
                createdAt: 1,
                updatedAt: 2,
              },
            ],
          }),
        ],
      },
    });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OmpBtwControl environmentId={ENV_ID} threadId={THREAD_ID} isOmpThread />
      </AppAtomRegistryProvider>,
    );

    expect(serverEnvironment.ompBtwHistory).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("omp-btw-trigger"));
    const panel = page.getByRole("heading", { name: "Side questions" });
    await expect.element(panel).toBeVisible();
    await expect.element(page.getByText("Why is the build slow?")).toBeVisible();
    await expect.element(page.getByText("Cold cache.")).toBeVisible();
    await expect.element(page.getByText("And the tests?")).toBeVisible();
    await expect.element(page.getByText("Follow-up")).toBeVisible();
    // One popover only: a nested popover would add a second dialog surface.
    expect(document.querySelectorAll('[data-slot="popover-popup"]')).toHaveLength(1);

    using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await userEvent.click(page.getByRole("button", { name: "Copy answer" }).first());
    await expect.element(page.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(clipboard).toHaveBeenCalledWith("Cold cache.");

    await userEvent.click(page.getByRole("button", { name: "Follow up" }));
    await expect.element(page.getByText(/Following up on:/)).toBeVisible();
    await userEvent.fill(
      page.getByRole("textbox", { name: "Ask a side question" }),
      "Which cache?",
    );
    await userEvent.click(page.getByRole("button", { name: "Ask" }));
    await vi.waitFor(() => {
      expect(env.askCalls).toEqual([
        {
          environmentId: ENV_ID,
          input: { threadId: THREAD_ID, question: "Which cache?", recordId: "btw-1" },
        },
      ]);
    });
  });

  it("cancels the running question and hides the form from a read-only viewer", async () => {
    await using _viewport = await wideViewport();
    using env = setup({
      canOperate: true,
      btw: {
        available: true,
        records: [record({ id: "btw-2", answer: "", status: "running" })],
      },
    });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OmpBtwControl environmentId={ENV_ID} threadId={THREAD_ID} isOmpThread />
      </AppAtomRegistryProvider>,
    );

    await userEvent.click(screen.getByTestId("omp-btw-trigger"));
    await expect.element(page.getByText("Running")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Cancel question" }));
    await vi.waitFor(() => {
      expect(env.cancelCalls).toEqual([
        { environmentId: ENV_ID, input: { threadId: THREAD_ID, recordId: "btw-2" } },
      ]);
    });
  });

  it("shows history but no ask form or cancel to a read-only viewer", async () => {
    await using _viewport = await wideViewport();
    using _env = setup({
      canOperate: false,
      btw: {
        available: true,
        records: [record({ id: "btw-3", answer: "", status: "running" })],
      },
    });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OmpBtwControl environmentId={ENV_ID} threadId={THREAD_ID} isOmpThread />
      </AppAtomRegistryProvider>,
    );

    await userEvent.click(screen.getByTestId("omp-btw-trigger"));
    await expect.element(page.getByText("Why is the build slow?")).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Ask a side question" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Follow up" })).not.toBeInTheDocument();
  });

  it("renders nothing and asks nothing for a non-omp thread", async () => {
    await using _viewport = await wideViewport();
    using _env = setup({ canOperate: true });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OmpBtwControl environmentId={ENV_ID} threadId={THREAD_ID} isOmpThread={false} />
      </AppAtomRegistryProvider>,
    );

    await expect.element(screen.getByTestId("omp-btw-trigger")).not.toBeInTheDocument();
    expect(serverEnvironment.ompCapabilities).not.toHaveBeenCalled();
  });

  it("renders nothing without a server thread, as on a draft route", async () => {
    await using _viewport = await wideViewport();
    using _env = setup({ canOperate: true });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OmpBtwControl environmentId={ENV_ID} threadId={null} isOmpThread />
      </AppAtomRegistryProvider>,
    );

    await expect.element(screen.getByTestId("omp-btw-trigger")).not.toBeInTheDocument();
    expect(serverEnvironment.ompCapabilities).not.toHaveBeenCalled();
  });
});
