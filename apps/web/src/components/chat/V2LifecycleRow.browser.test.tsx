import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, NodeId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SideThreadsOpenContext } from "../../hooks/useSideThreadTrigger";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { environmentThreadDetails } from "../../state/threads";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { TimelineRowCtx } from "./timelineRowContext";
import { V2LifecycleRow } from "./V2LifecycleRow";

function turnItem(agent: OrchestrationV2Subagent, ordinal: number): OrchestrationV2TurnItem {
  return {
    type: "subagent",
    id: TurnItemId.make(agent.id),
    threadId: agent.threadId,
    runId: agent.runId,
    nodeId: agent.id,
    subagentId: agent.id,
    providerThreadId: agent.providerThreadId,
    providerTurnId: null,
    providerInstanceId: agent.providerInstanceId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: agent.status,
    title: agent.title,
    origin: agent.origin,
    driver: agent.driver,
    startedAt: agent.startedAt,
    completedAt: agent.completedAt,
    updatedAt: agent.updatedAt,
    childThreadId: agent.childThreadId,
    prompt: agent.prompt,
    result: null,
  };
}

it("opens native subagents in the scoped panel without replacing child thread navigation or the tooltip", async () => {
  const projection = makeThreadProjectionFixture();
  const environmentId = EnvironmentId.make("timeline-environment");
  const parentRef = scopeThreadRef(environmentId, projection.thread.id);
  const childThreadId = ThreadId.make("child-thread");
  const remoteChild = {
    environmentId: EnvironmentId.make("linked-environment"),
    threadId: ThreadId.make("linked-child"),
    label: "Linked environment",
  };
  const native: OrchestrationV2Subagent = {
    id: NodeId.make("native-audit"),
    threadId: projection.thread.id,
    runId: null,
    parentNodeId: NodeId.make("parent-node"),
    origin: "provider_native",
    createdBy: "agent",
    driver: ProviderDriverKind.make("claudeAgent"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Audit metrics",
    title: "Subagent: Native Audit (scout)",
    model: "claude-opus-4-6",
    status: "completed",
    result: "The audit found three missing tests.",
    startedAt: null,
    completedAt: null,
    updatedAt: projection.thread.updatedAt,
  };
  const local: OrchestrationV2Subagent = {
    ...native,
    id: NodeId.make("local-audit"),
    origin: "app_owned",
    childThreadId,
    title: "Local Audit",
  };
  const remote: OrchestrationV2Subagent = {
    ...local,
    id: NodeId.make("remote-audit"),
    childThreadId: null,
    remoteChild,
    title: "Remote Audit",
  };
  const unnamed: OrchestrationV2Subagent = {
    ...native,
    id: NodeId.make("unnamed-agent"),
    title: "Subagent: ",
  };
  const rolePrefixed: OrchestrationV2Subagent = {
    ...native,
    id: NodeId.make("role-audit"),
    title: "Explore: Audit auth middleware",
    usage: {
      toolUses: 12,
      totalTokens: 48_200,
      costUsd: 0.04,
      contextTokens: 180_000,
      contextWindow: 200_000,
    },
  };
  const withoutContextWindow: OrchestrationV2Subagent = {
    ...native,
    id: NodeId.make("no-window-audit"),
    title: "Reviewer: Check the diff",
    usage: { toolUses: 3, contextTokens: 10, contextWindow: 0 },
  };
  const agents = [native, local, remote, unnamed, rolePrefixed, withoutContextWindow];
  using _threadOutlineAtom = vi
    .spyOn(environmentThreadDetails, "threadOutlineAtom")
    .mockReturnValue(
      Atom.make({ environmentId, projection: { ...projection, subagents: agents } }),
    );
  const beforePanel = useRightPanelStore.getState();
  using cleanup = new DisposableStack();
  cleanup.defer(() => useRightPanelStore.setState(beforePanel));
  useRightPanelStore.setState({ byThreadKey: {} });
  const onOpenThread = vi.fn();
  const rows = (canOpen: boolean) => (
    <TimelineRowCtx value={{} as never}>
      <SideThreadsOpenContext value={canOpen}>
        {agents.map((agent, index) => (
          <V2LifecycleRow
            key={agent.id}
            item={turnItem(agent, index)}
            environmentId={environmentId}
            runs={[]}
            onOpenThread={onOpenThread}
          />
        ))}
      </SideThreadsOpenContext>
    </TimelineRowCtx>
  );
  await using screen = await render(rows(true));

  const nativeRow = screen.getByRole("button", { name: "Open Native Audit (scout)" });
  await nativeRow.hover();
  await expect.element(page.getByText("Claude Opus 4.6", { exact: true })).toBeVisible();
  await nativeRow.click();
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, parentRef),
  ).toMatchObject({
    id: `subagent:${native.id}`,
    kind: "subagent",
    subagentId: native.id,
    title: "Native Audit (scout)",
  });
  expect(onOpenThread).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Open Local Audit" }).click();
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith(childThreadId, undefined, "primary");

  // The remote child only exists in the live projection, not the timeline item.
  await screen.getByRole("button", { name: "Open Remote Audit" }).click();
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, parentRef),
  ).toMatchObject({
    kind: "linked-thread",
    viaEnvironmentId: environmentId,
    environmentId: remoteChild.environmentId,
    threadId: remoteChild.threadId,
  });

  await screen.getByRole("button", { name: "Open Subagent" }).click();
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, parentRef),
  ).toMatchObject({ kind: "subagent", subagentId: unnamed.id, title: "Subagent" });

  // fork: a role prefix becomes its own pill and collected usage becomes a metrics strip.
  const roleRow = screen.getByRole("button", { name: "Open Explore: Audit auth middleware" });
  await expect.element(roleRow.getByText("Audit auth middleware")).toBeVisible();
  await expect.element(roleRow.getByText("Explore")).toBeVisible();
  await expect.element(roleRow.getByText("12 tools")).toBeVisible();
  await expect.element(roleRow.getByText("48.2k tokens")).toBeVisible();
  await expect.element(roleRow.getByText("90% context")).toBeVisible();
  await expect.element(roleRow.getByText("$0.04")).toBeVisible();

  const noWindowRow = screen.getByRole("button", { name: "Open Reviewer: Check the diff" });
  await expect.element(noWindowRow.getByText("Reviewer")).toBeVisible();
  await expect.element(noWindowRow.getByText("3 tools")).toBeVisible();
  await expect.element(noWindowRow.getByText(/% context/u)).not.toBeInTheDocument();

  await screen.rerender(rows(false));
  await expect.element(nativeRow).not.toBeInTheDocument();
});
