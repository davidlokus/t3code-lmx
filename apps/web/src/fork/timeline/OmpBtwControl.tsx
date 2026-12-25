// fork: /btw side questions for a live omp session (Wave 3).
// A non-omp thread, a draft route or a server without the RPC renders nothing and asks nothing.

import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OmpBtwRecord } from "@t3tools/contracts/ompLiveControls";
import { msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { ComposerControl } from "~/components/chat/ComposerControl";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { toastManager } from "~/components/ui/toast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  btwRecordTurns,
  btwRunningRecordId,
  btwTurnHasAnswer,
  type OmpBtwTurnEntry,
} from "./ompLiveUi.logic";

const TURN_STATUS = {
  running: { label: msg({ context: "omp /btw turn status" })`Running`, variant: "info" },
  complete: { label: msg({ context: "omp /btw turn status" })`Answered`, variant: "success" },
  cancelled: { label: msg({ context: "omp /btw turn status" })`Cancelled`, variant: "secondary" },
  error: { label: msg({ context: "omp /btw turn status" })`Failed`, variant: "error" },
  interrupted: { label: msg({ context: "omp /btw turn status" })`Interrupted`, variant: "warning" },
} as const satisfies Record<OmpBtwTurnEntry["status"], object>;

function CopyAnswer({ answer }: { readonly answer: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt`Could not copy` }),
  });
  return (
    <Button type="button" size="xs" variant="ghost-muted" onClick={() => copyToClipboard(answer)}>
      {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      <span aria-live="polite">{isCopied ? gt`Copied` : gt`Copy answer`}</span>
    </Button>
  );
}

function OmpBtwPanel({
  environmentId,
  threadId,
  canOperate,
  records,
  isPending,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly canOperate: boolean;
  readonly records: ReadonlyArray<OmpBtwRecord>;
  readonly isPending: boolean;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [draft, setDraft] = useState("");
  const [followUpId, setFollowUpId] = useState<string | null>(null);
  const [pending, setPending] = useState<"ask" | "cancel" | null>(null);
  const askBtw = useAtomCommand(serverEnvironment.ompAskBtw, { reportFailure: false });
  const cancelBtw = useAtomCommand(serverEnvironment.ompCancelBtw, { reportFailure: false });
  const runningId = btwRunningRecordId(records);
  const trimmed = draft.trim();
  const followUpRecord =
    followUpId === null ? null : (records.find((record) => record.id === followUpId) ?? null);

  const ask = async () => {
    if (trimmed.length === 0 || pending !== null) return;
    setPending("ask");
    const result = await askBtw({
      environmentId,
      input: {
        threadId,
        question: trimmed,
        ...(followUpId === null ? {} : { recordId: followUpId }),
      },
    });
    setPending(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not ask the side question` });
      return;
    }
    if (!result.value.ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not ask the side question`,
        ...(result.value.error === undefined ? {} : { description: result.value.error }),
      });
      return;
    }
    setDraft("");
    setFollowUpId(null);
    refresh();
  };

  const cancel = async () => {
    if (pending !== null) return;
    setPending("cancel");
    const result = await cancelBtw({
      environmentId,
      input: { threadId, ...(runningId === null ? {} : { recordId: runningId }) },
    });
    setPending(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not cancel the side question` });
      return;
    }
    if (!result.value.ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not cancel the side question`,
        ...(result.value.error === undefined ? {} : { description: result.value.error }),
      });
      return;
    }
    refresh();
  };

  return (
    <div className="flex min-w-0 flex-col gap-2 p-3">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">
          <T context="omp /btw popover heading">Side questions</T>
        </h3>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Refresh side questions`}
          disabled={isPending}
          onClick={refresh}
        >
          <RefreshCwIcon aria-hidden className="size-3" />
        </Button>
      </div>
      {records.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/70 px-3 py-3 text-xs text-muted-foreground">
          <T>No side questions yet.</T>
        </p>
      ) : (
        <ul className="flex max-h-72 min-w-0 flex-col gap-2 overflow-y-auto">
          {records.map((record) => (
            <li
              key={record.id}
              className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/70 bg-muted/25 px-2.5 py-2"
            >
              {btwRecordTurns(record).map((turn) => (
                <div key={turn.key} className="flex min-w-0 flex-col gap-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Badge size="sm" variant={TURN_STATUS[turn.status].variant}>
                      {m(TURN_STATUS[turn.status].label)}
                    </Badge>
                    {turn.isFollowUp ? (
                      <span className="text-3xs text-muted-foreground">
                        <T context="omp /btw follow-up">Follow-up</T>
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs font-medium wrap-anywhere text-foreground">
                    {turn.question}
                  </p>
                  {btwTurnHasAnswer(turn) ? (
                    <p className="text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/85">
                      {turn.answer}
                    </p>
                  ) : null}
                  {turn.error ? (
                    <p className="text-xs wrap-anywhere text-destructive">{turn.error}</p>
                  ) : null}
                  {btwTurnHasAnswer(turn) ? <CopyAnswer answer={turn.answer} /> : null}
                </div>
              ))}
              {canOperate ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => setFollowUpId(record.id)}
                >
                  {gt`Follow up`}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {runningId !== null && canOperate ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={pending !== null}
          onClick={() => void cancel()}
        >
          {gt`Cancel question`}
        </Button>
      ) : null}
      {canOperate ? (
        <form
          className="flex min-w-0 flex-col gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void ask();
          }}
        >
          {followUpRecord ? (
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="min-w-0 truncate text-3xs text-muted-foreground">
                {gt`Following up on: ${{ question: followUpRecord.question }}`}
              </span>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Clear follow-up`}
                onClick={() => setFollowUpId(null)}
              >
                <XIcon aria-hidden className="size-3" />
              </Button>
            </div>
          ) : null}
          <div className="flex min-w-0 items-center gap-1.5">
            <Input
              size="sm"
              className="min-w-0 flex-1"
              value={draft}
              placeholder={gt`Ask a side question…`}
              aria-label={gt`Ask a side question`}
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button
              type="submit"
              size="xs"
              variant="outline"
              disabled={trimmed.length === 0 || pending !== null}
            >
              {gt`Ask`}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

