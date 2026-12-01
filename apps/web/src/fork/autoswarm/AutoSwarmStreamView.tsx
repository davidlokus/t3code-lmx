import type {
  AutoswarmNormalizedEvent,
  AutoswarmStreamPage,
  AutoswarmToolKind,
  EnvironmentId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  BrainIcon,
  ChevronDownIcon,
  HistoryIcon,
  InfoIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import {
  foldAutoswarmStreamEvents,
  formatAutoswarmBytes,
  type AutoswarmDisplayBlock,
} from "./autoswarmTurns.logic";

const TOOL_KIND_LABELS: Record<AutoswarmToolKind, string> = {
  read: msg("Read", { $context: "AutoSwarm tool kind badge" }),
  search: msg("Search", { $context: "AutoSwarm tool kind badge" }),
  edit: msg("Edit", { $context: "AutoSwarm tool kind badge" }),
  execute: msg("Execute", { $context: "AutoSwarm tool kind badge" }),
  fetch: msg("Fetch", { $context: "AutoSwarm tool kind badge" }),
  think: msg("Think", { $context: "AutoSwarm tool kind badge" }),
  other: msg("Tool", { $context: "AutoSwarm tool kind badge" }),
};

function toolStatusVariant(status: string | undefined): "info" | "success" | "error" | "secondary" {
  switch (status?.toLowerCase()) {
    case "running":
    case "pending":
    case "in_progress":
      return "info";
    case "completed":
    case "ok":
    case "done":
      return "success";
    case "failed":
    case "error":
      return "error";
    default:
      return "secondary";
  }
}

function ThoughtBlock({ text }: { readonly text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="rounded-lg border border-border/60 bg-muted/25">
        <CollapsibleTrigger
          render={
            <button
              type="button"
              className="group/thought flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <span className="inline-flex items-center gap-1.5">
            <BrainIcon aria-hidden className="size-3.5 shrink-0" />
            <T context="AutoSwarm collapsible reasoning section">Reasoning</T>
          </span>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-aria-expanded/thought:rotate-180"
          />
        </CollapsibleTrigger>
        <CollapsiblePanel animate={false}>
          <p className="px-3 pb-3 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap text-muted-foreground">
            {text}
          </p>
        </CollapsiblePanel>
      </div>
    </Collapsible>
  );
}

function ToolBlock({
  block,
}: {
  readonly block: Extract<AutoswarmDisplayBlock, { readonly kind: "tool" }>;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const hasDetails = Boolean(block.input || block.output);
  const Icon = block.toolKind === "execute" ? TerminalIcon : WrenchIcon;
  const displayTitle =
    block.title || gt("Tool", { $context: "AutoSwarm fallback tool call title" });

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="rounded-lg border border-border/70 bg-card/50">
        <CollapsibleTrigger
          disabled={!hasDetails}
          render={
            <button
              type="button"
              className="group/tool flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
            />
          }
        >
          <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <Badge size="sm" variant="secondary">
            {m(TOOL_KIND_LABELS[block.toolKind])}
          </Badge>
          <span className="min-w-0 flex-1 truncate font-mono text-2xs text-foreground/90">
            {displayTitle}
          </span>
          {block.status ? (
            <Badge size="sm" variant={toolStatusVariant(block.status)}>
              {block.status}
            </Badge>
          ) : null}
          {hasDetails ? (
            <ChevronDownIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground transition-transform group-aria-expanded/tool:rotate-180"
            />
          ) : null}
        </CollapsibleTrigger>
        {hasDetails ? (
          <CollapsiblePanel animate={false}>
            <div className="flex flex-col gap-2 border-t border-border/55 px-3 py-2.5">
              {block.input ? (
                <div>
                  <div className="mb-1 text-3xs font-medium text-muted-foreground">
                    <T context="AutoSwarm tool input heading">Input</T>
                  </div>
                  <pre className="max-h-48 overflow-auto rounded-md bg-muted/40 p-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground/85">
                    {block.input}
                  </pre>
                </div>
              ) : null}
              {block.output ? (
                <div>
                  <div className="mb-1 text-3xs font-medium text-muted-foreground">
                    <T context="AutoSwarm tool output heading">Output</T>
                  </div>
                  <pre className="max-h-60 overflow-auto rounded-md bg-muted/40 p-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                    {block.output}
                  </pre>
                </div>
              ) : null}
              {block.truncated ? (
                <p className="text-3xs text-muted-foreground">
                  <T>Tool output truncated by observer cap.</T>
                </p>
              ) : null}
            </div>
          </CollapsiblePanel>
        ) : null}
      </div>
    </Collapsible>
  );
}

export function AutoSwarmStreamView({
  environmentId,
  workspace,
  stream,
  events,
  canLoadOlder,
  loadingOlder,
  olderError,
  oversizedLinesSkipped,
  onLoadOlder,
}: {
  readonly environmentId: EnvironmentId;
  readonly workspace: string | undefined;
  readonly stream: AutoswarmStreamPage;
  readonly events: ReadonlyArray<AutoswarmNormalizedEvent>;
  readonly canLoadOlder: boolean;
  readonly loadingOlder: boolean;
  readonly olderError: string | null;
  readonly oversizedLinesSkipped: number;
  readonly onLoadOlder: () => void;
}) {
  const gt = useGT();
  const blocks = foldAutoswarmStreamEvents(events);

  if (!stream.available) {
    return (
      <div
        data-testid="autoswarm-stream-unavailable"
        className="flex flex-col gap-1.5 rounded-lg border border-dashed border-border/80 bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground"
      >
        <div className="flex items-center gap-1.5 font-medium text-foreground/85">
          <InfoIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span>
            <T>Event stream log is not persisted for this call</T>
          </span>
        </div>
        <p className="leading-relaxed">
          <T>
            With AutoSwarm <code>events.capture</code> set to <code>auto</code>, completed calls for
            providers with native transcripts only keep live logs while running. The prompt,
            approvals, messages, and final result remain available above.
          </T>
        </p>
      </div>
    );
  }

  return (
    <div data-testid="autoswarm-stream-view" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant={stream.source === "live" ? "info" : "secondary"}>
            {stream.source === "live" ? (
              <T context="AutoSwarm stream source badge">Live stream</T>
            ) : (
              <T context="AutoSwarm stream source badge">Captured log</T>
            )}
          </Badge>
          {stream.size > 0 ? (
            <span className="font-mono text-2xs text-muted-foreground tabular-nums">
              {formatAutoswarmBytes(stream.size)}
            </span>
          ) : null}
        </div>

        {canLoadOlder ? (
          <Button
            size="xs"
            variant="outline"
            disabled={loadingOlder}
            onClick={onLoadOlder}
            data-testid="autoswarm-load-older-events"
          >
            <HistoryIcon aria-hidden />
            <span>
              {loadingOlder ? <T>Loading earlier events…</T> : <T>Load earlier events</T>}
            </span>
          </Button>
        ) : null}
      </div>

      {olderError ? (
        <Alert variant="error">
          <AlertTitle>
            <T>Could not load earlier events</T>
          </AlertTitle>
          <AlertDescription>{olderError}</AlertDescription>
        </Alert>
      ) : null}

      {stream.captureTruncated ? (
        <Alert variant="warning" data-testid="autoswarm-capture-truncated">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>
            <T>Event log reached capture limit</T>
          </AlertTitle>
          <AlertDescription>
            <p>
              <T>
                AutoSwarm stopped recording additional stream lines after hitting{" "}
                <code>events.max_call_mb</code>. Earlier captured events remain inspectable.
              </T>
            </p>
          </AlertDescription>
        </Alert>
      ) : null}

      {oversizedLinesSkipped > 0 ? (
        <p className="text-2xs text-muted-foreground">
          <T>
            Skipped <Var>{oversizedLinesSkipped}</Var> oversized stream record(s) exceeding the page
            cap to keep inspection responsive.
          </T>
        </p>
      ) : null}

      {blocks.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-xs text-muted-foreground">
          <T>No normalized events in this stream page yet.</T>
        </p>
      ) : (
        <div className="flex flex-col gap-2.5">
          {blocks.map((block) => {
            switch (block.kind) {
              case "message":
                return (
                  <div
                    key={block.key}
                    className="min-w-0 rounded-lg border border-border/65 bg-background px-3 py-2.5"
                  >
                    <ChatMarkdown text={block.text} cwd={workspace} environmentId={environmentId} />
                  </div>
                );
              case "thought":
                return <ThoughtBlock key={block.key} text={block.text} />;
              case "user":
                return (
                  <div
                    key={block.key}
                    className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-foreground/90"
                  >
                    <div className="mb-1 text-3xs font-semibold text-muted-foreground">
                      <T context="AutoSwarm user turn label">Input</T>
                    </div>
                    <p className="leading-relaxed wrap-anywhere whitespace-pre-wrap">
                      {block.text}
                    </p>
                  </div>
                );
              case "tool":
                return <ToolBlock key={block.key} block={block} />;
              case "plan":
                return (
                  <div
                    key={block.key}
                    className="rounded-lg border border-info/25 bg-info/6 px-3 py-2.5"
                  >
                    <div className="mb-1.5 text-2xs font-semibold text-info-foreground">
                      <T context="AutoSwarm plan event label">Plan</T>
                    </div>
                    <ChatMarkdown text={block.text} cwd={workspace} environmentId={environmentId} />
                  </div>
                );
              case "usage":
                return (
                  <div
                    key={block.key}
                    className="flex flex-wrap items-center gap-2 px-1 font-mono text-3xs text-muted-foreground tabular-nums"
                  >
                    {block.inputTokens !== undefined ? (
                      <span>{gt("In {count}", { count: block.inputTokens.toLocaleString() })}</span>
                    ) : null}
                    {block.outputTokens !== undefined ? (
                      <span>
                        {gt("Out {count}", { count: block.outputTokens.toLocaleString() })}
                      </span>
                    ) : null}
                    {block.cachedTokens !== undefined && block.cachedTokens > 0 ? (
                      <span>
                        {gt("Cached {count}", { count: block.cachedTokens.toLocaleString() })}
                      </span>
                    ) : null}
                    {block.costUsd !== undefined ? <span>${block.costUsd.toFixed(4)}</span> : null}
                  </div>
                );
              case "turn":
                return (
                  <div
                    key={block.key}
                    className="flex items-center gap-2 py-0.5 text-3xs text-muted-foreground"
                  >
                    <span className="h-px flex-1 bg-border/60" />
                    <span>
                      {block.status
                        ? gt("Turn {status}", { status: block.status })
                        : gt("Turn complete")}
                    </span>
                    <span className="h-px flex-1 bg-border/60" />
                  </div>
                );
              case "error":
                return (
                  <div
                    key={block.key}
                    className="rounded-lg border border-error/30 bg-error-surface px-3 py-2 text-xs text-error-foreground"
                  >
                    {block.text}
                  </div>
                );
              case "notice":
                return (
                  <p
                    key={block.key}
                    className="px-1 text-2xs leading-relaxed text-muted-foreground"
                  >
                    {block.text}
                  </p>
                );
            }
          })}
        </div>
      )}
    </div>
  );
}
