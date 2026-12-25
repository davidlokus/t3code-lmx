import {
  squashAtomCommandFailure,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { AutoswarmCallId, AutoswarmNormalizedEvent } from "@t3tools/contracts/autoswarm";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  FolderIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { ScrollArea } from "~/components/ui/scroll-area";
import { toastManager } from "~/components/ui/toast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { AutoSwarmMessageTimeline } from "./AutoSwarmMessageTimeline";
import { AutoswarmProviderBadge } from "./autoswarmProviders";
import {
  AutoswarmApprovalCard,
  AutoswarmRelativeTime,
  AutoswarmStateBadge,
} from "./AutoSwarmStatusBadge";
import { AutoSwarmStreamView } from "./AutoSwarmStreamView";
import { formatAutoswarmDuration, mergeOlderStreamEvents } from "./autoswarmTurns.logic";

function CopyTextButton({
  text,
  label,
  errorTitle,
}: {
  readonly text: string;
  readonly label: string;
  readonly errorTitle: string;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: errorTitle }),
  });
  return (
    <Button size="xs" variant="ghost-muted" onClick={() => copyToClipboard(text)}>
      {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      <span aria-live="polite">{isCopied ? gt`Copied` : label}</span>
    </Button>
  );
}

function PromptSection({
  prompt,
  promptTruncated,
  hasResult,
}: {
  readonly prompt: string;
  readonly promptTruncated: boolean;
  readonly hasResult: boolean;
}) {
  const [choice, setChoice] = useState<{ hasResult: boolean; open: boolean } | null>(null);
  const open = choice?.hasResult === hasResult ? choice.open : !hasResult;

  return (
    <Collapsible open={open} onOpenChange={(next) => setChoice({ hasResult, open: next })}>
      <div className="rounded-lg border border-border/70 bg-muted/25">
        <CollapsibleTrigger
          render={
            <button
              type="button"
              className="group/prompt flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-foreground transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <span>
            <T context="AutoSwarm worker inspector section">Prompt</T>
          </span>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground transition-transform group-aria-expanded/prompt:rotate-180"
          />
        </CollapsibleTrigger>
        <CollapsiblePanel animate={false}>
          <div className="px-3 pb-3">
            <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/85">
              {prompt}
            </p>
            {promptTruncated ? (
              <p className="mt-1.5 text-2xs text-muted-foreground">
                <T>Prompt text truncated by observer size cap.</T>
              </p>
            ) : null}
          </div>
        </CollapsiblePanel>
        {!open ? (
          <div className="px-3 pb-2.5" aria-hidden>
            <p className="line-clamp-2 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap text-muted-foreground">
              {prompt}
            </p>
          </div>
        ) : null}
      </div>
    </Collapsible>
  );
}

export function AutoSwarmWorkerInspector({
  environmentId,
  callId,
  participantNames,
}: {
  readonly environmentId: EnvironmentId;
  readonly callId: AutoswarmCallId;
  readonly participantNames?: ReadonlyMap<string, string> | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);

  const detailQuery = useEnvironmentQuery(
    serverEnvironment.autoswarmCallDetail({ environmentId, input: { callId } }),
    messages,
  );
  const fetchCallDetail = useAtomQueryRunner(serverEnvironment.autoswarmCallDetail, {
    reportFailure: false,
    reportDefect: false,
  });

  const [olderEvents, setOlderEvents] = useState<ReadonlyArray<AutoswarmNormalizedEvent>>([]);
  const [olderCursor, setOlderCursor] = useState<number | null>(null);
  const [olderBoundaryHit, setOlderBoundaryHit] = useState(false);
  const [olderOversizedSkipped, setOlderOversizedSkipped] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [resolvedApprovalsOpen, setResolvedApprovalsOpen] = useState(false);
  const [messagesOpen, setMessagesOpen] = useState(false);

  const detail = detailQuery.data;

  if (detail === null && detailQuery.error !== null) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Alert variant="error">
          <AlertTitle>
            <T>Could not load worker details</T>
          </AlertTitle>
          <AlertDescription>{detailQuery.error}</AlertDescription>
        </Alert>
        <div>
          <Button size="sm" variant="outline" onClick={detailQuery.refresh}>
            <RefreshCwIcon aria-hidden />
            <T>Retry</T>
          </Button>
        </div>
      </div>
    );
  }

  if (detail === null) {
    return (
      <p className="p-4 text-xs text-muted-foreground" role="status">
        <T>Loading worker details…</T>
      </p>
    );
  }

  const nextBefore = olderCursor ?? detail.stream.before;
  const replayedBoundaryHit = olderBoundaryHit || detail.stream.replayedBoundaryHit;
  const canLoadOlder = detail.stream.available && nextBefore > 0 && !replayedBoundaryHit;
  const combinedEvents =
    olderEvents.length === 0
      ? detail.stream.events
      : mergeOlderStreamEvents(olderEvents, detail.stream.events);
  const totalOversizedSkipped = detail.stream.oversizedLinesSkipped + olderOversizedSkipped;

  const handleLoadOlder = async () => {
    if (!canLoadOlder || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError(null);
    const result = await fetchCallDetail({
      environmentId,
      input: { callId, before: nextBefore },
    });
    setLoadingOlder(false);
    if (result._tag === "Success") {
      setOlderEvents((current) => mergeOlderStreamEvents(result.value.stream.events, current));
      setOlderCursor(result.value.stream.before);
      if (result.value.stream.replayedBoundaryHit) {
        setOlderBoundaryHit(true);
      }
      if (result.value.stream.oversizedLinesSkipped > 0) {
        setOlderOversizedSkipped((count) => count + result.value.stream.oversizedLinesSkipped);
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setOlderError(String(squashAtomCommandFailure(result)));
    }
  };

  const duration = formatAutoswarmDuration(
    detail.call.startedAt ?? detail.call.createdAt,
    detail.call.finishedAt,
    nowMs,
  );
  const workspace = detail.call.workspace || undefined;
  const exitCode = detail.result?.exitCode ?? detail.call.exitCode;
  const pendingApprovals = detail.approvals.filter((approval) => approval.pending);
  const resolvedApprovals = detail.approvals.filter((approval) => !approval.pending);

  return (
    <article
      data-testid="autoswarm-worker-inspector"
      data-call-id={detail.call.callId}
      className="flex h-full min-h-0 min-w-0 flex-col bg-background"
      aria-label={detail.call.callId}
    >
      <header className="flex shrink-0 flex-col gap-2 border-b border-border/70 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <AutoswarmProviderBadge
              provider={detail.call.canonicalProvider || detail.call.provider}
            />
            <AutoswarmStateBadge state={detail.call.state} />
            {detail.call.model ? (
              <Badge size="sm" variant="secondary">
                <span className="max-w-44 truncate font-mono leading-normal">
                  {detail.call.model}
                </span>
              </Badge>
            ) : null}
            {detail.call.effort ? (
              <Badge size="sm" variant="outline">
                {detail.call.effort}
              </Badge>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <CopyTextButton
              text={detail.call.callId}
              label={gt`Copy ID`}
              errorTitle={gt`Could not copy call ID`}
            />
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Refresh worker details`}
              onClick={detailQuery.refresh}
            >
              <RefreshCwIcon aria-hidden />
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
          <code className="font-mono text-foreground/80">{detail.call.callId}</code>
          {duration ? <span className="tabular-nums">{duration}</span> : null}
          {detail.handle ? (
            <span className="font-mono tabular-nums">{gt`PID ${{ pid: detail.handle.pid }}`}</span>
          ) : null}
          {exitCode !== null ? (
            <span className="font-mono tabular-nums">{gt`Exit ${{ code: exitCode }}`}</span>
          ) : null}
          <AutoswarmRelativeTime value={detail.call.finishedAt ?? detail.call.createdAt} />
        </div>

        {workspace ? (
          <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
            <FolderIcon aria-hidden className="size-3 shrink-0" />
            <span className="min-w-0 truncate font-mono">{workspace}</span>
          </div>
        ) : null}
      </header>

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4 px-4 py-4">
          {detailQuery.error !== null ? (
            <Alert variant="warning">
              <AlertTriangleIcon aria-hidden />
              <AlertTitle>
                <T>Showing last loaded worker details</T>
              </AlertTitle>
              <AlertDescription>{detailQuery.error}</AlertDescription>
            </Alert>
          ) : null}

          {detail.communicationError ? (
            <Alert variant="error">
              <AlertTitle>
                <T>Worker communication error</T>
              </AlertTitle>
              <AlertDescription>
                <p>
                  {detail.communicationError.code ? `[${detail.communicationError.code}] ` : ""}
                  {detail.communicationError.message}
                </p>
              </AlertDescription>
            </Alert>
          ) : null}

          {detail.warnings.length > 0 ? (
            <Alert variant="warning">
              <AlertTriangleIcon aria-hidden />
              <AlertTitle>
                <T>Observer warnings</T>
              </AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-4 text-xs">
                  {detail.warnings.map((warning, index) => (
                    <li key={`${warning.code}:${warning.target ?? index}`}>{warning.message}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}

          {detail.prompt.trim() ? (
            <PromptSection
              prompt={detail.prompt}
              promptTruncated={detail.promptTruncated}
              hasResult={detail.result !== null}
            />
          ) : null}

          {pendingApprovals.length > 0 ? (
            <section className="flex flex-col gap-2" data-testid="autoswarm-pending-approvals">
              <h3 className="text-xs font-semibold text-foreground">
                <T context="AutoSwarm worker inspector section">
                  Approvals & interactions (<Var>{pendingApprovals.length}</Var>)
                </T>
              </h3>
              <div className="flex flex-col gap-2">
                {pendingApprovals.map((approval) => (
                  <AutoswarmApprovalCard key={approval.requestId} approval={approval} />
                ))}
              </div>
            </section>
          ) : null}

          {detail.result !== null ? (
            <section className="flex min-w-0 flex-col gap-2" data-testid="autoswarm-worker-result">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-foreground">
                  <T context="AutoSwarm worker inspector section">Result</T>
                </h3>
                {detail.result.content.trim() ? (
                  <CopyTextButton
                    text={detail.result.content}
                    label={gt`Copy result`}
                    errorTitle={gt`Could not copy result`}
                  />
                ) : null}
              </div>

              {detail.result.error ? (
                <Alert variant="error">
                  <AlertTitle>
                    {detail.result.errorCode ? (
                      <span className="font-mono">{detail.result.errorCode}</span>
                    ) : (
                      <T>Worker error</T>
                    )}
                  </AlertTitle>
                  <AlertDescription>{detail.result.error}</AlertDescription>
                </Alert>
              ) : null}

              {detail.result.content.trim() ? (
                <div className="min-w-0 rounded-lg border border-border/70 bg-card/45 px-3.5 py-3">
                  <ChatMarkdown
                    text={detail.result.content}
                    cwd={workspace}
                    environmentId={environmentId}
                  />
                  {detail.result.contentTruncated ? (
                    <p className="mt-2 text-2xs text-muted-foreground">
                      <T>Result truncated by observer size cap.</T>
                    </p>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {resolvedApprovals.length > 0 ? (
            <Collapsible
              open={resolvedApprovalsOpen}
              onOpenChange={setResolvedApprovalsOpen}
              data-testid="autoswarm-resolved-approvals"
            >
              <div className="rounded-lg border border-border/70">
                <CollapsibleTrigger
                  render={
                    <button
                      type="button"
                      className="group/history flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-foreground hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                >
                  <span>
                    <T context="AutoSwarm worker inspector section">
                      Approval history (<Var>{resolvedApprovals.length}</Var>)
                    </T>
                  </span>
                  <ChevronDownIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground transition-transform group-aria-expanded/history:rotate-180"
                  />
                </CollapsibleTrigger>
                <CollapsiblePanel animate={false}>
                  <div className="flex flex-col gap-2 border-t border-border/60 p-3">
                    {resolvedApprovals.map((approval) => (
                      <AutoswarmApprovalCard key={approval.requestId} approval={approval} />
                    ))}
                  </div>
                </CollapsiblePanel>
              </div>
            </Collapsible>
          ) : null}

          <section className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xs font-semibold text-foreground">
              <T context="AutoSwarm worker inspector section">Event stream</T>
            </h3>
            <AutoSwarmStreamView
              environmentId={environmentId}
              workspace={workspace}
              stream={detail.stream}
              events={combinedEvents}
              canLoadOlder={canLoadOlder}
              loadingOlder={loadingOlder}
              olderError={olderError}
              oversizedLinesSkipped={totalOversizedSkipped}
              onLoadOlder={() => {
                void handleLoadOlder();
              }}
            />
          </section>

          {detail.messages.length > 0 ? (
            <Collapsible open={messagesOpen} onOpenChange={setMessagesOpen}>
              <div className="rounded-lg border border-border/70">
                <CollapsibleTrigger
                  render={
                    <button
                      type="button"
                      className="group/msgs flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-foreground hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                >
                  <span>
                    <T context="AutoSwarm worker inspector section">
                      Agent messages (<Var>{detail.messages.length}</Var>)
                    </T>
                  </span>
                  <ChevronDownIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground transition-transform group-aria-expanded/msgs:rotate-180"
                  />
                </CollapsibleTrigger>
                <CollapsiblePanel animate={false}>
                  <AutoSwarmMessageTimeline
                    messages={detail.messages}
                    participantNames={participantNames}
                  />
                </CollapsiblePanel>
              </div>
            </Collapsible>
          ) : null}
        </div>
      </ScrollArea>
    </article>
  );
}
