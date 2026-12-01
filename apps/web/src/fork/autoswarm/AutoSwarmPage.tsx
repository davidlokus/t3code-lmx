import {
  AutoswarmCallId,
  EnvironmentId,
  type AutoswarmNodeSummary,
  type AutoswarmSessionSummary,
} from "@t3tools/contracts";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  NetworkIcon,
  RefreshCwIcon,
  SettingsIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { SidebarInset } from "~/components/ui/sidebar";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { AutoSwarmMessageTimeline } from "./AutoSwarmMessageTimeline";
import { AutoswarmProviderIcon } from "./autoswarmProviders";
import { AutoSwarmSessionTree } from "./AutoSwarmSessionTree";
import { isAutoswarmServerCapable, isAutoswarmServerEnabled } from "./autoswarmState";
import {
  AutoswarmApprovalCard,
  AutoswarmRelativeTime,
  AutoswarmStateBadge,
} from "./AutoSwarmStatusBadge";
import {
  autoswarmStateDotClass,
  collectSessionProviders,
  defaultAutoswarmListTab,
  filterAutoswarmSessions,
  findAutoswarmCallTarget,
  firstInspectableCallId,
  flattenSessionNodes,
  sessionIsActive,
  sessionNeedsUser,
  validateAutoswarmSearch,
  type AutoswarmListTab,
  type AutoswarmSearch,
  type AutoswarmSessionView,
} from "./autoswarmTurns.logic";
import { AutoSwarmWorkerInspector } from "./AutoSwarmWorkerInspector";

const LIST_TABS: ReadonlyArray<{ readonly value: AutoswarmListTab; readonly label: string }> = [
  {
    value: "needs-you",
    label: msg("Needs you", { $context: "tab: AutoSwarm sessions waiting on the user" }),
  },
  {
    value: "running",
    label: msg("Running", { $context: "tab: active AutoSwarm sessions" }),
  },
  {
    value: "all",
    label: msg("All", { $context: "tab: every AutoSwarm session" }),
  },
];

const EMPTY_TAB_COPY: Record<AutoswarmListTab, string> = {
  "needs-you": msg("No sessions are waiting on you."),
  running: msg("No sessions are currently running."),
  all: msg("No AutoSwarm sessions found."),
};

function AutoSwarmEmptyState({
  title,
  description,
}: {
  readonly title: string;
  readonly description: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <NetworkIcon />
          </EmptyMedia>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}

function buildParticipantNameMap(session: AutoswarmSessionSummary): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const { node } of flattenSessionNodes(session.root)) {
    names.set(node.id, node.peerName ? `${node.name} (@${node.peerName})` : node.name);
    for (const call of node.calls) {
      names.set(call.callId, node.name);
    }
  }
  return names;
}

