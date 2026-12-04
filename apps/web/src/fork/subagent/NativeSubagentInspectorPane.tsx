import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import {
  AuthOrchestrationOperateScope,
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  RefreshCwIcon,
  SendIcon,
} from "lucide-react";
import { useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { EnvironmentSubagentAvatar, SubagentElapsed } from "~/components/chat/V2LifecycleRow";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import { ScrollArea } from "~/components/ui/scroll-area";
import { toastManager } from "~/components/ui/toast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import type { SubagentSurface } from "~/rightPanelStore";
import { useProject } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  subagentProcessEntries,
  type OmpSubagentProcessEntry,
  type OmpSubagentRole,
} from "~/fork/timeline/ompLiveUi.logic";
import { formatSubagentUsageMetrics } from "~/fork/timeline/ompPayloads";
import { ReasoningTraceRail } from "~/fork/timeline/ReasoningTimelineView";
import { SubagentMetricsStrip } from "~/fork/timeline/SubagentMetricsStrip";

const STATUS = {
  pending: { label: msg({ context: "subagent status" })`Queued`, variant: "info" },
  running: { label: msg({ context: "subagent status" })`Running`, variant: "info" },
  waiting: { label: msg({ context: "subagent status" })`Waiting`, variant: "warning" },
  idle: { label: msg({ context: "subagent status" })`Idle · resumable`, variant: "secondary" },
  completed: { label: msg({ context: "subagent status" })`Completed`, variant: "success" },
  failed: { label: msg({ context: "subagent status" })`Failed`, variant: "error" },
  cancelled: { label: msg({ context: "subagent status" })`Stopped`, variant: "secondary" },
  interrupted: { label: msg({ context: "subagent status" })`Stopped`, variant: "secondary" },
} as const satisfies Record<OrchestrationV2Subagent["status"], object>;

function CopyOutput({ result }: { result: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt`Could not copy` }),
  });
  return (
    <Button size="xs" variant="ghost-muted" onClick={() => copyToClipboard(result)}>
      {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      <span aria-live="polite">{isCopied ? gt`Copied` : gt`Copy output`}</span>
    </Button>
  );
}

