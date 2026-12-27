import { T, Var, useGT, useMessages } from "gt-react";
import { systemNoticeLabel } from "@t3tools/client-runtime/contract-labels";
import type { ToolCallDiffTarget } from "../../diffPanelStore";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  fileReadExcerpt,
  fileSearchFailureText,
  isJsonToolText,
  toolArgumentLanguage,
  toolCallLines,
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
  turnItemOutputImages,
  turnItemOutputText,
} from "@t3tools/client-runtime/work-log/item-detail";
import {
  providerErrorPresentation,
  translateForkNotice,
} from "@t3tools/client-runtime/work-log/presentation";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { ExternalLinkIcon } from "lucide-react";
import { Badge } from "../ui/badge";
import { memo, type ReactNode, Suspense, use } from "react";

import { canOpenLinksInApp, resolveLinkTarget } from "../../browser/browserLinkTarget";
import { useOpenLink } from "../../browser/useOpenLink";
import { isElectron } from "../../env";
import { useClientSettings } from "../../hooks/useSettings";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { useDiffThemeName } from "../../lib/diffRendering";
import { getSyntaxHighlighterPromise } from "../../lib/syntaxHighlighting";
import { useTurnItemDetail } from "../../state/queries";
import { Button } from "../ui/button";
import ChatMarkdown from "../ChatMarkdown";
import { ChatMarkdownAssetImage } from "./ChatMarkdownMedia";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { FileReadResult } from "./FileReadResult";
import { FileSearchResults } from "./FileSearchResults";
import {
  CommandOutputNotice,
  CommandOutputPanel,
  useCommandOutputStreaming,
} from "./CommandOutputPanel";
import { resolveExternalWebLinkHref } from "./externalLinkContextMenu";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import { ShellCommandBlock } from "./ShellCommandBlock";
import type { TurnItemSource } from "./timelineRowContext";
import {
  fileChangeInspectorPaths,
  fileReadNotFoundText,
  fileSearchInspectorShowsPattern,
  labelNamesFile,
} from "./V2ItemInspector.logic";
// fork:
import { TodoStepList } from "~/fork/timeline/TodoTimelineCard";
import { ReasoningTraceRail } from "~/fork/timeline/ReasoningTimelineView";
import {
  extractOmpDiagnosticsMeta,
  extractOmpEvalMeta,
  extractOmpWaitMeta,
} from "~/fork/timeline/ompPayloads";
import {
  OmpDiagnosticsCard,
  OmpEvalNotebookCard,
  OmpWaitJobsCard,
} from "~/fork/timeline/OmpToolCards";
import {
  ToolDetailCard,
  ToolDetailSection,
  ToolKeyValueArgs,
} from "~/fork/timeline/ToolDetailCard";
import { detectOpenVikingCall } from "~/fork/timeline/openvikingPayloads";
import { OpenVikingToolCard } from "~/fork/timeline/OpenVikingToolCard";

interface V2ItemInspectorProps {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
  readonly cwd?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly onOpenToolDiff?: ((target: ToolCallDiffTarget) => void) | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  readonly source?: TurnItemSource | undefined;
  readonly rowLabel?: string | undefined;
}

function jsonWithWrapPoints(text: string): ReactNode {
  if (!/[,:]/u.test(text)) return text;
  const parts: ReactNode[] = [];
  let start = 0;
  for (const { index } of text.matchAll(/[,:](?!\s)/gu)) {
    const end = index + 1;
    parts.push(text.slice(start, end), <wbr key={end} />);
    start = end;
  }
  parts.push(text.slice(start));
  return parts;
}

function SyntaxTokens({
  text,
  language,
}: {
  readonly text: string;
  readonly language: "json" | "typescript" | "html";
}) {
  const diffThemeName = useDiffThemeName(useRenderedAppearance());
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const { tokens } = highlighter.codeToTokens(text, {
    lang: language,
    theme: diffThemeName,
  });
  return tokens.flatMap((line, lineIndex) => [
    lineIndex > 0 ? "\n" : "",
    ...line.map((token) => (
      <span key={token.offset} style={{ color: token.color }}>
        {language === "json" ? jsonWithWrapPoints(token.content) : token.content}
      </span>
    )),
  ]);
}

const monoClassName =
  "font-mono text-(length:--font-size-code,var(--text-2xs)) leading-relaxed whitespace-pre-wrap break-words select-text";

