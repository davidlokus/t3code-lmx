import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";

import { act, render } from "../../../test/render";
import { useClientSettings } from "../../hooks/useSettings";
import Sidebar from "../../components/Sidebar";
import { useComposerDraftStore } from "../../composerDraftStore";
import { SidebarChromeHeader } from "../../components/sidebar/SidebarChrome";
import { SidebarProvider } from "../../components/ui/sidebar";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { readLocalApi } from "../../localApi";
import type { LocalApi } from "@t3tools/contracts/ipc";
import {
  readThreadShell,
  useProjects,
  useQuietThreadShells,
  useServerConfigEnvironmentIds,
  useThreadShell,
} from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { vcsEnvironment } from "../../state/vcs";
import { makeThreadFixture } from "../../test-fixtures";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { Project } from "../../types";
import { SIDEBAR_OPTIONS_STORAGE_KEY, useSidebarOptionsStore } from "./sidebarOptionsStore";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/session", { spy: true });
vi.mock("../../hooks/useSettings", { spy: true });
vi.mock("../../localApi", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../hooks/useNowMinute", { spy: true });
vi.mock("../../hooks/useThreadActions", { spy: true });
vi.mock("../../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../../components/sidebar/SidebarChrome", async (original) => {
  const actual = await original<typeof import("../../components/sidebar/SidebarChrome")>();
  return {
    ...actual,
    SidebarChromeFooter: () => null,
  };
});

function makeProject(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

const SETTLED_SHELF_EXPANDED_KEY = "t3code:sidebar:settled-expanded";

function mockSidebarData(input: {
  readonly projects: ReadonlyArray<Project>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly routeThread: EnvironmentThreadShell;
  readonly withServerConfig?: boolean;
}) {
  const routeThreadRef: ScopedThreadRef = {
    environmentId: input.routeThread.environmentId,
    threadId: input.routeThread.id,
  };
  const firstProject = input.projects[0]!;
  vi.mocked(useNowMinute).mockReturnValue("2026-01-05T00:05");
  vi.mocked(useProjects).mockReturnValue([...input.projects]);
  vi.mocked(useQuietThreadShells).mockReturnValue([...input.threads]);
  vi.mocked(useThreadShell).mockImplementation((ref) =>
    ref === null ? null : (input.threads.find((t) => t.id === ref.threadId) ?? null),
  );
  vi.mocked(readThreadShell).mockImplementation(
    (ref) => input.threads.find((t) => t.id === ref.threadId) ?? null,
  );
  vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId: firstProject.environmentId, projectId: firstProject.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef,
  });
  if (input.withServerConfig) {
    // Settling is offered only for environments with a server config.
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([firstProject.environmentId]));
  }
}

function resetSidebarOptions(stack: DisposableStack) {
  const reset = () => {
    useSidebarOptionsStore.getState().resetSidebarOptions();
    useSidebarOptionsStore.getState().setActivityOnly(false);
    window.localStorage.removeItem(SIDEBAR_OPTIONS_STORAGE_KEY);
  };
  reset();
  stack.defer(reset);
}