function TaskPrompt({ prompt, hasResult }: { prompt: string; hasResult: boolean }) {
  const [choice, setChoice] = useState<{ hasResult: boolean; open: boolean } | null>(null);
  const open = choice?.hasResult === hasResult ? choice.open : !hasResult;
  return (
    <Collapsible open={open} onOpenChange={(next) => setChoice({ hasResult, open: next })}>
      <div className="rounded-lg border border-border/70 bg-muted/25">
        <CollapsibleTrigger
          render={
            <button
              type="button"
              className="group/task flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-foreground transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <T context="subagent inspector section">Task</T>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground group-aria-expanded/task:rotate-180"
          />
        </CollapsibleTrigger>
        <CollapsiblePanel animate={false}>
          <p className="px-3 pb-3 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/85">
            {prompt}
          </p>
        </CollapsiblePanel>
        {!open && (
          <div className="px-3 pb-3" aria-hidden>
            <p className="line-clamp-2 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap text-muted-foreground">
              {prompt}
            </p>
          </div>
        )}
      </div>
    </Collapsible>
  );
}

// fork: omp live controls (Wave 3).
const ROLE = {
  user: { label: msg({ context: "subagent process message role" })`User` },
  assistant: { label: msg({ context: "subagent process message role" })`Assistant` },
  toolResult: { label: msg({ context: "subagent process message role" })`Tool result` },
  system: { label: msg({ context: "subagent process message role" })`System` },
} as const satisfies Record<OmpSubagentRole, object>;

type InspectorTab = "result" | "process";

function ProcessMessage({ entry }: { readonly entry: OmpSubagentProcessEntry }) {
  const m = useMessages();
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <li className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge size="sm" variant={entry.tone}>
          {m(ROLE[entry.role].label)}
        </Badge>
        {entry.toolName ? (
          <Badge size="sm" variant="secondary">
            <span className="max-w-40 truncate font-mono">{entry.toolName}</span>
          </Badge>
        ) : null}
        {entry.isError ? (
          <Badge size="sm" variant="error">
            {gt`Error`}
          </Badge>
        ) : null}
      </div>
      {entry.text ? (
        <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/85">
          {entry.text}
        </p>
      ) : null}
      {entry.thinking ? (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger
            render={
              <button
                type="button"
                className="group/thinking flex w-full items-center gap-1.5 rounded-sm text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <ChevronDownIcon
              aria-hidden
              className="size-3 shrink-0 group-aria-expanded/thinking:rotate-180"
            />
            <T context="subagent process message section">Thinking</T>
          </CollapsibleTrigger>
          <CollapsiblePanel animate={false}>
            <ReasoningTraceRail>
              <p className="wrap-anywhere whitespace-pre-wrap">{entry.thinking}</p>
            </ReasoningTraceRail>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </li>
  );
}

function OmpSubagentProcess({
  environmentId,
  threadId,
  subagentId,
}: {
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly threadId: ScopedThreadRef["threadId"];
  readonly subagentId: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { data, error, isPending, refresh } = useEnvironmentQuery(
    serverEnvironment.ompSubagentMessages({ environmentId, input: { threadId, subagentId } }),
    m,
  );
  const entries = subagentProcessEntries(data?.messages ?? []);
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">
          <T context="subagent inspector section">Process</T>
        </h3>
        <Button size="xs" variant="ghost-muted" onClick={refresh} disabled={isPending}>
          <RefreshCwIcon aria-hidden />
          <span>{gt`Refresh`}</span>
        </Button>
      </div>
      {error !== null ? (
        <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-sm text-muted-foreground">
          <T>Could not load the subagent transcript.</T>
        </p>
      ) : entries.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-sm text-muted-foreground">
          {isPending ? (
            <T>Loading the subagent transcript…</T>
          ) : (
            <T>This subagent has not reported any process messages yet.</T>
          )}
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-2">
          {entries.map((entry) => (
            <ProcessMessage key={entry.key} entry={entry} />
          ))}
        </ul>
      )}
    </section>
  );
}

function OmpSubagentLiveControls({
  environmentId,
  threadId,
  subagentId,
  canSteer,
  canCancel,
}: {
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly threadId: ScopedThreadRef["threadId"];
  readonly subagentId: string;
  readonly canSteer: boolean;
  readonly canCancel: boolean;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<"steer" | "cancel" | null>(null);
  const steer = useAtomCommand(serverEnvironment.ompSteerSubagent, { reportFailure: false });
  const cancel = useAtomCommand(serverEnvironment.ompCancelSubagent, { reportFailure: false });
  const trimmed = draft.trim();

  const sendSteer = async () => {
    if (trimmed.length === 0 || pending !== null) return;
    setPending("steer");
    const result = await steer({
      environmentId,
      input: { threadId, subagentId, message: trimmed },
    });
    setPending(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not steer the subagent` });
      return;
    }
    if (!result.value.ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not steer the subagent`,
        ...(result.value.error === undefined ? {} : { description: result.value.error }),
      });
      return;
    }
    setDraft("");
    toastManager.add({ type: "success", title: gt`Steer message sent` });
  };

  const stopSubagent = async () => {
    if (pending !== null) return;
    setPending("cancel");
    const result = await cancel({ environmentId, input: { threadId, subagentId } });
    setPending(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not cancel the subagent` });
      return;
    }
    if (!result.value.ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not cancel the subagent`,
        ...(result.value.error === undefined ? {} : { description: result.value.error }),
      });
      return;
    }
    toastManager.add({
      type: result.value.cancelled ? "success" : "warning",
      title: result.value.cancelled
        ? gt`Subagent cancelled`
        : gt`The subagent had already stopped.`,
    });
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {canSteer ? (
        <form
          className="flex min-w-0 flex-1 items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void sendSteer();
          }}
        >
          <Input
            size="sm"
            className="min-w-0 flex-1"
            value={draft}
            placeholder={gt`Steer this subagent…`}
            aria-label={gt`Steer this subagent`}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button
            type="submit"
            size="xs"
            variant="outline"
            disabled={trimmed.length === 0 || pending !== null}
          >
            <SendIcon aria-hidden />
            <span>{gt`Send`}</span>
          </Button>
        </form>
      ) : null}
      {canCancel ? (
        <Button
          size="xs"
          variant="outline"
          disabled={pending !== null}
          onClick={() => void stopSubagent()}
        >
          {gt`Cancel`}
        </Button>
      ) : null}
    </div>
  );
}