export function OmpBtwControl({
  environmentId,
  threadId,
  isOmpThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly isOmpThread: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  // Keyed to the thread, so switching threads never carries an open popover across.
  const [openChoice, setOpenChoice] = useState<{
    readonly threadId: ThreadId;
    readonly open: boolean;
  } | null>(null);
  const open = threadId !== null && openChoice?.threadId === threadId && openChoice.open;
  const capabilities = useEnvironmentQuery(
    isOmpThread && threadId !== null
      ? serverEnvironment.ompCapabilities({ environmentId, input: { threadId } })
      : null,
    m,
  ).data;
  const live = capabilities?.available === true ? capabilities.capabilities : null;
  const history = useEnvironmentQuery(
    isOmpThread && live?.btw === true && threadId !== null && open
      ? serverEnvironment.ompBtwHistory({ environmentId, input: { threadId } })
      : null,
    m,
  );

  if (!isOmpThread || threadId === null || live?.btw !== true) return null;

  return (
    <Popover open={open} onOpenChange={(next) => setOpenChoice({ threadId, open: next })}>
      <PopoverTrigger
        render={
          <ComposerControl
            size="sm"
            data-testid="omp-btw-trigger"
            aria-label={gt`Side questions`}
            className="gap-1 px-1.5 text-xs data-popup-open:bg-accent data-popup-open:text-foreground"
          />
        }
      >
        <span data-composer-control-label>BTW</span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="end" sideOffset={8} width="md" padding="none">
        <OmpBtwPanel
          key={threadId}
          environmentId={environmentId}
          threadId={threadId}
          canOperate={canOperate}
          records={history.data?.records ?? []}
          isPending={history.isPending}
          refresh={history.refresh}
        />
      </PopoverPopup>
    </Popover>
  );
}