describe("T3 Lab sidebar redesign", () => {
  it("renders T3 Lab wordmark and accessible home link in SidebarChromeHeader", async () => {
    await using screen = await render(
      <SidebarProvider>
        <SidebarChromeHeader isElectron={false} />
      </SidebarProvider>,
    );
    const homeLink = screen.getByRole("link", { name: "T3 Lab home" });
    await expect.element(homeLink).toBeInTheDocument();
    await expect.element(homeLink).toHaveTextContent("Lab");
  });

  it("renders aligned status lane, smart metadata, deleted provider fallback, attention filter, and display options", async () => {
    using stack = new DisposableStack();
    stack.defer(() => {
      useSidebarOptionsStore.getState().resetSidebarOptions();
      useSidebarOptionsStore.getState().setActivityOnly(false);
      window.localStorage.removeItem(SIDEBAR_OPTIONS_STORAGE_KEY);
    });
    useSidebarOptionsStore.getState().resetSidebarOptions();
    useSidebarOptionsStore.getState().setActivityOnly(false);
    window.localStorage.removeItem(SIDEBAR_OPTIONS_STORAGE_KEY);

    const alpha = makeProject("alpha");
    const beta = makeProject("beta");

    const quietReadThread = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("thread-quiet"),
      projectId: alpha.id,
      title: "Quiet read task",
      branch: "feat/sidebar-lane",
      worktreePath: "/worktrees/sidebar-lane",
      interactionMode: "plan",
      runtimeMode: "full-access",
      modelSelection: {
        instanceId: ProviderInstanceId.make("omp_omp_3"),
        model: "claude-opus-4-6",
      },
      lastVisitedAt: "2026-01-05T00:00:00.000Z",
      updatedAt: "2026-01-04T00:00:00.000Z",
      latestRun: {
        runId: RunId.make("turn-quiet"),
        status: "completed",
        requestedAt: "2026-01-04T00:00:00.000Z",
        startedAt: "2026-01-04T00:00:00.000Z",
        completedAt: "2026-01-04T00:01:00.000Z",
        assistantMessageId: null,
      },
    });

    const approvalThread = makeThreadFixture({
      environmentId: beta.environmentId,
      id: ThreadId.make("thread-approval"),
      projectId: beta.id,
      title: "Needs approval task",
      branch: "fix/auth",
      runtimeMode: "approval-required",
      modelSelection: {
        instanceId: ProviderInstanceId.make("legacy_unknown_9"),
        model: "gpt-6.2-sol",
      },
      hasPendingApprovals: true,
      updatedAt: "2026-01-05T00:00:00.000Z",
    });

    const threads = [quietReadThread, approvalThread];
    const routeThreadRef: ScopedThreadRef = {
      environmentId: beta.environmentId,
      threadId: approvalThread.id,
    };

    vi.mocked(useNowMinute).mockReturnValue("2026-01-05T00:05");
    vi.mocked(useProjects).mockReturnValue([alpha, beta]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadShell).mockImplementation((ref) =>
      ref === null ? null : (threads.find((t) => t.id === ref.threadId) ?? null),
    );
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: alpha.environmentId, projectId: alpha.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    // Status lane, loud pill, branch, mode badges, compact model name, and monogram fallback
    await expect.element(screen.getByText("Quiet read task")).toBeInTheDocument();
    await expect.element(screen.getByText("Needs approval task")).toBeInTheDocument();
    await expect.element(screen.getByText("Approval")).toBeInTheDocument();
    await expect.element(screen.getByText("feat/sidebar-lane")).toBeInTheDocument();
    await expect.element(screen.getByText("Plan")).toBeInTheDocument();
    // Full access is quiet by default; the display options can bring the badge back.
    expect(screen.container.querySelector('[data-mode-badge="full"]')).toBeNull();
    await expect.element(screen.getByText("opus-4.6")).toBeInTheDocument();
    await expect.element(screen.getByText("6.2-sol", { exact: true })).toBeInTheDocument();
    await expect
      .element(screen.getByTestId("sidebar-provider-fallback-monogram"))
      .toHaveTextContent("LE");
    expect(
      screen.container.querySelectorAll('[data-slot="sidebar-status-lane"]').length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      screen.container.querySelectorAll('[data-slot="sidebar-row-meta"]').length,
    ).toBeGreaterThanOrEqual(2);

    // Attention filter isolates urgent thread and restores focus to bell on Show all
    const bell = screen.getByTestId("sidebar-attention-filter");
    await userEvent.click(bell);
    await expect.element(screen.getByTestId("sidebar-attention-banner")).toBeInTheDocument();
    await expect.element(screen.getByText("Needs approval task")).toBeInTheDocument();
    await expect.element(screen.getByText("Quiet read task")).not.toBeInTheDocument();
    expect(screen.container.querySelectorAll("[data-thread-item]")).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Show all" }));
    await expect.element(screen.getByText("Quiet read task")).toBeInTheDocument();
    await expect.element(bell).toHaveFocus();

    // Display options popover: compact single-line + status grouping persistence
    await userEvent.click(screen.getByTestId("sidebar-display-options-trigger"));
    await expect
      .element(screen.getByRole("button", { name: "Customize row layout…" }))
      .toBeInTheDocument();
    await userEvent.click(screen.getByText("Full access badge"));
    expect(useSidebarOptionsStore.getState().showFullAccessBadge).toBe(true);
    await expect
      .poll(() => screen.container.querySelectorAll('[data-mode-badge="full"]').length)
      .toBe(1);
    await userEvent.click(screen.getByText("Compact single line"));
    expect(useSidebarOptionsStore.getState().compactSingleLine).toBe(true);
    expect(
      screen.container.querySelectorAll(
        '[data-testid="sidebar-row-folder"] [data-slot="sidebar-row-meta"]',
      ),
    ).toHaveLength(0);

    await userEvent.click(screen.getByRole("button", { name: "Status" }));
    expect(useSidebarOptionsStore.getState()).toMatchObject({
      groupBy: "status",
      compactSingleLine: true,
    });
    expect(
      screen.container.querySelectorAll('[data-testid="sidebar-row-card"]').length,
    ).toBeGreaterThan(0);
    // Compact single-line also keeps status cards collapsed to one line with no second meta row
    expect(
      screen.container.querySelectorAll(
        '[data-testid="sidebar-row-card"] [data-slot="sidebar-row-meta"]',
      ),
    ).toHaveLength(0);

    const saved = JSON.parse(window.localStorage.getItem(SIDEBAR_OPTIONS_STORAGE_KEY) ?? "{}");
    expect(saved).toMatchObject({
      groupBy: "status",
      compactSingleLine: true,
      showFullAccessBadge: true,
    });
    expect("activityOnly" in saved).toBe(false);
  });

  it.each([
    { status: null, label: "hotfix-wt" },
    { status: { refName: null }, label: "hotfix-wt" },
    { status: { refName: null, isRepo: true }, label: "Detached HEAD" },
  ])("labels a worktree without a branch $label for git status $status", async (input) => {
    using stack = new DisposableStack();
    using _branch = vi
      .spyOn(vcsEnvironment, "branch")
      .mockReturnValue(
        Atom.make(
          input.status === null ? AsyncResult.initial(true) : AsyncResult.success(input.status),
        ),
      );
    stack.defer(() => {
      useSidebarOptionsStore.getState().resetSidebarOptions();
      window.localStorage.removeItem(SIDEBAR_OPTIONS_STORAGE_KEY);
    });
    useSidebarOptionsStore.getState().resetSidebarOptions();
    const proj = makeProject("detached");
    const detachedThread = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-detached"),
      projectId: proj.id,
      title: "Detached worktree task",
      branch: null,
      worktreePath: "/Users/dev/worktrees/hotfix-wt",
    });
    const routeThreadRef: ScopedThreadRef = {
      environmentId: proj.environmentId,
      threadId: detachedThread.id,
    };
    vi.mocked(useNowMinute).mockReturnValue("2026-01-05T00:05");
    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([detachedThread]);
    vi.mocked(useThreadShell).mockReturnValue(detachedThread);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText(input.label, { exact: true })).toBeInTheDocument();
    await expect.element(screen.getByTestId("thread-worktree-thread-detached")).toBeInTheDocument();
  });
  it("shows one draft mark per row and keeps settled drafts quiet with their project name", async () => {
    using stack = new DisposableStack();
    resetSidebarOptions(stack);
    const initialDrafts = useComposerDraftStore.getState();
    stack.defer(() => useComposerDraftStore.setState(initialDrafts, true));
    stack.defer(() => window.localStorage.removeItem(SETTLED_SHELF_EXPANDED_KEY));
    window.localStorage.removeItem(SETTLED_SHELF_EXPANDED_KEY);

    const alpha = makeProject("alpha");
    const routeThread = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("thread-route"),
      projectId: alpha.id,
      title: "Open task",
      updatedAt: "2026-01-05T00:00:00.000Z",
    });
    const activeDraftThread = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("thread-active-draft"),
      projectId: alpha.id,
      title: "Active draft task",
      updatedAt: "2026-01-04T00:00:00.000Z",
    });
    const settledDraftThread = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("thread-settled-draft"),
      projectId: alpha.id,
      title: "Settled draft task",
      settledOverride: "settled",
      settledAt: "2026-01-03T00:00:00.000Z",
      updatedAt: "2026-01-03T00:00:00.000Z",
    });
    mockSidebarData({
      projects: [alpha],
      threads: [routeThread, activeDraftThread, settledDraftThread],
      routeThread,
      withServerConfig: true,
    });
    for (const thread of [activeDraftThread, settledDraftThread]) {
      initialDrafts.setPrompt(scopeThreadRef(thread.environmentId, thread.id), "Unsent prompt");
    }

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Active draft task")).toBeInTheDocument();
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    await expect.element(screen.getByText("Settled draft task")).toBeInTheDocument();

    const rowOf = (title: string) =>
      screen
        .getByText(title, { exact: true })
        .element()
        .closest<HTMLElement>("[data-sidebar-row]")!;
    const folderRow = rowOf("Active draft task");
    const settledRow = rowOf("Settled draft task");
    expect(folderRow.dataset.testid).toBe("sidebar-row-folder");
    expect(settledRow.dataset.testid).toBe("sidebar-row-slim");
    for (const thread of [activeDraftThread, settledDraftThread]) {
      expect(
        screen.container.querySelectorAll(`[data-testid="sidebar-draft-indicator-${thread.id}"]`),
        thread.id,
      ).toHaveLength(1);
    }
    expect(folderRow.classList.contains("bg-warning/4")).toBe(true);
    expect(settledRow.classList.contains("bg-warning/4")).toBe(false);
    expect(settledRow.querySelector('[data-slot="sidebar-slim-project-name"]')?.textContent).toBe(
      "alpha",
    );
  });

  it("lifts a branch shared by local rows onto the folder header but keeps worktree branches", async () => {
    using stack = new DisposableStack();
    resetSidebarOptions(stack);
    const alpha = makeProject("alpha");
    const localThreads = [0, 1, 2].map((index) =>
      makeThreadFixture({
        environmentId: alpha.environmentId,
        id: ThreadId.make(`thread-local-${index}`),
        projectId: alpha.id,
        title: `Local task ${index}`,
        branch: "lmx-lab",
        updatedAt: `2026-01-0${4 - index}T00:00:00.000Z`,
      }),
    );
    const worktreeThread = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("thread-worktree"),
      projectId: alpha.id,
      title: "Worktree task",
      branch: "feat/foo",
      worktreePath: "/worktrees/foo",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    mockSidebarData({
      projects: [alpha],
      threads: [...localThreads, worktreeThread],
      routeThread: localThreads[0]!,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect
      .element(screen.getByTestId("sidebar-project-branch-badge"))
      .toHaveTextContent("lmx-lab");
    await expect.element(screen.getByText("feat/foo")).toBeInTheDocument();
    const rows = [...screen.container.querySelectorAll<HTMLElement>("[data-thread-item]")];
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => row.textContent?.includes("lmx-lab"))).toHaveLength(0);

    // Turning branches off also drops the folder's lifted branch.
    await act(() => useSidebarOptionsStore.getState().setOption("showBranch", false));
    await expect
      .element(screen.getByTestId("sidebar-project-branch-badge"))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("feat/foo")).not.toBeInTheDocument();
  });

  it("exposes hover pin and archive across folder, slim, and card views while guarding running and pinned rows", async () => {
    using stack = new DisposableStack();
    resetSidebarOptions(stack);
    stack.defer(() => window.localStorage.removeItem(SETTLED_SHELF_EXPANDED_KEY));
    stack.defer(() => {
      vi.mocked(useThreadActions).mockReset();
      vi.mocked(useEnvironmentScope).mockReset();
    });
    window.localStorage.removeItem(SETTLED_SHELF_EXPANDED_KEY);

    const alpha = makeProject("alpha");
    const routeThread = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("thread-open"),
      projectId: alpha.id,
      title: "Current open thread",
      updatedAt: "2026-01-05T00:00:00.000Z",
    });
    const idleThread = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("thread-idle"),
      projectId: alpha.id,
      title: "Idle folder task",
      updatedAt: "2026-01-04T00:00:00.000Z",
    });
    const pinnedThread = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("thread-pinned"),
      projectId: alpha.id,
      title: "Already pinned task",
      pinnedAt: "2026-01-04T00:00:00.000Z",
      updatedAt: "2026-01-03T00:00:00.000Z",
    });
    const runningThread = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("thread-running"),
      projectId: alpha.id,
      title: "Running task",
      updatedAt: "2026-01-05T00:04:00.000Z",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-active"),
        providerInstanceId: ProviderInstanceId.make("codex-default"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-01-05T00:04:00.000Z",
      },
    });
    const settledThread = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("thread-settled"),
      projectId: alpha.id,
      title: "Settled history task",
      settledOverride: "settled",
      settledAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });

    const actualThreadActionsModule = await vi.importActual<
      typeof import("../../hooks/useThreadActions")
    >("../../hooks/useThreadActions");
    const archiveThread = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    const pinThread = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.mocked(useThreadActions).mockImplementation(() => ({
      ...actualThreadActionsModule.useThreadActions(),
      archiveThread,
      pinThread,
    }));

    mockSidebarData({
      projects: [alpha],
      threads: [routeThread, idleThread, pinnedThread, runningThread, settledThread],
      routeThread,
      withServerConfig: true,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    const rowOf = (thread: EnvironmentThreadShell, testId?: string) => {
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      const selector = testId
        ? `[data-testid="${testId}"][data-sidebar-row="${key}"]`
        : `[data-sidebar-row="${key}"]`;
      return page.elementLocator(screen.container.querySelector<HTMLElement>(selector)!);
    };

    // Folder row: unpinned idle thread exposes both Pin and Archive without triggering row click
    const idleRow = rowOf(idleThread, "sidebar-row-folder");
    await expect.element(idleRow).toBeInTheDocument();
    await userEvent.hover(idleRow);
    const idlePinBtn = idleRow.getByRole("button", { name: "Pin thread", exact: true });
    const idleArchiveBtn = idleRow.getByRole("button", { name: "Archive thread", exact: true });
    await expect.element(idlePinBtn).toBeInTheDocument();
    await expect.element(idleArchiveBtn).toBeInTheDocument();

    await userEvent.click(idlePinBtn);
    expect(pinThread).toHaveBeenCalledExactlyOnceWith(
      scopeThreadRef(idleThread.environmentId, idleThread.id),
    );
    await userEvent.click(idleArchiveBtn);
    expect(archiveThread).toHaveBeenCalledTimes(1);
    expect(archiveThread.mock.calls[0]?.[0]).toEqual(
      scopeThreadRef(idleThread.environmentId, idleThread.id),
    );

    // Pinned row: keeps Unpin on pinIndicator and exposes Archive, with no duplicate Pin button
    const pinnedRow = rowOf(pinnedThread);
    await expect
      .element(pinnedRow.getByRole("button", { name: "Unpin thread", exact: true }))
      .toBeInTheDocument();
    await expect
      .element(pinnedRow.getByRole("button", { name: "Archive thread", exact: true }))
      .toBeInTheDocument();
    await expect
      .element(pinnedRow.getByRole("button", { name: "Pin thread", exact: true }))
      .not.toBeInTheDocument();

    // Running row: keeps Pin, hides Archive while runtime is active
    const runningRow = rowOf(runningThread, "sidebar-row-folder");
    await expect
      .element(runningRow.getByRole("button", { name: "Pin thread", exact: true }))
      .toBeInTheDocument();
    await expect
      .element(runningRow.getByRole("button", { name: "Archive thread", exact: true }))
      .not.toBeInTheDocument();

    // Slim row (Settled shelf): exposes both Pin and Archive
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const settledRow = rowOf(settledThread, "sidebar-row-slim");
    await expect.element(settledRow).toBeInTheDocument();
    await userEvent.hover(settledRow);
    await expect
      .element(settledRow.getByRole("button", { name: "Pin thread", exact: true }))
      .toBeInTheDocument();
    await userEvent.click(settledRow.getByRole("button", { name: "Archive thread", exact: true }));
    expect(archiveThread).toHaveBeenCalledTimes(2);
    expect(archiveThread.mock.calls[1]?.[0]).toEqual(
      scopeThreadRef(settledThread.environmentId, settledThread.id),
    );

    // Card row (Status grouping): exposes both Pin and Archive
    await act(() => useSidebarOptionsStore.getState().setGroupBy("status"));
    const idleCard = rowOf(idleThread, "sidebar-row-card");
    await expect.element(idleCard).toBeInTheDocument();
    await userEvent.hover(idleCard);
    await expect
      .element(idleCard.getByRole("button", { name: "Pin thread", exact: true }))
      .toBeInTheDocument();
    await userEvent.click(idleCard.getByRole("button", { name: "Archive thread", exact: true }));
    expect(archiveThread).toHaveBeenCalledTimes(3);
    expect(archiveThread.mock.calls[2]?.[0]).toEqual(
      scopeThreadRef(idleThread.environmentId, idleThread.id),
    );
  });

  it("respects confirmThreadArchive, read-only permissions, and zh locale labels for hover actions", async () => {
    using stack = new DisposableStack();
    resetSidebarOptions(stack);
    stack.defer(() => {
      vi.mocked(useThreadActions).mockReset();
      vi.mocked(useEnvironmentScope).mockReset();
      vi.mocked(useClientSettings).mockReset();
      vi.mocked(readLocalApi).mockReset();
    });

    const alpha = makeProject("alpha");
    const idleThread = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("thread-zh"),
      projectId: alpha.id,
      title: "中文测试会话",
      updatedAt: "2026-01-04T00:00:00.000Z",
    });

    const actualThreadActionsModule = await vi.importActual<
      typeof import("../../hooks/useThreadActions")
    >("../../hooks/useThreadActions");
    const actualSettingsModule =
      await vi.importActual<typeof import("../../hooks/useSettings")>("../../hooks/useSettings");
    const archiveThread = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.mocked(useClientSettings).mockImplementation(((
      selector?: (settings: ReturnType<typeof actualSettingsModule.useClientSettings>) => unknown,
    ) =>
      actualSettingsModule.useClientSettings((settings) => {
        const overridden = { ...settings, confirmThreadArchive: true };
        return selector ? selector(overridden) : overridden;
      })) as typeof useClientSettings);
    vi.mocked(readLocalApi).mockReturnValue({
      dialogs: { confirm },
    } as unknown as LocalApi);
    vi.mocked(useThreadActions).mockImplementation(() => ({
      ...actualThreadActionsModule.useThreadActions(),
      archiveThread,
    }));

    mockSidebarData({
      projects: [alpha],
      threads: [idleThread],
      routeThread: idleThread,
      withServerConfig: true,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { locale: "zh" },
    );

    const row = page.elementLocator(
      screen
        .getByText("中文测试会话", { exact: true })
        .element()
        .closest<HTMLElement>("[data-sidebar-row]")!,
    );
    await userEvent.hover(row);
    await expect
      .element(row.getByRole("button", { name: "置顶会话", exact: true }))
      .toBeInTheDocument();
    const archiveBtn = row.getByRole("button", { name: "归档会话", exact: true });
    await expect.element(archiveBtn).toBeInTheDocument();

    // First click cancelled -> archiveThread not invoked
    await userEvent.click(archiveBtn);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(archiveThread).not.toHaveBeenCalled();

    // Second click confirmed -> archiveThread invoked
    await userEvent.click(archiveBtn);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(archiveThread).toHaveBeenCalledTimes(1);

    // Read-only environment hides both hover Pin and Archive buttons
    vi.mocked(useEnvironmentScope).mockReturnValue(false);
    await screen.rerender(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect
      .element(row.getByRole("button", { name: "置顶会话", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(row.getByRole("button", { name: "归档会话", exact: true }))
      .not.toBeInTheDocument();
  });
});