function StructuredValue({
  value,
  highlightJson = false,
  language,
  inline = false,
}: {
  readonly value: unknown;
  readonly highlightJson?: boolean;
  readonly language?: "typescript" | "html" | "json";
  readonly inline?: boolean;
}) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (!text) return null;
  const syntax = language ?? (highlightJson && isJsonToolText(text) ? "json" : undefined);
  const fallback = syntax === "json" ? jsonWithWrapPoints(text) : text;
  const Tag = inline ? "span" : "pre";
  return (
    <Tag
      className={
        inline ? undefined : cn("max-h-80 overflow-auto text-muted-foreground", monoClassName)
      }
    >
      {syntax ? (
        <RenderErrorBoundary fallback={fallback}>
          <Suspense fallback={fallback}>
            <SyntaxTokens text={text} language={syntax} />
          </Suspense>
        </RenderErrorBoundary>
      ) : (
        fallback
      )}
    </Tag>
  );
}

function useFetchedTurnItem(
  projectedItem: OrchestrationV2ProjectedTurnItem,
  environmentId: EnvironmentId,
  source: TurnItemSource | undefined,
  skip = false,
) {
  const wireItem = projectedItem.item;
  const fetches = !skip && turnItemNeedsDetailFetch(wireItem);
  const detail = useTurnItemDetail(
    fetches
      ? {
          environmentId,
          threadId: projectedItem.sourceThreadId,
          itemId: projectedItem.sourceItemId,
          revision: turnItemDetailRevision(wireItem),
        }
      : null,
    source?.detail,
  );
  const fetchedItem = detail.data?.item;
  const item = fetchedItem?.type === wireItem.type ? fetchedItem : wireItem;
  return {
    item,
    output: {
      output: turnItemOutputText(item),
      images: turnItemOutputImages(item),
      environmentId,
      pending: item === wireItem && detail.isPending,
      unavailable: item === wireItem && detail.data?.item === null,
      error: item === wireItem ? detail.error : null,
      empty: fetches && item !== wireItem,
    },
  };
}

interface ToolOutputState {
  readonly output: string | null;
  readonly images: ReturnType<typeof turnItemOutputImages>;
  readonly environmentId: EnvironmentId;
  readonly pending: boolean;
  readonly unavailable: boolean;
  readonly error: string | null;
  readonly empty: boolean;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}

function ToolOutputImages(props: ToolOutputState) {
  const gt = useGT();
  return props.images.map((resource) => (
    <ChatMarkdownAssetImage
      key={resource.index}
      environmentId={props.environmentId}
      resource={resource}
      alt={gt`Tool output image`}
      maxHeightRem={16}
      onImageExpand={props.onImageExpand}
    />
  ));
}

export function TurnItemDetailStatus(props: {
  readonly pending: boolean;
  readonly error: string | null;
  readonly unavailable?: boolean;
}) {
  const gt = useGT();
  if (props.pending) {
    return (
      <div className="text-muted-foreground text-xs italic">
        <T>Loading output…</T>
      </div>
    );
  }
  if (props.unavailable) {
    return (
      <div className="text-muted-foreground text-xs italic">
        {gt`Output is no longer available.`}
      </div>
    );
  }
  if (props.error) {
    return (
      <div className="text-destructive text-xs">
        <T>
          Couldn&apos;t load output: <Var>{props.error}</Var>
        </T>
      </div>
    );
  }
  return null;
}

function ToolOutput(props: ToolOutputState) {
  const gt = useGT();
  return props.output ? (
    <StructuredValue value={props.output} highlightJson />
  ) : props.pending ? (
    <div className="text-muted-foreground italic">
      <T>Loading output…</T>
    </div>
  ) : props.unavailable ? (
    <div className="text-muted-foreground italic">{gt`Output is no longer available.`}</div>
  ) : props.error ? (
    <div className="text-destructive">
      <T>
        Couldn&apos;t load output: <Var>{props.error}</Var>
      </T>
    </div>
  ) : props.empty && props.images.length === 0 ? (
    <div className="text-muted-foreground italic">
      <T>No output.</T>
    </div>
  ) : null;
}

