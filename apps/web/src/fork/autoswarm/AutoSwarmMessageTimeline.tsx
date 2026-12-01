import type { AutoswarmMessageDeliveryState, AutoswarmMessageSummary } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  AlertCircleIcon,
  ArrowRightIcon,
  CornerDownRightIcon,
  MessageSquareIcon,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { AutoswarmRelativeTime } from "./AutoSwarmStatusBadge";

const DELIVERY_LABELS: Record<AutoswarmMessageDeliveryState, string> = {
  queued: msg("Queued", { $context: "AutoSwarm message delivery state" }),
  submitted: msg("Submitted", { $context: "AutoSwarm message delivery state" }),
  delivered: msg("Delivered", { $context: "AutoSwarm message delivery state" }),
  needs_attention: msg("Needs attention", { $context: "AutoSwarm message delivery state" }),
};

function deliveryBadgeVariant(
  state: AutoswarmMessageDeliveryState,
): "secondary" | "info" | "success" | "warning" {
  switch (state) {
    case "queued":
      return "secondary";
    case "submitted":
      return "info";
    case "delivered":
      return "success";
    case "needs_attention":
      return "warning";
  }
}

function resolveParticipantLabel(
  id: string,
  participantNames: ReadonlyMap<string, string> | undefined,
): string {
  const known = participantNames?.get(id);
  if (known) return known;
  return id.length > 22 ? `${id.slice(0, 18)}…` : id;
}

function formatCommunicationIssue(content: string): string {
  const trimmed = content.trim();
  if (!trimmed.startsWith("{")) return content;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const detail =
      typeof parsed.detail === "string"
        ? parsed.detail
        : typeof parsed.error === "string"
          ? parsed.error
          : typeof parsed.message === "string"
            ? parsed.message
            : null;
    const code = typeof parsed.code === "string" ? parsed.code : null;
    if (code && detail) return `[${code}] ${detail}`;
    if (detail) return detail;
  } catch {
    return content;
  }
  return content;
}

export function AutoSwarmMessageTimeline({
  messages,
  participantNames,
}: {
  readonly messages: ReadonlyArray<AutoswarmMessageSummary>;
  readonly participantNames?: ReadonlyMap<string, string> | undefined;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();

  if (messages.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
        <MessageSquareIcon aria-hidden className="size-5 text-muted-foreground/70" />
        <p className="text-xs text-muted-foreground">
          <T>No peer-to-peer messages recorded for this session yet.</T>
        </p>
      </div>
    );
  }

  return (
    <ol
      data-testid="autoswarm-message-timeline"
      aria-label={gt("Peer-to-peer messages")}
      className="flex flex-col gap-2.5 p-3"
    >
      {messages.map((message) => {
        const isIssue = message.kind === "communication_issue";
        const bodyText = isIssue ? formatCommunicationIssue(message.content) : message.content;

        return (
          <li
            key={message.messageId}
            data-testid="autoswarm-message-item"
            className="flex flex-col gap-2 rounded-lg border border-border/75 bg-card/65 p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                {isIssue ? (
                  <AlertCircleIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-error-foreground"
                  />
                ) : null}
                <span className="truncate font-medium text-foreground">
                  {resolveParticipantLabel(message.from, participantNames)}
                </span>
                <ArrowRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate font-medium text-foreground">
                  {resolveParticipantLabel(message.to, participantNames)}
                </span>
                {message.kind === "user_message" ? (
                  <Badge size="sm" variant="secondary">
                    <T context="AutoSwarm message kind">User</T>
                  </Badge>
                ) : isIssue ? (
                  <Badge size="sm" variant="error">
                    <T context="AutoSwarm message kind">Delivery issue</T>
                  </Badge>
                ) : null}
                {message.interrupt ? (
                  <Badge size="sm" variant="warning">
                    <T context="AutoSwarm message interrupt flag">Interrupt</T>
                  </Badge>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
                <Badge size="sm" variant={deliveryBadgeVariant(message.deliveryState)}>
                  {resolveMessage(DELIVERY_LABELS[message.deliveryState])}
                </Badge>
                <AutoswarmRelativeTime value={message.createdAt} />
              </div>
            </div>

            {message.replyTo ? (
              <div className="flex items-center gap-1 text-2xs text-muted-foreground">
                <CornerDownRightIcon aria-hidden className="size-3 shrink-0" />
                <span className="font-mono">
                  {gt("Reply to {messageId}", { messageId: message.replyTo })}
                </span>
              </div>
            ) : null}

            <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/90">
              {bodyText}
            </p>

            {message.contentTruncated ? (
              <p className="text-2xs text-muted-foreground">
                <T>Message content truncated at the 32 KB observer limit.</T>
              </p>
            ) : null}

            {message.error || message.reason ? (
              <div className="rounded-md border border-error/25 bg-error-surface px-2.5 py-1.5 text-xs text-error-foreground">
                {message.errorCode ? (
                  <span className="mr-1.5 font-mono">[{message.errorCode}]</span>
                ) : null}
                {message.error ?? message.reason}
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
