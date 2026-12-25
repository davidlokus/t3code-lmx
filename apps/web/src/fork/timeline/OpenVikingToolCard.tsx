// fork: OpenViking memory tool card and collapsed-row label (tool-call-ui-polish).
// Built on the ToolDetailCard surface; any failure or unrecognised output falls back to `rawView`.

import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { T, Var, part, plural, useGT } from "gt-react";
import { BookmarkIcon, ChevronRightIcon, LockIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import type { TurnItemSource } from "~/components/chat/timelineRowContext";
import { Badge } from "~/components/ui/badge";
import { Button, InlineButton } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";

import {
  formatShortVikingUri,
  maskPrivacyTokensForMarkdown,
  openVikingArg,
  openVikingReadUris,
  openVikingRememberEntries,
  parseOpenVikingOutput,
  splitPrivacyTokens,
  type OpenVikingCall,
  type OpenVikingDocument,
  type OpenVikingHit,
  type OpenVikingSection,
  type ParsedVikingUri,
} from "./openvikingPayloads";
import { ToolCopyButton, ToolDetailCard, ToolDetailSection } from "./ToolDetailCard";

type Gt = ReturnType<typeof useGT>;

const monoClassName =
  "font-mono text-(length:--font-size-code,var(--text-2xs)) leading-relaxed whitespace-pre-wrap break-words select-text";
const SNIPPET_CLAMP_CHARS = 180;

function PrivacyText({ text }: { readonly text: string }) {
  const gt = useGT();
  return splitPrivacyTokens(text).map((segment, index) =>
    segment.kind === "text" ? (
      segment.text
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- segments of one immutable string
      <Badge key={index} size="sm" variant="outline">
        <LockIcon aria-hidden />
        {gt({ context: "privacy placeholder" })`Redacted`}
      </Badge>
    ),
  );
}

function VikingUriLabel({
  uri,
  className,
}: {
  readonly uri: ParsedVikingUri;
  readonly className?: string;
}) {
  return (
    <SharedTooltipTrigger
      render={<span className={cn("inline-flex min-w-0 items-baseline gap-1", className)} />}
      label={uri.fullUri}
      variant="path"
    >
      {uri.category ? (
        <span className="shrink-0 text-muted-foreground/80">{uri.category}</span>
      ) : null}
      <span className="min-w-0 truncate text-foreground/90">{uri.shortTitle}</span>
    </SharedTooltipTrigger>
  );
}

function MarkdownBody({ text, cwd }: { readonly text: string; readonly cwd: string | undefined }) {
  const gt = useGT();
  const redacted = gt({ context: "privacy placeholder" })`Redacted`;
  return (
    <ChatMarkdown
      text={maskPrivacyTokensForMarkdown(text, redacted)}
      cwd={cwd}
      className="text-xs leading-relaxed"
    />
  );
}

function ReadDocuments({
  documents,
  cwd,
}: {
  readonly documents: ReadonlyArray<OpenVikingDocument>;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState<ReadonlySet<number>>(
    () => new Set(documents.length > 0 ? [0] : []),
  );
  const toggle = (index: number) =>
    setOpen((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  return (
    <div className="space-y-2">
      {documents.length > 1 ? (
        <div className="flex min-w-0 flex-wrap gap-1">
          {documents.map((document, index) => (
            <SharedTooltipTrigger
              key={document.fullUri}
              label={document.fullUri}
              variant="path"
              render={
                <Badge
                  size="sm"
                  variant={open.has(index) ? "secondary" : "outline"}
                  render={
                    <button
                      type="button"
                      aria-pressed={open.has(index)}
                      onClick={() => toggle(index)}
                    />
                  }
                />
              }
            >
              {document.category ? (
                <span className="text-muted-foreground">{document.category}</span>
              ) : null}
              <span className="max-w-44 truncate">{document.shortTitle}</span>
            </SharedTooltipTrigger>
          ))}
        </div>
      ) : null}
      <ul className="space-y-1.5">
        {documents.map((document, index) => {
          const expanded = open.has(index);
          return (
            <li key={document.fullUri} className="min-w-0 rounded-md border border-border/55">
              <button
                type="button"
                aria-expanded={expanded}
                aria-label={
                  expanded
                    ? gt`Collapse ${{ title: document.shortTitle }}`
                    : gt`Expand ${{ title: document.shortTitle }}`
                }
                onClick={() => toggle(index)}
                className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-2xs transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    "size-3 shrink-0 text-icon-muted transition-transform duration-150",
                    expanded && "rotate-90",
                  )}
                />
                <VikingUriLabel uri={document} className="flex-1" />
              </button>
              {expanded ? (
                <div className="max-h-72 overflow-auto border-t border-border/55 px-2.5 py-1.5">
                  {document.markdown ? (
                    <MarkdownBody text={document.markdown} cwd={cwd} />
                  ) : (
                    <p className="text-2xs text-muted-foreground italic">
                      <T>Empty document.</T>
                    </p>
                  )}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function HitSnippet({ snippet }: { readonly snippet: string }) {
  const [expanded, setExpanded] = useState(false);
  if (!snippet) return null;
  const long = snippet.length > SNIPPET_CLAMP_CHARS || snippet.split("\n").length > 2;
  return (
    <div className="min-w-0">
      <p
        className={cn(
          "text-2xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted-foreground",
          long && !expanded && "line-clamp-2",
        )}
      >
        <PrivacyText text={snippet} />
      </p>
      {long ? (
        <div className="text-3xs">
          <InlineButton tone="muted" onClick={() => setExpanded(!expanded)}>
            {expanded ? <T>Show less</T> : <T>Show more</T>}
          </InlineButton>
        </div>
      ) : null}
    </div>
  );
}

function SearchHits({ hits }: { readonly hits: ReadonlyArray<OpenVikingHit> }) {
  if (hits.length === 0) {
    return (
      <p className="text-2xs text-muted-foreground italic">
        <T>No matching memories.</T>
      </p>
    );
  }
  return (
    <ul className="space-y-1.5">
      {hits.map((hit, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- the same URI can rank twice
        <li key={`${hit.fullUri}:${index}`} className="flex min-w-0 items-start gap-2">
          <span className="w-10 shrink-0 pt-px text-right tabular-nums">
            {hit.score ? (
              <Badge size="sm" variant="secondary">
                {hit.score}
              </Badge>
            ) : null}
          </span>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex min-w-0 flex-wrap items-baseline gap-1 text-2xs">
              <VikingUriLabel uri={hit} className="max-w-full" />
              {hit.contextType && hit.contextType !== "memory" ? (
                <Badge size="sm" variant="outline">
                  {hit.contextType}
                </Badge>
              ) : null}
              {hit.tags.slice(0, 3).map((tag) => (
                <Badge key={tag} size="sm" variant="outline">
                  {tag}
                </Badge>
              ))}
            </div>
            <HitSnippet snippet={hit.snippet} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function RulesBody({
  section,
  cwd,
}: {
  readonly section: Extract<OpenVikingSection, { kind: "rule_search" }>;
  readonly cwd: string | undefined;
}) {
  const [showProtocol, setShowProtocol] = useState(false);
  const rest =
    section.ruleCount === 0
      ? section.rulesBody.replace(/^Matched 0 active Rule\(s\)\.\s*/u, "").trim()
      : section.rulesBody;
  return (
    <div className="space-y-1.5">
      {section.ruleCount === 0 ? (
        <div className="space-y-0.5">
          <p className="text-2xs text-muted-foreground">
            <T>No matching rules.</T>
          </p>
          {rest ? <p className="text-3xs text-muted-foreground/80 wrap-anywhere">{rest}</p> : null}
        </div>
      ) : (
        <MarkdownBody text={section.rulesBody} cwd={cwd} />
      )}
      {section.protocolText ? (
        <div className="text-3xs">
          <InlineButton
            tone="muted"
            aria-expanded={showProtocol}
            onClick={() => setShowProtocol(!showProtocol)}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3 transition-transform duration-150",
                showProtocol && "rotate-90",
              )}
            />
            <T>Application protocol</T>
          </InlineButton>
          {showProtocol ? (
            <p className={cn("mt-1 text-muted-foreground", monoClassName)}>
              {section.protocolText}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function HelpBody({ text }: { readonly text: string }) {
  const [open, setOpen] = useState(false);
  const firstLine = text.split("\n", 1)[0] ?? "";
  return (
    <div className="min-w-0 text-2xs">
      <InlineButton
        tone="muted"
        className="max-w-full"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform duration-150", open && "rotate-90")}
        />
        <span className="min-w-0 truncate">{firstLine}</span>
      </InlineButton>
      {open ? (
        <pre className={cn("mt-1 max-h-72 overflow-auto text-muted-foreground", monoClassName)}>
          {text}
        </pre>
      ) : null}
    </div>
  );
}

function sectionLabel(section: OpenVikingSection, gt: Gt): string {
  switch (section.kind) {
    case "read":
      return gt({ context: "tool call section heading" })`Memories`;
    case "search":
      return gt({ context: "tool call section heading" })`Results`;
    case "rule_search":
      return gt({ context: "tool call section heading" })`Rules`;
    case "remember":
      return gt({ context: "tool call section heading" })`Receipt`;
    case "help":
      return gt({ context: "tool call section heading" })`Usage`;
    case "text":
      return gt({ context: "tool call section heading" })`Output`;
  }
}

function SectionView({
  section,
  cwd,
}: {
  readonly section: OpenVikingSection;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const meta =
    section.kind === "search" && section.totalCount !== null ? (
      <span className="text-3xs text-muted-foreground tabular-nums">
        {gt`${plural(
          { count: section.totalCount },
          {
            one: part`${{ count: section.totalCount }} hit`,
            other: part`${{ count: section.totalCount }} hits`,
          },
        )}`}
      </span>
    ) : section.kind === "read" ? (
      <span className="text-3xs text-muted-foreground tabular-nums">
        {section.documents.length}
      </span>
    ) : section.kind === "help" ? (
      <Badge size="sm" variant="outline">
        {section.tool}
      </Badge>
    ) : null;
  return (
    <ToolDetailSection label={sectionLabel(section, gt)} meta={meta} scroll="none">
      {section.kind === "read" ? <ReadDocuments documents={section.documents} cwd={cwd} /> : null}
      {section.kind === "search" ? <SearchHits hits={section.hits} /> : null}
      {section.kind === "rule_search" ? <RulesBody section={section} cwd={cwd} /> : null}
      {section.kind === "remember" ? (
        <p className="text-2xs text-muted-foreground wrap-anywhere">{section.receipt}</p>
      ) : null}
      {section.kind === "help" ? <HelpBody text={section.text} /> : null}
      {section.kind === "text" ? (
        <pre className={cn("max-h-72 overflow-auto text-muted-foreground", monoClassName)}>
          <PrivacyText text={section.text} />
        </pre>
      ) : null}
    </ToolDetailSection>
  );
}

function CallSummary({ call }: { readonly call: OpenVikingCall }) {
  const gt = useGT();
  const query = openVikingArg(call, "query");
  const targetUri = openVikingArg(call, "target_uri");
  const taskContext = openVikingArg(call, "task_context");
  if (call.kind === "search" && query) {
    return (
      <ToolDetailSection
        label={gt({ context: "tool call section heading" })`Query`}
        meta={
          targetUri ? (
            <VikingUriLabel
              uri={formatShortVikingUri(targetUri)}
              className="text-3xs normal-case tracking-normal"
            />
          ) : null
        }
        copyText={query}
        copyLabel={gt`Copy query`}
        scroll="input"
      >
        <p className="text-xs text-foreground/90 wrap-anywhere">{query}</p>
      </ToolDetailSection>
    );
  }
  if (call.kind === "rule_search" && taskContext) {
    return (
      <ToolDetailSection
        label={gt({ context: "tool call section heading" })`Task context`}
        copyText={taskContext}
        copyLabel={gt`Copy task context`}
        scroll="input"
      >
        <p className="text-2xs leading-relaxed text-foreground/85 wrap-anywhere">{taskContext}</p>
      </ToolDetailSection>
    );
  }
  if (call.kind === "batch" || call.kind === "generic") {
    return (
      <ToolDetailSection
        label={gt({ context: "tool call section heading" })`Operations`}
        scroll="input"
      >
        <ul className="space-y-1">
          {call.ops.map((op, index) => {
            const opReadCount = op.kind === "read" ? opReadUriCount(op.args) : 0;
            const detail =
              op.kind === "read"
                ? opReadCount > 0
                  ? gt`${plural(
                      { count: opReadCount },
                      {
                        one: part`${{ count: opReadCount }} memory`,
                        other: part`${{ count: opReadCount }} memories`,
                      },
                    )}`
                  : null
                : (openVikingArgOf(op.args, "query") ??
                  openVikingArgOf(op.args, "task_context") ??
                  openVikingArgOf(op.args, "uri") ??
                  openVikingArgOf(op.args, "pattern"));
            return (
              // oxlint-disable-next-line react/no-array-index-key -- ops keep their call order
              <li key={index} className="flex min-w-0 items-center gap-1.5 text-2xs">
                <Badge size="sm" variant="secondary">
                  {op.name}
                </Badge>
                {op.help ? (
                  <Badge size="sm" variant="outline">
                    --help
                  </Badge>
                ) : null}
                {op.exitCode !== null && op.exitCode !== 0 ? (
                  <Badge size="sm" variant="error">
                    <T>
                      exit <Var>{op.exitCode}</Var>
                    </T>
                  </Badge>
                ) : null}
                {detail && !op.help ? (
                  <span className="min-w-0 truncate text-muted-foreground">{detail}</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      </ToolDetailSection>
    );
  }
  return null;
}

function opReadUriCount(args: Readonly<Record<string, unknown>>): number {
  const uris = args["uris"];
  if (Array.isArray(uris)) {
    return uris.filter((entry) => typeof entry === "string" && entry.trim().length > 0).length;
  }
  return openVikingArgOf(args, "uri") !== null ? 1 : 0;
}

function openVikingArgOf(args: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = args[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function RememberSection({
  call,
  receipt,
}: {
  readonly call: OpenVikingCall;
  readonly receipt: Extract<OpenVikingSection, { kind: "remember" }> | undefined;
}) {
  const gt = useGT();
  const entries = openVikingRememberEntries(call);
  if (entries.length === 0 && receipt === undefined) return null;
  return (
    <ToolDetailSection
      label={gt({ context: "tool call section heading" })`Saved`}
      copyText={entries.map((entry) => entry.content).join("\n\n") || null}
      copyLabel={gt`Copy memory`}
      scroll="output"
    >
      <div className="space-y-2">
        {entries.map((entry, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- entries keep their submitted order
          <div key={index} className="min-w-0 space-y-0.5">
            {entry.role && entries.length > 1 ? (
              <Badge size="sm" variant="outline">
                {entry.role}
              </Badge>
            ) : null}
            <p className="text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground/90">
              <PrivacyText text={entry.content} />
            </p>
          </div>
        ))}
        {receipt ? (
          <p className="text-3xs text-muted-foreground">
            {receipt.taskId ? (
              <T>
                Submitted for background extraction · <Var>{receipt.taskId}</Var>
              </T>
            ) : (
              <T>Submitted for background extraction</T>
            )}
          </p>
        ) : null}
      </div>
    </ToolDetailSection>
  );
}

function FooterNotices({
  notes,
  uriGuardNotice,
  sourceFooter,
}: {
  readonly notes: ReadonlyArray<string>;
  readonly uriGuardNotice: string | null;
  readonly sourceFooter: string | null;
}) {
  const [guardOpen, setGuardOpen] = useState(false);
  if (notes.length === 0 && uriGuardNotice === null && sourceFooter === null) return null;
  return (
    <div className="space-y-1 bg-muted/15 px-2.5 py-1.5 text-3xs text-muted-foreground">
      {notes.map((note) => (
        <p key={note} className="wrap-anywhere">
          {note}
        </p>
      ))}
      {uriGuardNotice ? (
        <div data-openviking-uri-guard="">
          <InlineButton
            tone="muted"
            aria-expanded={guardOpen}
            onClick={() => setGuardOpen(!guardOpen)}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3 transition-transform duration-150", guardOpen && "rotate-90")}
            />
            <T>Plugin notice (URI guard)</T>
          </InlineButton>
          {guardOpen ? (
            <p className={cn("mt-1 text-muted-foreground", monoClassName)}>{uriGuardNotice}</p>
          ) : null}
        </div>
      ) : null}
      {sourceFooter ? <p className="text-muted-foreground/80">{sourceFooter}</p> : null}
    </div>
  );
}

function hasStructuredView(call: OpenVikingCall, sections: ReadonlyArray<OpenVikingSection>) {
  return (
    sections.some((section) => section.kind !== "text") ||
    openVikingRememberEntries(call).length > 0
  );
}

function OpenVikingCardView(props: {
  readonly call: OpenVikingCall;
  readonly output: string | null;
  readonly outputPending: boolean;
  readonly cwd: string | undefined;
  readonly rawView: ReactNode;
}) {
  const gt = useGT();
  const { call, output } = props;
  const parsed = parseOpenVikingOutput(output);
  const structured = hasStructuredView(call, parsed.sections);
  const [rawChoice, setRawChoice] = useState<boolean | null>(null);
  const raw = rawChoice ?? (call.failed || (output !== null && !structured));
  const opNames = [...new Set(call.ops.map((op) => op.name))];
  const remember = parsed.sections.find(
    (section): section is Extract<OpenVikingSection, { kind: "remember" }> =>
      section.kind === "remember",
  );
  const hasRememberOp = call.ops.some((op) => op.kind === "remember" && !op.help);
  const copyText = output ?? call.command;
  return (
    <ToolDetailCard failed={call.failed} data-openviking-card={call.kind}>
      <div className="flex min-h-7 min-w-0 items-center justify-between gap-2 bg-muted/25 px-2.5 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <BookmarkIcon aria-hidden className="size-3 shrink-0 text-icon-muted" />
          <span className="shrink-0 text-2xs font-medium text-foreground/85">OpenViking</span>
          {opNames.slice(0, 4).map((name) => (
            <Badge key={name} size="sm" variant="secondary">
              {name}
            </Badge>
          ))}
          {call.exitCode !== null && call.exitCode !== 0 ? (
            <Badge size="sm" variant="error">
              <T>
                exit <Var>{call.exitCode}</Var>
              </T>
            </Badge>
          ) : null}
          {call.intent ? (
            <span className="min-w-0 truncate text-2xs text-muted-foreground">{call.intent}</span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            size="micro"
            variant="ghost-muted"
            aria-pressed={raw}
            onClick={(event) => {
              event.stopPropagation();
              setRawChoice(!raw);
            }}
          >
            {gt({ context: "toggle showing unformatted tool output" })`Raw`}
          </Button>
          {copyText ? <ToolCopyButton text={copyText} label={gt`Copy output`} /> : null}
        </div>
      </div>
      {raw ? (
        <div className="p-1.5">{props.rawView}</div>
      ) : (
        <>
          <CallSummary call={call} />
          {hasRememberOp ? <RememberSection call={call} receipt={remember} /> : null}
          {output === null ? (
            props.outputPending ? (
              <p className="px-2.5 py-2 text-2xs text-muted-foreground italic">
                <T>Loading output…</T>
              </p>
            ) : null
          ) : (
            parsed.sections
              .filter((section) => !(hasRememberOp && section.kind === "remember"))
              .map((section, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- sections keep output order
                <SectionView key={index} section={section} cwd={props.cwd} />
              ))
          )}
          <FooterNotices
            notes={parsed.notes}
            uriGuardNotice={parsed.uriGuardNotice}
            sourceFooter={parsed.sourceFooter}
          />
        </>
      )}
    </ToolDetailCard>
  );
}

function StreamedOpenVikingCard(props: {
  readonly call: OpenVikingCall;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly commandOutputSource: TurnItemSource["commandOutput"] | undefined;
  readonly cwd: string | undefined;
  readonly rawView: ReactNode;
}) {
  const input = { threadId: props.threadId, itemId: props.itemId };
  const { data, error } = useEnvironmentQuery<CommandOutputView, unknown>(
    props.commandOutputSource
      ? props.commandOutputSource(input)
      : orchestrationEnvironment.v2.commandOutput({ environmentId: props.environmentId, input }),
  );
  // A running or errored stream delegates to the live terminal panel so errors never spin forever.
  if (data?.running || error) return props.rawView;
  return (
    <OpenVikingCardView
      call={props.call}
      output={data ? data.output.text : null}
      outputPending={data === null}
      cwd={props.cwd}
      rawView={props.rawView}
    />
  );
}

export function OpenVikingToolCard(props: {
  readonly call: OpenVikingCall;
  readonly output: string | null;
  readonly outputPending: boolean;
  readonly cwd: string | undefined;
  readonly rawView: ReactNode;
  readonly streamsOutput?: boolean;
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
  readonly itemId?: TurnItemId;
  readonly commandOutputSource?: TurnItemSource["commandOutput"] | undefined;
}) {
  if (props.streamsOutput && props.environmentId && props.threadId && props.itemId) {
    return (
      <StreamedOpenVikingCard
        call={props.call}
        environmentId={props.environmentId}
        threadId={props.threadId}
        itemId={props.itemId}
        commandOutputSource={props.commandOutputSource}
        cwd={props.cwd}
        rawView={props.rawView}
      />
    );
  }
  return (
    <OpenVikingCardView
      call={props.call}
      output={props.output}
      outputPending={props.outputPending}
      cwd={props.cwd}
      rawView={props.rawView}
    />
  );
}

/** The collapsed row's semantic label, such as "Read 3 memories" or "Checked rules". */
export function openVikingRowLabel(call: OpenVikingCall, gt: Gt): string {
  switch (call.kind) {
    case "read": {
      const count = openVikingReadUris(call).length;
      return count === 0
        ? gt`Read memory`
        : gt`${plural(
            { count },
            { one: part`Read ${{ count }} memory`, other: part`Read ${{ count }} memories` },
          )}`;
    }
    case "search": {
      const query = openVikingArg(call, "query");
      return query ? gt`Searched memory “${{ query }}”` : gt`Searched memory`;
    }
    case "rule_search":
      return gt`Checked rules`;
    case "remember":
      return gt`Saved memory`;
    case "help":
      return gt`OpenViking help`;
    case "batch": {
      const count = call.ops.length;
      return gt`${plural(
        { count },
        {
          one: part`${{ count }} memory operation`,
          other: part`${{ count }} memory operations`,
        },
      )}`;
    }
    case "generic":
      return gt`OpenViking ${{ operation: call.ops[0]?.name ?? "" }}`;
  }
}

/** Intent, or short memory pills when the agent gave no intent, after the collapsed row label. */
export function OpenVikingRowDetail({ call }: { readonly call: OpenVikingCall }) {
  if (call.intent) {
    return <span className="min-w-0 truncate text-muted-foreground/85">{call.intent}</span>;
  }
  const uris = call.kind === "read" ? openVikingReadUris(call) : [];
  if (uris.length === 0) return null;
  return (
    <span className="flex min-w-0 shrink items-baseline gap-1 overflow-hidden">
      {uris.slice(0, 2).map((uri) => {
        const parsed = formatShortVikingUri(uri);
        return (
          <SharedTooltipTrigger
            key={uri}
            label={uri}
            variant="path"
            render={
              <span className="inline-flex min-w-0 shrink items-center rounded-full border border-border/65 bg-muted/55 px-1.5 py-0.5 text-2xs text-muted-foreground" />
            }
          >
            <span className="min-w-0 max-w-40 truncate">{parsed.shortTitle}</span>
          </SharedTooltipTrigger>
        );
      })}
      {uris.length > 2 ? (
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          +{uris.length - 2}
        </span>
      ) : null}
    </span>
  );
}