export function FetchedToolOutput(props: {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
  readonly fileRead: boolean;
  readonly cwd: string | undefined;
  readonly workspaceRoot: string | undefined;
  readonly fallbackBody: ReactNode;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  readonly source?: TurnItemSource | undefined;
  readonly showsViewedImage?: boolean;
}) {
  const { item, output } = useFetchedTurnItem(
    props.projectedItem,
    props.environmentId,
    props.source,
  );
  const excerpt =
    props.fileRead && !props.showsViewedImage && output.images.length === 0
      ? fileReadExcerpt(item)
      : null;
  if (excerpt) return <FileReadResult excerpt={excerpt} workspaceRoot={props.workspaceRoot} />;

  const missingFile = props.fileRead ? fileReadNotFoundText(item, output.output, props.cwd) : null;
  if (missingFile && output.images.length === 0) {
    return <p className={cn(monoClassName, "wrap-anywhere text-destructive")}>{missingFile}</p>;
  }

  const showFallback = !(props.fileRead && item.status === "failed" && output.pending);
  return (
    <>
      {showFallback ? props.fallbackBody : null}
      <div className={cn("mt-1.5 space-y-1.5", monoClassName)}>
        <ToolOutputImages {...output} onImageExpand={props.onImageExpand} />
        <ToolOutput
          {...output}
          empty={output.empty && !props.showsViewedImage}
          onImageExpand={props.onImageExpand}
        />
      </div>
    </>
  );
}