export function NativeSubagentInspectorPane({
  parentRef,
  panelRef = parentRef,
  surface,
  cwd,
  workspaceMutationId,
}: {
  parentRef: ScopedThreadRef;
  panelRef?: ScopedThreadRef;
  surface: SubagentSurface;
  cwd: string | undefined;
  workspaceMutationId?: string | null | undefined;
}) {
  const m = useMessages();
  const gt = useGT();
  const detailAtom = environmentThreadDetails.threadAtom(parentRef);
  const agent = useAtomValue(detailAtom, (thread) =>
    thread?.projection.subagents.find(
      (candidate) =>
        candidate.id === surface.subagentId &&
        candidate.origin === "provider_native" &&
        candidate.childThreadId === null &&
        candidate.remoteChild === undefined,
    ),
  );
  const hosted = panelRef.threadId !== parentRef.threadId;
  const ownerProjectId = useAtomValue(detailAtom, (thread) =>
    hosted ? thread?.projection.thread.projectId : undefined,
  );
  const ownerWorktree = useAtomValue(detailAtom, (thread) =>
    hosted ? thread?.projection.thread.worktreePath : undefined,
  );
  const ownerProject = useProject(
    ownerProjectId ? scopeProjectRef(parentRef.environmentId, ownerProjectId) : null,
  );
  const markdownCwd = hosted ? (ownerWorktree ?? ownerProject?.workspaceRoot) : cwd;
  const title = formatSubagentDisplayTitle(agent?.title?.trim() || surface.title);
  const result = agent?.result?.trim() ? agent.result : null;
  const active = agent !== undefined && isOrchestrationV2WorkActive(agent.status);
  const status = agent === undefined ? null : STATUS[agent.status];
  const prompt = agent?.prompt.trim();
  const progress = active ? agent?.progress?.trim() : undefined;
  const usageMetrics = formatSubagentUsageMetrics(agent?.usage);
  // fork: only an omp subagent builds the capability atom, so every other driver adds no RPC.
  const isOmpAgent = agent?.driver === "omp";
  const canOperate = useEnvironmentScope(parentRef.environmentId, AuthOrchestrationOperateScope);
  const capabilities = useEnvironmentQuery(
    isOmpAgent
      ? serverEnvironment.ompCapabilities({
          environmentId: parentRef.environmentId,
          input: { threadId: parentRef.threadId },
        })
      : null,
    m,
  ).data;
  const live = capabilities?.available === true ? capabilities.capabilities : null;
  const showProcess = live?.subagentMessages === true;
  const subagentId = agent?.nativeTaskRef?.nativeId ?? agent?.id ?? null;
  const tabKey = agent?.id ?? surface.subagentId;
  const [tabChoice, setTabChoice] = useState<{
    readonly agentId: string;
    readonly tab: InspectorTab;
  } | null>(null);
  const tab: InspectorTab = showProcess && tabChoice?.agentId === tabKey ? tabChoice.tab : "result";

  return (
    <article className="flex h-full min-h-0 min-w-0 flex-col bg-background" aria-label={title}>
      <header className="flex shrink-0 flex-col gap-2.5 border-b border-border/70 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {agent ? (
            <EnvironmentSubagentAvatar
              driver={agent.driver}
              environmentId={parentRef.environmentId}
              providerInstanceId={agent.providerInstanceId}
              status={agent.status}
            />
          ) : (
            <span className="grid size-6 shrink-0 place-items-center rounded-full border border-border/70 bg-muted">
              <BotIcon aria-hidden className="size-3.5 text-muted-foreground" />
            </span>
          )}
          <h2 className="min-w-0 flex-1 text-sm font-semibold wrap-anywhere">{title}</h2>
          {result !== null && <CopyOutput result={result} />}
        </div>
        {agent && status && (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 pl-8.5">
            <Badge size="sm" variant={status.variant}>
              {m(status.label)}
            </Badge>
            {agent.model?.trim() && (
              <div className="min-w-0 max-w-full">
                <Badge size="sm" variant="secondary">
                  <span className="min-w-0 max-w-44 truncate">{agent.model}</span>
                </Badge>
              </div>
            )}
            <span className="text-xs text-muted-foreground tabular-nums">
              <SubagentElapsed
                agent={{
                  status: agent.status,
                  startedAt: agent.startedAt === null ? null : DateTime.formatIso(agent.startedAt),
                  completedAt:
                    agent.completedAt === null ? null : DateTime.formatIso(agent.completedAt),
                }}
              />
            </span>
          </div>
        )}
        {usageMetrics ? (
          <div className="pl-8.5">
            <SubagentMetricsStrip metrics={usageMetrics} />
          </div>
        ) : null}
      </header>
      {active && canOperate && live !== null && subagentId !== null ? (
        <div className="shrink-0 border-b border-border/70 px-4 py-2.5">
          <OmpSubagentLiveControls
            key={subagentId}
            environmentId={parentRef.environmentId}
            threadId={parentRef.threadId}
            subagentId={subagentId}
            canSteer={live.steerSubagent}
            canCancel={live.cancelSubagent}
          />
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <ScrollArea observeContent>
          <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-5 px-4 pt-4 pb-6">
            {agent === undefined ? (
              <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-sm text-muted-foreground">
                <T>This subagent is unavailable.</T>
              </p>
            ) : (
              <>
                {prompt && <TaskPrompt prompt={prompt} hasResult={result !== null} />}
                {progress && (
                  <section className="rounded-lg border border-info/20 bg-info/5 px-3 py-2.5">
                    <h3 className="mb-1 text-xs font-semibold text-info-foreground">
                      <T context="subagent inspector section">Progress</T>
                    </h3>
                    <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/85">
                      {progress}
                    </p>
                  </section>
                )}
                {showProcess ? (
                  <div
                    role="tablist"
                    aria-label={gt`Subagent views`}
                    className="flex min-w-0 items-center gap-1 border-b border-border/70"
                  >
                    {(["result", "process"] as const).map((value) => (
                      <button
                        key={value}
                        type="button"
                        role="tab"
                        id={`subagent-tab-${value}`}
                        aria-controls={`subagent-panel-${value}`}
                        aria-selected={tab === value}
                        onClick={() => setTabChoice({ agentId: tabKey, tab: value })}
                        className={cn(
                          "-mb-px border-b-2 px-2 pb-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          tab === value
                            ? "border-foreground text-foreground"
                            : "border-transparent text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {value === "result" ? (
                          <T context="subagent inspector tab">Result</T>
                        ) : (
                          <T context="subagent inspector tab">Process</T>
                        )}
                      </button>
                    ))}
                  </div>
                ) : null}
                {tab === "process" && subagentId !== null ? (
                  <div
                    role="tabpanel"
                    id="subagent-panel-process"
                    aria-labelledby="subagent-tab-process"
                  >
                    <OmpSubagentProcess
                      environmentId={parentRef.environmentId}
                      threadId={parentRef.threadId}
                      subagentId={subagentId}
                    />
                  </div>
                ) : (
                  <section
                    role="tabpanel"
                    id="subagent-panel-result"
                    aria-labelledby="subagent-tab-result"
                    className="min-w-0"
                  >
                    <h3 className="mb-2 text-xs font-semibold text-foreground">
                      <T context="subagent inspector section">Result</T>
                    </h3>
                    {result !== null ? (
                      <ChatMarkdown
                        text={result}
                        cwd={markdownCwd}
                        environmentId={parentRef.environmentId}
                        threadRef={panelRef}
                        workspaceMutationId={workspaceMutationId}
                        headingLevelOffset={3}
                      />
                    ) : (
                      <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-sm text-muted-foreground">
                        {active ? (
                          <T>Waiting for the subagent to return a result.</T>
                        ) : (
                          <T>This subagent returned no text output.</T>
                        )}
                      </p>
                    )}
                  </section>
                )}
              </>
            )}
          </div>
        </ScrollArea>
      </div>
    </article>
  );
}