function SessionListItem({
  session,
  current,
  onSelect,
}: {
  readonly session: AutoswarmSessionSummary;
  readonly current: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const providers = collectSessionProviders(session.root).slice(0, 4);
  const needsUser = sessionNeedsUser(session);
  const activeCount = session.counts.running + session.counts.waiting + session.counts.delegated;

  return (
    <li className={cn("rounded-lg", current ? "bg-accent" : undefined)}>
      <button
        type="button"
        data-testid="autoswarm-session-item"
        data-session-id={session.sessionId}
        aria-current={current ? "true" : undefined}
        onClick={onSelect}
        className={cn(
          "flex w-full cursor-pointer flex-col gap-1 rounded-lg px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          current ? undefined : "hover:bg-accent/50",
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              autoswarmStateDotClass(session.root.state),
            )}
          />
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
            {session.root.name}
          </span>
          <span className="shrink-0 text-2xs text-muted-foreground">
            <AutoswarmRelativeTime value={session.updatedAt} />
          </span>
        </div>

        <div className="flex min-w-0 items-center gap-1.5 pl-3">
          {providers.length > 0 ? (
            <span className="flex shrink-0 items-center gap-0.5">
              {providers.map((provider) => (
                <AutoswarmProviderIcon key={provider} provider={provider} size="xs" />
              ))}
            </span>
          ) : null}

          <span className="text-2xs text-muted-foreground tabular-nums">
            {gt("{count, plural, one {{count} worker} other {{count} workers}}", {
              count: session.counts.total,
            })}
          </span>

          <div className="ml-auto flex shrink-0 items-center gap-1">
            {needsUser ? (
              <Badge size="sm" variant="warning">
                <T context="AutoSwarm session list badge">Needs you</T>
              </Badge>
            ) : activeCount > 0 ? (
              <Badge size="sm" variant="info">
                {gt("{count} active", { count: activeCount })}
              </Badge>
            ) : (
              <AutoswarmStateBadge state={session.root.state} />
            )}
          </div>
        </div>
      </button>
    </li>
  );
}

function AutoSwarmEnvironmentView({
  environmentId,
  search,
  onNavigateSearch,
}: {
  readonly environmentId: EnvironmentId;
  readonly search: AutoswarmSearch;
  readonly onNavigateSearch: (next: AutoswarmSearch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [assistantsOpen, setAssistantsOpen] = useState(false);

  const sessionsQuery = useEnvironmentQuery(
    serverEnvironment.autoswarmSessions({ environmentId, input: {} }),
    m,
  );
  const snapshot = sessionsQuery.data;

  if (snapshot === null && sessionsQuery.error !== null) {
    return (
      <AutoSwarmEmptyState
        title={gt("Could not load AutoSwarm sessions")}
        description={
          <div className="flex flex-col items-center gap-3">
            <span>{sessionsQuery.error}</span>
            <Button size="sm" variant="outline" onClick={sessionsQuery.refresh}>
              <RefreshCwIcon aria-hidden />
              <T>Retry</T>
            </Button>
          </div>
        }
      />
    );
  }

  if (snapshot === null) {
    return (
      <p className="p-6 text-sm text-muted-foreground" role="status">
        <T>Loading AutoSwarm sessions…</T>
      </p>
    );
  }

  if (!snapshot.enabled) {
    return (
      <AutoSwarmEmptyState
        title={gt("AutoSwarm observer is off")}
        description={
          <T>
            Enable it for this environment in{" "}
            <Link
              to="/settings/labs"
              hash="autoswarm-observer"
              className="underline underline-offset-2"
            >
              Settings → Labs
            </Link>
            .
          </T>
        }
      />
    );
  }

  const blockingWarning = snapshot.warnings.find(
    (warning) =>
      warning.code === "home_rejected_tcc" ||
      warning.code === "home_rejected_forbidden" ||
      warning.code === "home_unreadable",
  );
  if (blockingWarning !== undefined) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <div className="w-full max-w-lg">
          <Alert variant="warning" data-testid="autoswarm-home-rejected">
            <AlertTriangleIcon aria-hidden />
            <AlertTitle>
              <T>AutoSwarm home path unavailable</T>
            </AlertTitle>
            <AlertDescription>
              <p>{blockingWarning.message}</p>
              {snapshot.homePath ? (
                <code className="rounded-sm bg-muted/60 px-2 py-1 font-mono text-xs text-foreground">
                  {snapshot.homePath}
                </code>
              ) : null}
              <div>
                <Link
                  to="/settings/labs"
                  hash="autoswarm-observer"
                  className="text-xs underline underline-offset-2"
                >
                  <T>Configure AutoSwarm home path in Settings → Labs</T>
                </Link>
              </div>
            </AlertDescription>
          </Alert>
        </div>
      </div>
    );
  }

  if (!snapshot.exists) {
    return (
      <AutoSwarmEmptyState
        title={gt("AutoSwarm directory not found")}
        description={
          <div className="flex flex-col items-center gap-2">
            <p>
              <T>
                Read-only observation never creates files or folders. Start an AutoSwarm run on this
                environment or configure a custom home path in{" "}
                <Link
                  to="/settings/labs"
                  hash="autoswarm-observer"
                  className="underline underline-offset-2"
                >
                  Settings → Labs
                </Link>
                .
              </T>
            </p>
            {snapshot.homePath ? (
              <code className="rounded-sm bg-muted/70 px-2 py-1 font-mono text-2xs text-foreground/85">
                {snapshot.homePath}
              </code>
            ) : null}
          </div>
        }
      />
    );
  }

  const deepLinkedCall =
    search.call !== undefined
      ? findAutoswarmCallTarget(snapshot.sessions, snapshot.assistants, search.call)
      : null;

  const tabCounts: Record<AutoswarmListTab, number> = {
    "needs-you": snapshot.sessions.filter(sessionNeedsUser).length,
    running: snapshot.sessions.filter(sessionIsActive).length,
    all: snapshot.sessions.length,
  };

  const defaultTab = defaultAutoswarmListTab(snapshot.sessions);
  const activeTab: AutoswarmListTab =
    search.tab ??
    (deepLinkedCall?.session
      ? sessionNeedsUser(deepLinkedCall.session)
        ? "needs-you"
        : sessionIsActive(deepLinkedCall.session)
          ? "running"
          : "all"
      : defaultTab);

  const filteredSessions = filterAutoswarmSessions(snapshot.sessions, {
    tab: activeTab,
    query,
  });

  const selectedSession =
    (search.session !== undefined
      ? snapshot.sessions.find((candidate) => candidate.sessionId === search.session)
      : undefined) ??
    deepLinkedCall?.session ??
    filteredSessions[0] ??
    snapshot.sessions[0] ??
    null;

  const selectedAssistant: AutoswarmNodeSummary | null =
    deepLinkedCall !== null && deepLinkedCall.session === null ? deepLinkedCall.node : null;

  const activeCallId: AutoswarmCallId | null =
    (search.call !== undefined ? AutoswarmCallId.make(search.call) : null) ??
    (selectedAssistant ? firstInspectableCallId(selectedAssistant) : null) ??
    (selectedSession ? firstInspectableCallId(selectedSession.root) : null);

  const activeView: AutoswarmSessionView = search.view ?? "stream";

  const updateSearch = (patch: Partial<AutoswarmSearch>) =>
    onNavigateSearch({
      env: environmentId,
      session: selectedSession?.sessionId,
      call: activeCallId ?? undefined,
      tab: activeTab,
      view: activeView,
      ...patch,
    });

  const participantNames =
    selectedSession !== null ? buildParticipantNameMap(selectedSession) : undefined;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {sessionsQuery.error !== null || snapshot.truncated || snapshot.warnings.length > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/70 bg-warning-surface px-4 py-1.5 text-xs text-warning-foreground">
          <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {sessionsQuery.error ??
              (snapshot.truncated
                ? gt("Showing the most recent sessions (observer scan limit reached).")
                : snapshot.warnings[0]?.message)}
          </span>
          <Button size="xs" variant="ghost" onClick={sessionsQuery.refresh}>
            <T>Refresh</T>
          </Button>
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
        <aside
          aria-label={gt("AutoSwarm sessions")}
          className="flex min-h-0 w-full shrink-0 flex-col border-b border-border/70 bg-background md:w-80 md:border-r md:border-b-0 lg:w-88"
        >
          <div className="flex flex-col gap-2 border-b border-border/60 p-2.5">
            <ToggleGroup
              aria-label={gt("Filter sessions")}
              className="w-full *:flex-1"
              value={[activeTab]}
              onValueChange={(next) => {
                const candidate = LIST_TABS.find((item) => item.value === next[0]);
                if (candidate !== undefined) {
                  updateSearch({ tab: candidate.value });
                }
              }}
            >
              {LIST_TABS.map((item) => (
                <Toggle key={item.value} value={item.value}>
                  <span className="inline-flex items-center gap-1">
                    <span>{m(item.label)}</span>
                    {tabCounts[item.value] > 0 ? (
                      <span className="text-2xs text-muted-foreground tabular-nums">
                        {tabCounts[item.value]}
                      </span>
                    ) : null}
                  </span>
                </Toggle>
              ))}
            </ToggleGroup>

            <Input
              size="sm"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={gt("Filter by session, provider, workspace, or call ID")}
              aria-label={gt("Filter AutoSwarm sessions")}
            />
          </div>

          <ScrollArea className="min-h-0 flex-1">
            <div className="flex flex-col gap-2 p-2">
              {filteredSessions.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                  {query.trim() ? gt("No matching sessions.") : m(EMPTY_TAB_COPY[activeTab])}
                </p>
              ) : (
                <ul className="flex flex-col gap-0.5">
                  {filteredSessions.map((session) => (
                    <SessionListItem
                      key={session.sessionId}
                      session={session}
                      current={
                        selectedAssistant === null &&
                        selectedSession?.sessionId === session.sessionId
                      }
                      onSelect={() => {
                        const nextCall = firstInspectableCallId(session.root);
                        updateSearch({
                          session: session.sessionId,
                          call: nextCall ?? undefined,
                          view: activeView,
                        });
                      }}
                    />
                  ))}
                </ul>
              )}

              {snapshot.assistants.length > 0 ? (
                <Collapsible open={assistantsOpen} onOpenChange={setAssistantsOpen}>
                  <div className="mt-1 border-t border-border/60 pt-2">
                    <CollapsibleTrigger
                      render={
                        <button
                          type="button"
                          className="group/assistants flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-2xs font-semibold text-muted-foreground hover:bg-accent/40 hover:text-foreground"
                        />
                      }
                    >
                      <span>
                        <T context="AutoSwarm desk assistants section">
                          Assistants (<Var>{snapshot.assistants.length}</Var>)
                        </T>
                      </span>
                      <ChevronDownIcon
                        aria-hidden
                        className="size-3.5 transition-transform group-aria-expanded/assistants:rotate-180"
                      />
                    </CollapsibleTrigger>
                    <CollapsiblePanel animate={false}>
                      <ul className="mt-1 flex flex-col gap-0.5">
                        {snapshot.assistants.map((assistant) => {
                          const callId = firstInspectableCallId(assistant);
                          const isSelected = callId !== null && callId === activeCallId;
                          return (
                            <li key={assistant.id}>
                              <button
                                type="button"
                                disabled={callId === null}
                                onClick={() => {
                                  if (callId !== null) {
                                    updateSearch({
                                      session: undefined,
                                      call: callId,
                                      view: "stream",
                                    });
                                  }
                                }}
                                className={cn(
                                  "flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs disabled:cursor-default disabled:opacity-60",
                                  isSelected ? "bg-accent text-foreground" : "hover:bg-accent/50",
                                )}
                              >
                                <span
                                  aria-hidden
                                  className={cn(
                                    "size-1.5 shrink-0 rounded-full",
                                    autoswarmStateDotClass(assistant.state),
                                  )}
                                />
                                <span className="min-w-0 flex-1 truncate">{assistant.name}</span>
                                <AutoswarmStateBadge state={assistant.state} />
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </CollapsiblePanel>
                  </div>
                </Collapsible>
              ) : null}
            </div>
          </ScrollArea>
        </aside>

        <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          {selectedAssistant !== null && activeCallId !== null ? (
            <AutoSwarmWorkerInspector
              key={`${environmentId}:${activeCallId}`}
              environmentId={environmentId}
              callId={activeCallId}
            />
          ) : selectedSession === null ? (
            <AutoSwarmEmptyState
              title={gt("No AutoSwarm sessions yet")}
              description={gt("Run an AutoSwarm task on this environment to observe its workers.")}
            />
          ) : (
            <>
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-2.5">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <h2 className="min-w-0 truncate text-sm font-semibold text-foreground">
                    {selectedSession.root.name}
                  </h2>
                  <AutoswarmStateBadge state={selectedSession.root.state} />
                  {selectedSession.external ? (
                    <Badge size="sm" variant="outline">
                      <T context="AutoSwarm external session badge">External</T>
                    </Badge>
                  ) : null}
                </div>

                <ToggleGroup
                  aria-label={gt("Session view")}
                  value={[activeView]}
                  onValueChange={(next) => {
                    const value = next[0];
                    if (value === "stream" || value === "messages" || value === "approvals") {
                      updateSearch({ view: value });
                    }
                  }}
                >
                  <Toggle value="stream">
                    <T context="AutoSwarm session detail tab">Hierarchy & worker</T>
                  </Toggle>
                  <Toggle value="messages">
                    <T context="AutoSwarm session detail tab">
                      Messages (<Var>{selectedSession.messages.length}</Var>)
                    </T>
                  </Toggle>
                  <Toggle value="approvals">
                    <T context="AutoSwarm session detail tab">
                      Approvals (<Var>{selectedSession.pendingApprovals.length}</Var>)
                    </T>
                  </Toggle>
                </ToggleGroup>
              </div>

              {activeView === "messages" ? (
                <ScrollArea className="min-h-0 flex-1">
                  <div className="mx-auto w-full max-w-3xl">
                    <AutoSwarmMessageTimeline
                      messages={selectedSession.messages}
                      participantNames={participantNames}
                    />
                  </div>
                </ScrollArea>
              ) : activeView === "approvals" ? (
                <ScrollArea className="min-h-0 flex-1">
                  <div className="mx-auto flex w-full max-w-3xl flex-col gap-2.5 p-4">
                    {selectedSession.pendingApprovals.length === 0 ? (
                      <p className="py-8 text-center text-xs text-muted-foreground">
                        <T>No pending approvals or interactions in this session.</T>
                      </p>
                    ) : (
                      selectedSession.pendingApprovals.map((approval) => (
                        <AutoswarmApprovalCard key={approval.requestId} approval={approval} />
                      ))
                    )}
                  </div>
                </ScrollArea>
              ) : (
                <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
                  <div className="flex max-h-64 min-h-0 w-full shrink-0 flex-col border-b border-border/70 lg:max-h-none lg:w-72 lg:border-r lg:border-b-0 xl:w-80">
                    <ScrollArea className="min-h-0 flex-1">
                      <AutoSwarmSessionTree
                        root={selectedSession.root}
                        selectedCallId={activeCallId}
                        onSelectCall={(callId) => updateSearch({ call: callId })}
                      />
                    </ScrollArea>
                  </div>
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    {activeCallId !== null ? (
                      <AutoSwarmWorkerInspector
                        key={`${environmentId}:${activeCallId}`}
                        environmentId={environmentId}
                        callId={activeCallId}
                        participantNames={participantNames}
                      />
                    ) : (
                      <AutoSwarmEmptyState
                        title={gt("Select a worker call")}
                        description={gt(
                          "Pick a worker node from the hierarchy to inspect its prompt, approvals, result, and event stream.",
                        )}
                      />
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

export function AutoSwarmPage() {
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const search = validateAutoswarmSearch(rawSearch);
  const navigate = useNavigate();
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();

  const connectedEnvironments = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  const enabledEnvironments = connectedEnvironments.filter((environment) =>
    isAutoswarmServerEnabled(environment.serverConfig),
  );
  const capableEnvironments = connectedEnvironments.filter((environment) =>
    isAutoswarmServerCapable(environment.serverConfig),
  );

  const askedId = search.env !== undefined ? EnvironmentId.make(search.env) : null;
  const askedEnvironment =
    askedId !== null
      ? (environments.find((candidate) => candidate.environmentId === askedId) ?? null)
      : null;
  const askedConnected = askedId !== null && connectedIds.includes(askedId);

  const activeEnvironment =
    askedId !== null
      ? askedConnected
        ? askedEnvironment
        : null
      : (enabledEnvironments.find(
          (candidate) => candidate.environmentId === primaryEnvironmentId,
        ) ??
        enabledEnvironments[0] ??
        capableEnvironments.find((candidate) => candidate.environmentId === primaryEnvironmentId) ??
        capableEnvironments[0] ??
        connectedEnvironments.find(
          (candidate) => candidate.environmentId === primaryEnvironmentId,
        ) ??
        connectedEnvironments[0] ??
        null);

  const awayLabel =
    askedId !== null && !askedConnected ? (askedEnvironment?.label ?? askedId) : null;
  const activeCapable = isAutoswarmServerCapable(activeEnvironment?.serverConfig);
  const activeEnabled = isAutoswarmServerEnabled(activeEnvironment?.serverConfig);

  const selectSearch = (next: AutoswarmSearch) =>
    void navigate({ to: "/swarm", search: next, replace: true });

  const selectableEnvironments =
    enabledEnvironments.length > 0 ? enabledEnvironments : connectedEnvironments;
  const activeNotInSelectable =
    activeEnvironment !== null &&
    !selectableEnvironments.some(
      (environment) => environment.environmentId === activeEnvironment.environmentId,
    );
  const showEnvironmentPicker =
    selectableEnvironments.length > 1 ||
    ((awayLabel !== null || activeNotInSelectable) && selectableEnvironments.length > 0);

  return (
    <SidebarInset
      {...workspaceAreaProps("autoswarm", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} reserveNativeControls className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt("AutoSwarm breadcrumb")} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>AutoSwarm</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>

          <Badge size="sm" variant="secondary">
            <T context="AutoSwarm observer read-only badge">Read-only</T>
          </Badge>

          {showEnvironmentPicker ? (
            <Select
              value={activeEnvironment?.environmentId ?? askedId}
              onValueChange={(value) => {
                if (value !== null) selectSearch({ env: value });
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={gt("Environment", { $context: "a T3 Code server to pick" })}
              >
                <SelectValue>{awayLabel ?? activeEnvironment?.label ?? askedId}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {selectableEnvironments.map((environment) => (
                  <SelectItem key={environment.environmentId} value={environment.environmentId}>
                    {environment.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          {activeCapable ? (
            <Button
              size="sm"
              variant="outline"
              render={<Link to="/settings/labs" hash="autoswarm-observer" />}
            >
              <SettingsIcon aria-hidden />
              <T context="AutoSwarm header link to Labs settings">Settings</T>
            </Button>
          ) : null}
        </WorkspacePageHeader>

        {awayLabel !== null ? (
          <AutoSwarmEmptyState
            title={gt("{name} is not connected", { name: awayLabel })}
            description={gt(
              "AutoSwarm sessions for this environment will appear once it reconnects.",
            )}
          />
        ) : activeEnvironment === null ? (
          <AutoSwarmEmptyState
            title={gt("No environment connected")}
            description={gt("Connect an environment to observe its AutoSwarm sessions.")}
          />
        ) : !activeCapable ? (
          <AutoSwarmEmptyState
            title={gt("AutoSwarm observer is not supported on {name}", {
              name: activeEnvironment.label,
            })}
            description={gt(
              "Update this server to a version with AutoSwarm observer support, or switch to another environment.",
            )}
          />
        ) : !activeEnabled ? (
          <AutoSwarmEmptyState
            title={gt("AutoSwarm observer is off")}
            description={
              <T>
                Enable read-only AutoSwarm observation for this environment in{" "}
                <Link
                  to="/settings/labs"
                  hash="autoswarm-observer"
                  className="underline underline-offset-2"
                >
                  Settings → Labs
                </Link>
                .
              </T>
            }
          />
        ) : (
          <AutoSwarmEnvironmentView
            key={activeEnvironment.environmentId}
            environmentId={activeEnvironment.environmentId}
            search={search}
            onNavigateSearch={selectSearch}
          />
        )}
      </div>
    </SidebarInset>
  );
}