function WebSearchResultLink(props: {
  readonly href: string;
  readonly threadRef: ScopedThreadRef;
  readonly children: ReactNode;
}) {
  const openLink = useOpenLink(props.threadRef);
  // Subscribe so the synchronous _blank decision sees hydrated settings, as ChatMarkdown does.
  const linkTargetPreference = useClientSettings((settings) => settings.browserLinkTarget);
  return (
    <a
      href={props.href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
      onClick={(event) => {
        if (
          resolveLinkTarget({
            url: props.href,
            event,
            preference: linkTargetPreference,
            canOpenInApp: canOpenLinksInApp(props.threadRef),
          }) !== "app" &&
          // Chromium downloads Alt-clicked links, so desktop sends them to the system browser itself.
          !(isElectron && event.altKey)
        ) {
          return;
        }
        event.preventDefault();
        void openLink(props.href, { event }).catch(console.error);
      }}
    >
      {props.children}
      <ExternalLinkIcon className="size-3" />
    </a>
  );
}

function ExitCodeBadge({ exitCode }: { readonly exitCode: number | undefined }) {
  return exitCode !== undefined && exitCode !== 0 ? (
    <Badge size="sm" variant="error">
      <T>
        exit <Var>{exitCode}</Var>
      </T>
    </Badge>
  ) : null;
}

function toolInputCopyText(input: unknown): string | null {
  if (input === undefined || input === null) return null;
  return typeof input === "string" ? input : (JSON.stringify(input, null, 2) ?? null);
}

// fork: command and tool calls render as one segmented card (tool-call-ui-polish).
function ToolCallBody(
  props: ToolOutputState & {
    readonly command?: string;
    readonly args?: unknown;
    readonly tool?: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>;
    readonly exitCode?: number | undefined;
    readonly failed?: boolean;
    /** Set when the provider cut the output: where the whole log is, or null when it kept none. */
    readonly savedOutputPath?: string | null | undefined;
    /** Replaces fetched output and owns its own scroller. */
    readonly outputSlot?: ReactNode;
  },
) {
  const gt = useGT();
  const call = toolCallLines({ command: props.command, args: props.args });
  const failed = props.failed === true || (props.exitCode !== undefined && props.exitCode !== 0);
  const showsOutput =
    props.outputSlot !== undefined ||
    Boolean(props.output) ||
    props.pending ||
    props.unavailable ||
    props.error !== null ||
    props.empty ||
    props.savedOutputPath !== undefined ||
    props.images.length > 0 ||
    (props.exitCode !== undefined && props.exitCode !== 0);
  return (
    <ToolDetailCard failed={failed} className={monoClassName}>
      {call.command ? (
        <ToolDetailSection
          label={gt({ context: "tool call section heading" })`Command`}
          copyText={props.command}
          copyLabel={gt`Copy command`}
          scroll="input"
        >
          <ShellCommandBlock command={call.command}>{null}</ShellCommandBlock>
        </ToolDetailSection>
      ) : null}
      {call.args ? (
        <ToolDetailSection
          label={gt({ context: "tool call section heading" })`Input`}
          copyText={toolInputCopyText(props.args)}
          copyLabel={gt`Copy input`}
          scroll="input"
        >
          <ToolKeyValueArgs
            rows={call.args.map((argument) => {
              const language = toolArgumentLanguage(argument, props.tool);
              return {
                key: argument.key,
                value: language ? (
                  <StructuredValue
                    value={argument.text}
                    language={language}
                    inline={argument.inlineJson}
                  />
                ) : (
                  argument.text
                ),
              };
            })}
          />
        </ToolDetailSection>
      ) : null}
      {call.argsText ? (
        <ToolDetailSection
          label={gt({ context: "tool call section heading" })`Input`}
          copyText={call.argsText}
          copyLabel={gt`Copy input`}
          scroll="input"
        >
          <StructuredValue value={call.argsText} highlightJson />
        </ToolDetailSection>
      ) : null}
      {showsOutput ? (
        <ToolDetailSection
          label={gt({ context: "tool call section heading" })`Output`}
          meta={<ExitCodeBadge exitCode={props.exitCode} />}
          copyText={props.outputSlot === undefined ? props.output : null}
          copyLabel={gt`Copy output`}
          failed={failed}
          scroll="none"
          className="space-y-1.5"
        >
          <ToolOutputImages {...props} />
          {props.outputSlot ?? (
            <>
              <ToolOutput {...props} />
              {props.savedOutputPath !== undefined ? (
                <CommandOutputNotice path={props.savedOutputPath} />
              ) : null}
            </>
          )}
        </ToolDetailSection>
      ) : null}
    </ToolDetailCard>
  );
}

function SearchDetailCard(props: {
  readonly query: string | null;
  readonly results: ReactNode;
  readonly failed: boolean;
  /** File search results own their scroller and frame. */
  readonly resultsOwnScroll: boolean;
}) {
  const gt = useGT();
  if (props.query === null && props.results === null) return null;
  return (
    <ToolDetailCard failed={props.failed}>
      {props.query !== null ? (
        <ToolDetailSection
          label={gt({ context: "tool call section heading" })`Query`}
          copyText={props.query}
          copyLabel={gt`Copy query`}
          scroll="input"
        >
          <div className={cn("text-foreground/85", monoClassName)}>{props.query}</div>
        </ToolDetailSection>
      ) : null}
      {props.results !== null ? (
        <ToolDetailSection
          label={gt({ context: "tool call section heading" })`Results`}
          failed={props.failed}
          scroll={props.resultsOwnScroll ? "none" : "output"}
        >
          {props.results}
        </ToolDetailSection>
      ) : null}
    </ToolDetailCard>
  );
}

export const V2ItemInspector = memo(function V2ItemInspector(props: V2ItemInspectorProps) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const formatDiffCount = new Intl.NumberFormat(locale).format;
  // Command rows stream their output, including the final output, from the server.
  const environmentStreamsOutput = useCommandOutputStreaming(props.environmentId);
  const streamsOutput =
    (props.source === undefined
      ? environmentStreamsOutput
      : props.source.commandOutput !== undefined) &&
    props.projectedItem.item.type === "command_execution";
  const fetched = useFetchedTurnItem(
    props.projectedItem,
    props.environmentId,
    props.source,
    streamsOutput,
  );
  const item = fetched.item;
  const filePaths =
    item.type === "file_change" ? fileChangeInspectorPaths(item, props.workspaceRoot) : null;
  const showFileChangeCounts =
    item.type === "file_change" && (item.additions !== undefined || item.deletions !== undefined);
  const rowNamesFile =
    filePaths?.filePath != null && labelNamesFile(props.rowLabel ?? "", filePaths.filePath);
  const fileSearchFailure = item.type === "file_search" ? fileSearchFailureText(item) : null;
  const outputState = fetched.output;
  // fork: OMP structured payloads replace the generic key/value body when they carry one.
  const ompEval = item.type === "dynamic_tool" ? extractOmpEvalMeta(item.output) : null;
  const ompWait = item.type === "dynamic_tool" ? extractOmpWaitMeta(item.output) : null;
  const ompDiagnostics =
    item.type === "dynamic_tool" ? extractOmpDiagnosticsMeta(item.output) : null;
  const hasOmpCard = ompEval !== null || ompWait !== null || ompDiagnostics !== null;
  // fork: OpenViking memory calls (OMP bridge, MCP or historical shell) get their own card.
  const openViking = detectOpenVikingCall(item);
  const commandOutputPanel = streamsOutput ? (
    <CommandOutputPanel
      environmentId={props.environmentId}
      threadId={props.projectedItem.sourceThreadId}
      itemId={props.projectedItem.sourceItemId}
      source={props.source?.commandOutput}
      resizable="full"
    />
  ) : undefined;
  const showsOutputStatus =
    outputState.pending || outputState.unavailable || outputState.error !== null;
  return (
    <div
      className={cn("space-y-2 text-xs", item.type === "command_execution" && "pt-1")}
      data-v2-item-inspector={item.type}
    >
      {item.type === "reasoning" && (item.text || showsOutputStatus) ? (
        <div className="space-y-1.5">
          {item.text ? (
            // fork: the neutral rail keeps the trace below the assistant reply.
            <ReasoningTraceRail>
              <ChatMarkdown
                text={item.text}
                cwd={props.cwd}
                threadRef={{
                  environmentId: props.environmentId,
                  threadId: props.projectedItem.sourceThreadId,
                }}
                lineBreaks
              />
            </ReasoningTraceRail>
          ) : null}
          {showsOutputStatus ? <ToolOutput {...outputState} output={null} empty={false} /> : null}
        </div>
      ) : null}

      {item.type === "command_execution" && openViking ? (
        <OpenVikingToolCard
          call={openViking}
          output={outputState.output}
          outputPending={outputState.pending}
          streamsOutput={streamsOutput}
          environmentId={props.environmentId}
          threadId={props.projectedItem.sourceThreadId}
          itemId={props.projectedItem.sourceItemId}
          commandOutputSource={props.source?.commandOutput}
          cwd={props.cwd}
          rawView={
            <ToolCallBody
              command={item.input}
              exitCode={item.exitCode}
              failed={item.status === "failed"}
              {...outputState}
              onImageExpand={props.onImageExpand}
              savedOutputPath={item.savedOutputPath}
              outputSlot={commandOutputPanel}
            />
          }
        />
      ) : item.type === "command_execution" ? (
        <ToolCallBody
          command={item.input}
          exitCode={item.exitCode}
          failed={item.status === "failed"}
          {...outputState}
          onImageExpand={props.onImageExpand}
          savedOutputPath={item.savedOutputPath}
          outputSlot={commandOutputPanel}
        />
      ) : null}

      {item.type === "file_change" && filePaths ? (
        <ToolDetailCard failed={item.status === "failed"}>
          <ToolDetailSection
            label={gt({ context: "tool call section heading" })`Files`}
            meta={
              showFileChangeCounts ? (
                <span
                  role="group"
                  aria-label={gt`${{ additions: item.additions ?? 0 }} additions, ${{ deletions: item.deletions ?? 0 }} deletions`}
                  className="font-mono text-2xs tabular-nums normal-case"
                >
                  <span aria-hidden="true" className="text-diff-addition">
                    +{formatDiffCount(item.additions ?? 0)}
                  </span>{" "}
                  <span aria-hidden="true" className="text-diff-deletion">
                    -{formatDiffCount(item.deletions ?? 0)}
                  </span>
                </span>
              ) : null
            }
            actions={
              props.onOpenToolDiff ? (
                <Button
                  size="micro"
                  variant="outline"
                  onClick={() =>
                    props.onOpenToolDiff?.({
                      threadId: props.projectedItem.sourceThreadId,
                      itemId: props.projectedItem.sourceItemId,
                      revision: turnItemDetailRevision(item),
                    })
                  }
                >
                  <T>Open diff</T>
                </Button>
              ) : null
            }
            scroll="input"
          >
            {filePaths.lines.length > 0 ||
            (filePaths.filePath &&
              !(rowNamesFile && (showFileChangeCounts || props.onOpenToolDiff))) ? (
              <div className="space-y-1">
                {filePaths.lines.length > 0 ? (
                  <ul className={cn("space-y-1 text-foreground", monoClassName)}>
                    {filePaths.lines.map(({ key, text }) => (
                      <li key={key}>{text}</li>
                    ))}
                  </ul>
                ) : null}
                {/* Skipped only when the row's label names the file and the panel shows something else. */}
                {filePaths.filePath &&
                !(rowNamesFile && (showFileChangeCounts || props.onOpenToolDiff)) ? (
                  <div className={cn("wrap-anywhere text-foreground", monoClassName)}>
                    {filePaths.filePath}
                  </div>
                ) : null}
              </div>
            ) : null}
          </ToolDetailSection>
          {item.status === "failed" && item.diffStr?.trim() ? (
            <ToolDetailSection
              label={gt({ context: "tool call section heading" })`Output`}
              copyText={item.diffStr}
              copyLabel={gt`Copy output`}
              failed
              scroll="none"
            >
              <StructuredValue value={item.diffStr} />
            </ToolDetailSection>
          ) : null}
        </ToolDetailCard>
      ) : null}

      {item.type === "file_search" || item.type === "web_search" ? (
        <SearchDetailCard
          query={
            item.type === "file_search"
              ? fileSearchInspectorShowsPattern(item)
                ? (item.pattern ?? null)
                : null
              : item.patterns?.length
                ? item.patterns.join("\n")
                : null
          }
          failed={fileSearchFailure !== null}
          resultsOwnScroll={item.type === "file_search" || fileSearchFailure !== null}
          results={
            fileSearchFailure ? (
              <pre className={cn("max-h-80 overflow-auto text-destructive", monoClassName)}>
                {fileSearchFailure}
              </pre>
            ) : item.type === "file_search" && item.results?.length ? (
              <FileSearchResults
                pattern={item.pattern}
                results={item.results}
                workspaceRoot={props.workspaceRoot}
              />
            ) : item.type === "web_search" && item.results?.length ? (
              <ul className="space-y-1.5">
                {item.results.map((result) => {
                  const safeHref = resolveExternalWebLinkHref(result.url);
                  return (
                    <li key={JSON.stringify(result)}>
                      {safeHref ? (
                        <WebSearchResultLink
                          href={safeHref}
                          threadRef={{
                            environmentId: props.environmentId,
                            threadId: props.projectedItem.sourceThreadId,
                          }}
                        >
                          {result.title ?? result.url}
                        </WebSearchResultLink>
                      ) : (
                        <p className="font-medium text-foreground">
                          {result.title ?? result.url ?? gt`Search result`}
                        </p>
                      )}
                      {result.snippet ? (
                        <p className="text-muted-foreground">{result.snippet}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null
          }
        />
      ) : null}

      {item.type === "dynamic_tool" ? (
        <>
          {ompEval ? (
            <>
              <OmpEvalNotebookCard meta={ompEval} />
              <ToolOutputImages {...outputState} onImageExpand={props.onImageExpand} />
            </>
          ) : null}
          {ompWait ? <OmpWaitJobsCard meta={ompWait} /> : null}
          {ompDiagnostics ? <OmpDiagnosticsCard meta={ompDiagnostics} /> : null}
          {hasOmpCard ? null : openViking ? (
            <OpenVikingToolCard
              call={openViking}
              output={outputState.output}
              outputPending={outputState.pending}
              cwd={props.cwd}
              rawView={
                <ToolCallBody
                  tool={item}
                  args={item.input}
                  failed={item.status === "failed"}
                  {...outputState}
                  onImageExpand={props.onImageExpand}
                />
              }
            />
          ) : (
            <ToolCallBody
              tool={item}
              args={item.input}
              failed={item.status === "failed"}
              {...outputState}
              onImageExpand={props.onImageExpand}
            />
          )}
        </>
      ) : null}

      {item.type === "approval_request" ? <StructuredValue value={item.prompt} /> : null}
      {item.type === "user_input_request" ? (
        <StructuredValue
          value={item.questions
            .map((question) =>
              [question.question, ...question.options.map((option) => `• ${option.label}`)].join(
                "\n",
              ),
            )
            .join("\n\n")}
        />
      ) : null}
      {item.type === "notification" ? (
        <ToolOutput
          {...outputState}
          output={outputState.output ?? (outputState.empty ? item.summary : null)}
        />
      ) : null}
      {item.type === "system_notice" ? (
        <StructuredValue value={translateForkNotice(systemNoticeLabel(item.message, m), m)} />
      ) : null}
      {item.type === "error" ? (
        <StructuredValue value={providerErrorPresentation(item, m, locale).detail} />
      ) : null}
      {item.type === "todo_list" ? (
        // fork: a structured checklist replaces the raw monospace character list.
        <TodoStepList steps={item.steps} explanation={item.explanation} />
      ) : null}
    </div>
  );
});
