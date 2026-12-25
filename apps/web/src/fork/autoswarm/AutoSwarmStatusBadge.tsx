import type {
  AutoswarmApprovalSummary,
  AutoswarmCallState,
  AutoswarmNodeState,
} from "@t3tools/contracts/autoswarm";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { CheckIcon, ChevronDownIcon, CopyIcon, EyeIcon, ShieldAlertIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { toastManager } from "~/components/ui/toast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useNowMinute } from "~/hooks/useNowMinute";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { formatDateTimeTimestamp } from "~/timestampFormat";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useClientSettings } from "~/hooks/useSettings";
import { AutoswarmProviderBadge } from "./autoswarmProviders";
import { autoswarmStateBadgeVariant, buildApprovalCliCommands } from "./autoswarmTurns.logic";

const STATE_LABELS: Record<AutoswarmNodeState | AutoswarmCallState, string | Msg> = {
  running: msg({ context: "AutoSwarm worker status badge" })`Running`,
  waiting: msg({ context: "AutoSwarm worker status badge" })`Needs you`,
  delegated: msg({ context: "AutoSwarm worker status badge" })`Delegated`,
  completed: msg({ context: "AutoSwarm worker status badge" })`Completed`,
  failed: msg({ context: "AutoSwarm worker status badge" })`Failed`,
  cancelled: msg({ context: "AutoSwarm worker status badge" })`Cancelled`,
  interrupted: msg({ context: "AutoSwarm worker status badge" })`Interrupted`,
};

export function AutoswarmStateBadge({
  state,
}: {
  readonly state: AutoswarmNodeState | AutoswarmCallState;
}) {
  const m = useMessages();
  return (
    <Badge size="sm" variant={autoswarmStateBadgeVariant(state)}>
      {m(STATE_LABELS[state])}
    </Badge>
  );
}

export function AutoswarmRelativeTime({ value }: { readonly value: string }) {
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const relative = formatRelativeTimeLabel(value, m, nowMs);
  const exact = formatDateTimeTimestamp(value, timestampFormat);
  if (!relative) return null;
  if (!exact) {
    return <span className="tabular-nums">{relative}</span>;
  }
  return (
    <SharedTooltipTrigger render={<span className="tabular-nums">{relative}</span>} label={exact} />
  );
}

function CliCopyButton({ command, label }: { readonly command: string; readonly label: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt`Could not copy command` }),
  });

  return (
    <Button size="xs" variant="outline" onClick={() => copyToClipboard(command)}>
      {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      <span aria-live="polite">{isCopied ? gt`Copied` : label}</span>
    </Button>
  );
}

export function AutoswarmApprovalCard({
  approval,
}: {
  readonly approval: AutoswarmApprovalSummary;
}) {
  const gt = useGT();
  const [payloadOpen, setPayloadOpen] = useState(false);
  const cliHints = buildApprovalCliCommands(approval);
  const isInteraction = approval.kind === "interaction_required";

  const statusBadge = approval.needsUser ? (
    <Badge size="sm" variant="warning">
      <T context="AutoSwarm approval status">Needs you</T>
    </Badge>
  ) : approval.pending ? (
    <Badge size="sm" variant="info">
      <T context="AutoSwarm approval status">Delegated to parent</T>
    </Badge>
  ) : approval.resolution ? (
    <Badge size="sm" variant="success">
      {approval.resolution.state}
    </Badge>
  ) : approval.decision ? (
    <Badge size="sm" variant="secondary">
      {approval.decision.decision ?? gt({ context: "AutoSwarm interaction status" })`Answered`}
    </Badge>
  ) : (
    <Badge size="sm" variant="secondary">
      <T context="AutoSwarm approval status">Closed</T>
    </Badge>
  );

  const normalizedSummary = approval.summary?.trim().toLowerCase();
  const showSummary =
    Boolean(normalizedSummary) &&
    normalizedSummary !== "approval required" &&
    normalizedSummary !== "interaction required";

  return (
    <section
      data-testid="autoswarm-approval-card"
      data-approval-id={approval.requestId}
      className="flex flex-col gap-2.5 rounded-lg border border-border/75 bg-card/70 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
          <span className="text-xs font-semibold text-foreground">
            {isInteraction ? (
              <T context="AutoSwarm request kind">Interaction required</T>
            ) : (
              <T context="AutoSwarm request kind">Approval required</T>
            )}
          </span>
          {statusBadge}
          <AutoswarmProviderBadge provider={approval.provider} size="xs" />
        </div>
        <span className="text-2xs text-muted-foreground">
          <AutoswarmRelativeTime value={approval.createdAt} />
        </span>
      </div>

      {showSummary ? (
        <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/90">
          {approval.summary}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
        <code className="rounded-sm bg-muted/70 px-1.5 py-0.5 font-mono text-foreground/85">
          {approval.requestId}
        </code>
        <span className="font-mono">#{String(approval.nativeRequestId)}</span>
        {approval.scopes.map((scope) => (
          <Badge key={scope} size="sm" variant="outline">
            {scope}
          </Badge>
        ))}
      </div>

      {approval.responseHelp ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{approval.responseHelp}</p>
      ) : null}

      {approval.decision ? (
        <div className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground/85">
              {gt`Decision by ${{ actor: approval.decision.actor }}`}
            </span>
            <AutoswarmRelativeTime value={approval.decision.at} />
          </div>
          {approval.decision.message ? (
            <p className="mt-1 wrap-anywhere whitespace-pre-wrap">{approval.decision.message}</p>
          ) : null}
          {approval.decision.responsePreview ? (
            <pre className="mt-1 max-h-32 overflow-auto font-mono text-2xs whitespace-pre-wrap wrap-anywhere">
              {approval.decision.responsePreview}
            </pre>
          ) : null}
        </div>
      ) : null}

      {approval.replyError ? (
        <div className="rounded-md border border-error/30 bg-error-surface px-2.5 py-2 text-xs text-error-foreground">
          {approval.replyError.error}
        </div>
      ) : null}

      {approval.pending ? (
        <div className="flex flex-col gap-2 rounded-md border border-border/70 bg-muted/35 p-2.5">
          <div className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
            <EyeIcon aria-hidden className="size-3 shrink-0" />
            <span>
              <T>Read-only observer: respond from your terminal with AutoSwarm CLI.</T>
            </span>
          </div>
          <code className="overflow-x-auto rounded-sm bg-background/80 px-2 py-1.5 font-mono text-2xs text-foreground select-all">
            {cliHints.allowCommand}
          </code>
          <div className="flex flex-wrap items-center gap-1.5">
            <CliCopyButton
              command={cliHints.allowCommand}
              label={isInteraction ? gt`Copy answer command` : gt`Copy allow command`}
            />
            {cliHints.denyCommand ? (
              <CliCopyButton command={cliHints.denyCommand} label={gt`Copy deny command`} />
            ) : null}
          </div>
        </div>
      ) : null}

      {approval.nativeRequestPreview ? (
        <Collapsible open={payloadOpen} onOpenChange={setPayloadOpen}>
          <CollapsibleTrigger
            render={
              <button
                type="button"
                className="group/payload inline-flex items-center gap-1 rounded-sm text-2xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <ChevronDownIcon
              aria-hidden
              className="size-3 shrink-0 transition-transform group-aria-expanded/payload:rotate-180"
            />
            <span>
              <T>Request payload</T>
            </span>
          </CollapsibleTrigger>
          <CollapsiblePanel animate={false}>
            <pre className="mt-1.5 max-h-48 overflow-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted-foreground">
              {approval.nativeRequestPreview}
            </pre>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </section>
  );
}
