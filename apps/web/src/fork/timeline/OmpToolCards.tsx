// fork: structured OMP tool payload cards and read-target links (Wave 2A).

import { canOpenLinksInApp, resolveLinkTarget } from "~/browser/browserLinkTarget";
import { useOpenLink } from "~/browser/useOpenLink";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { resolveExternalWebLinkHost } from "~/components/chat/externalLinkContextMenu";
import { TimelineRowCtx } from "~/components/chat/timelineRowContext";
import { Badge } from "~/components/ui/badge";
import { useClientSettings } from "~/hooks/useSettings";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { cn } from "~/lib/utils";
import { msg, plural, part, T, useGT, useMessages, type Msg } from "gt-react";
import { ExternalLinkIcon, GlobeIcon, ImageIcon, ServerIcon, TerminalIcon } from "lucide-react";
import { Suspense, use } from "react";

import {
  formatSlowToolDuration,
  type OmpDiagnosticSeverity,
  type OmpDiagnosticsMeta,
  type OmpEvalCell,
  type OmpEvalMeta,
  type OmpWaitJobStatus,
  type OmpWaitMeta,
} from "./ompPayloads";

const monoClassName =
  "font-mono text-(length:--font-size-code,var(--text-2xs)) leading-relaxed whitespace-pre-wrap break-words select-text";

function HighlightedCode({ text, language }: { readonly text: string; readonly language: string }) {
  const diffThemeName = useDiffThemeName(useRenderedAppearance());
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const { tokens } = highlighter.codeToTokens(text, { lang: language, theme: diffThemeName });
  return tokens.flatMap((line, lineIndex) => [
    lineIndex > 0 ? "\n" : "",
    ...line.map((token) => (
      <span key={token.offset} style={{ color: token.color }}>
        {token.content}
      </span>
    )),
  ]);
}

function CodeCell({ cell }: { readonly cell: OmpEvalCell }) {
  const plainCode = (
    <pre className={cn("max-h-80 overflow-auto px-2.5 py-2 text-muted-foreground", monoClassName)}>
      {cell.code}
    </pre>
  );
  return (
    <div className="rounded-lg border border-border/65 bg-card/45">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-2.5 py-1.5">
        <TerminalIcon aria-hidden className="size-3 shrink-0 text-icon-muted" />
        {cell.language ? (
          <Badge size="sm" variant="secondary">
            {cell.language}
          </Badge>
        ) : null}
        {cell.title ? (
          <span className="min-w-0 truncate text-2xs text-muted-foreground">{cell.title}</span>
        ) : null}
        {cell.imageCount > 0 ? (
          <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground tabular-nums">
            <ImageIcon aria-hidden className="size-3" />
            {cell.imageCount}
          </span>
        ) : null}
      </div>
      <RenderErrorBoundary fallback={plainCode}>
        <Suspense fallback={plainCode}>
          <pre className={cn("max-h-80 overflow-auto px-2.5 py-2", monoClassName)}>
            <HighlightedCode text={cell.code} language={cell.language ?? "text"} />
          </pre>
        </Suspense>
      </RenderErrorBoundary>
      {cell.output ? (
        <div className="border-t border-border/60 px-2.5 py-2">
          <pre className={cn("max-h-64 overflow-auto text-muted-foreground", monoClassName)}>
            {cell.output}
          </pre>
        </div>
      ) : null}
    </div>
  );
}

export function OmpEvalNotebookCard({ meta }: { readonly meta: OmpEvalMeta }) {
  return (
    <div className="space-y-2">
      {meta.title ? <p className="text-xs font-medium text-foreground">{meta.title}</p> : null}
      {meta.cells.map((cell) => (
        <CodeCell key={cell.id} cell={cell} />
      ))}
    </div>
  );
}

const WAIT_JOB_STATUS: Record<OmpWaitJobStatus, { dotClass: string; label: string | Msg }> = {
  completed: {
    dotClass: "bg-success",
    label: msg({ context: "background job status" })`Completed`,
  },
  running: { dotClass: "bg-info", label: msg({ context: "background job status" })`Running` },
  failed: { dotClass: "bg-destructive", label: msg({ context: "background job status" })`Failed` },
  cancelled: {
    dotClass: "bg-muted-foreground/60",
    label: msg({ context: "background job status" })`Stopped`,
  },
  unknown: {
    dotClass: "bg-muted-foreground/40",
    label: msg({ context: "background job status" })`Unknown`,
  },
};

