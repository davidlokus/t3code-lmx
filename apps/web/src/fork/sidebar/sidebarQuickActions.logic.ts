import {
  type ThreadRuntimeSummary,
  threadRuntimeCanArchive,
} from "@t3tools/client-runtime/state/models";

export interface SidebarRowQuickActionsInput {
  readonly preview: boolean;
  readonly canOperateThread: boolean;
  readonly pinningSupported: boolean;
  readonly isPinned: boolean;
  readonly runtime: ThreadRuntimeSummary | null | undefined;
  readonly hasOnPin: boolean;
  readonly hasOnArchive: boolean;
}

export interface SidebarRowQuickActionVisibility {
  readonly showPin: boolean;
  readonly showArchive: boolean;
}

/**
 * Decides whether a sidebar thread row exposes one-click hover Pin and Archive controls.
 * Pinned rows already expose one-click Unpin on their pin indicator, and running threads
 * cannot be archived on the server, so both stay hidden in the hover cluster.
 */
export function resolveSidebarRowQuickActions(
  input: SidebarRowQuickActionsInput,
): SidebarRowQuickActionVisibility {
  if (input.preview || !input.canOperateThread) {
    return { showPin: false, showArchive: false };
  }
  return {
    showPin: input.pinningSupported && !input.isPinned && input.hasOnPin,
    showArchive: threadRuntimeCanArchive(input.runtime) && input.hasOnArchive,
  };
}
