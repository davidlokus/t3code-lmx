import type { ThreadRuntimeSummary } from "@t3tools/client-runtime/state/models";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveSidebarRowQuickActions,
  type SidebarRowQuickActionsInput,
} from "./sidebarQuickActions.logic";

function makeRuntime(
  status: ThreadRuntimeSummary["status"],
  activeRunId: RunId | null = null,
): ThreadRuntimeSummary {
  return {
    status,
    activeRunId,
    providerInstanceId: "codex-default" as ProviderInstanceId,
    providerName: "codex",
    lastError: null,
    updatedAt: "2026-12-02T00:00:00.000Z",
  };
}

function baseInput(
  overrides: Partial<SidebarRowQuickActionsInput> = {},
): SidebarRowQuickActionsInput {
  return {
    preview: false,
    canOperateThread: true,
    pinningSupported: true,
    isPinned: false,
    runtime: null,
    hasOnPin: true,
    hasOnArchive: true,
    ...overrides,
  };
}

describe("resolveSidebarRowQuickActions", () => {
  it("shows both pin and archive for an operable idle unpinned row", () => {
    expect(resolveSidebarRowQuickActions(baseInput())).toEqual({
      showPin: true,
      showArchive: true,
    });
  });

  it("hides hover pin when the thread is already pinned (pinIndicator owns unpin)", () => {
    expect(resolveSidebarRowQuickActions(baseInput({ isPinned: true }))).toEqual({
      showPin: false,
      showArchive: true,
    });
  });

  it("hides hover pin when the server does not support pinning", () => {
    expect(resolveSidebarRowQuickActions(baseInput({ pinningSupported: false }))).toEqual({
      showPin: false,
      showArchive: true,
    });
  });

  it("hides archive while the thread runtime is actively running or starting", () => {
    for (const status of ["preparing", "starting", "running"] as const) {
      expect(resolveSidebarRowQuickActions(baseInput({ runtime: makeRuntime(status) }))).toEqual({
        showPin: true,
        showArchive: false,
      });
    }
  });

  it("hides archive when queued with an active run, but allows queued without active run", () => {
    expect(
      resolveSidebarRowQuickActions(
        baseInput({ runtime: makeRuntime("queued", "run-1" as RunId) }),
      ),
    ).toEqual({ showPin: true, showArchive: false });

    expect(
      resolveSidebarRowQuickActions(baseInput({ runtime: makeRuntime("queued", null) })),
    ).toEqual({ showPin: true, showArchive: true });
  });

  it("hides both buttons in preview mode or without operate permission", () => {
    expect(resolveSidebarRowQuickActions(baseInput({ preview: true }))).toEqual({
      showPin: false,
      showArchive: false,
    });
    expect(resolveSidebarRowQuickActions(baseInput({ canOperateThread: false }))).toEqual({
      showPin: false,
      showArchive: false,
    });
  });

  it("hides buttons whose callbacks are not wired", () => {
    expect(
      resolveSidebarRowQuickActions(baseInput({ hasOnPin: false, hasOnArchive: false })),
    ).toEqual({
      showPin: false,
      showArchive: false,
    });
  });
});