export function OmpWaitJobsCard({ meta }: { readonly meta: OmpWaitMeta }) {
  const m = useMessages();
  return (
    <div className="space-y-2">
      {meta.interrupted ? (
        <p className="rounded-md border border-warning/30 bg-warning/5 px-2 py-1.5 text-2xs text-warning-foreground">
          <T>The wait was interrupted before every job finished.</T>
        </p>
      ) : null}
      {meta.jobs.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No background jobs.</T>
        </p>
      ) : (
        <ul className="space-y-1.5">
          {meta.jobs.map((job) => {
            const status = WAIT_JOB_STATUS[job.status];
            const duration = formatSlowToolDuration(job.durationMs);
            return (
              <li
                key={job.id}
                className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-border/65 bg-card/45 px-2.5 py-1.5"
              >
                <span aria-hidden className={cn("size-2 shrink-0 rounded-full", status.dotClass)} />
                <span className="min-w-0 flex-1 truncate text-xs text-foreground">{job.label}</span>
                {job.kind ? (
                  <Badge size="sm" variant="outline">
                    {job.kind}
                  </Badge>
                ) : null}
                <span className="shrink-0 text-2xs text-muted-foreground">{m(status.label)}</span>
                {duration ? (
                  <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                    {duration}
                  </span>
                ) : null}
                {job.error ? (
                  <span className="w-full text-2xs text-destructive wrap-anywhere">
                    {job.error}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const DIAGNOSTIC_SEVERITY: Record<
  OmpDiagnosticSeverity,
  { className: string; label: string | Msg }
> = {
  error: {
    className: "text-destructive",
    label: msg({ context: "diagnostic severity" })`Error`,
  },
  warning: {
    className: "text-warning",
    label: msg({ context: "diagnostic severity" })`Warning`,
  },
  info: { className: "text-info", label: msg({ context: "diagnostic severity" })`Info` },
  hint: {
    className: "text-muted-foreground",
    label: msg({ context: "diagnostic severity" })`Hint`,
  },
  unknown: {
    className: "text-muted-foreground",
    label: msg({ context: "diagnostic severity" })`Unknown`,
  },
};

export function OmpDiagnosticsCountBadge({ meta }: { readonly meta: OmpDiagnosticsMeta }) {
  const gt = useGT();
  return (
    <Badge
      size="sm"
      variant={meta.errorCount > 0 ? "error" : meta.warningCount > 0 ? "warning" : "secondary"}
    >
      {gt`${plural(
        { count: meta.diagnostics.length },
        {
          one: part`${{ count: meta.diagnostics.length }} diagnostic`,
          other: part`${{ count: meta.diagnostics.length }} diagnostics`,
        },
      )}`}
    </Badge>
  );
}

export function OmpDiagnosticsCard({ meta }: { readonly meta: OmpDiagnosticsMeta }) {
  const m = useMessages();
  return (
    <div className="rounded-lg border border-border/65 bg-card/45">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-2.5 py-1.5">
        <ServerIcon aria-hidden className="size-3 shrink-0 text-icon-muted" />
        {meta.server ? (
          <Badge size="sm" variant="secondary">
            {meta.server}
          </Badge>
        ) : null}
        {meta.summary ? (
          <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
            {meta.summary}
          </span>
        ) : null}
        <OmpDiagnosticsCountBadge meta={meta} />
      </div>
      {meta.diagnostics.length === 0 ? (
        <p className="px-2.5 py-2 text-xs text-muted-foreground">
          <T>No diagnostics.</T>
        </p>
      ) : (
        <ul className="space-y-1 px-2.5 py-2">
          {meta.diagnostics.map((diagnostic) => {
            const severity = DIAGNOSTIC_SEVERITY[diagnostic.severity];
            return (
              <li
                key={diagnostic.id}
                className="flex min-w-0 items-start gap-2 text-2xs leading-relaxed"
              >
                <span className={cn("shrink-0 font-medium", severity.className)}>
                  {m(severity.label)}
                </span>
                <span className="min-w-0 flex-1 wrap-anywhere text-foreground/85">
                  {diagnostic.message}
                </span>
                {diagnostic.location ? (
                  <span className="shrink-0 font-mono text-muted-foreground">
                    {diagnostic.location}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * A verified http(s) read target as a link. It never requests a third-party favicon, and a click
 * opens the link instead of toggling the row it sits in.
 */
export function OmpWebReadLink({ href }: { readonly href: string }) {
  const ctx = use(TimelineRowCtx);
  const openLink = useOpenLink(ctx.threadRef);
  // Subscribe so the synchronous _blank decision sees hydrated settings, as ChatMarkdown does.
  const linkTargetPreference = useClientSettings((settings) => settings.browserLinkTarget);
  const host = resolveExternalWebLinkHost(href) ?? href;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex min-w-0 shrink-0 items-center gap-1 rounded-full border border-border/65 bg-muted/55 px-1.5 py-0.5 text-2xs text-muted-foreground transition-colors hover:border-border hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={(event) => {
        event.stopPropagation();
        if (
          resolveLinkTarget({
            url: href,
            event,
            preference: linkTargetPreference,
            canOpenInApp: canOpenLinksInApp(ctx.threadRef),
          }) !== "app"
        ) {
          return;
        }
        event.preventDefault();
        void openLink(href, { event }).catch(console.error);
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <GlobeIcon aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 max-w-44 truncate">{host}</span>
      <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
    </a>
  );
}
