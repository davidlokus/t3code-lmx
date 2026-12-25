import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { AutoswarmCallId } from "@t3tools/contracts/autoswarm";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { AutoSwarmIcon } from "./AutoSwarmIcon";
import { AutoswarmProviderIcon } from "./autoswarmProviders";
import { isAutoswarmServerEnabled } from "./autoswarmState";
import {
  autoswarmStateDotClass,
  extractAutoSwarmCallIdsFromProjection,
  findAutoswarmCallTarget,
} from "./autoswarmTurns.logic";

const MAX_VISIBLE_HUD_LINKS = 4;

function shortCallId(callId: AutoswarmCallId): string {
  return callId.length > 16 ? `${callId.slice(0, 14)}…` : callId;
}

function HudAutoSwarmLinksList({
  environmentId,
  callIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly callIds: ReadonlyArray<AutoswarmCallId>;
}) {
  const gt = useGT();
  const sessionsQuery = useEnvironmentQuery(
    serverEnvironment.autoswarmSessions({ environmentId, input: {} }),
  );
  const snapshot = sessionsQuery.data;
  const visibleIds = callIds.slice(0, MAX_VISIBLE_HUD_LINKS);
  const overflowCount = Math.max(0, callIds.length - visibleIds.length);

  return (
    <section
      data-testid="hud-autoswarm-links-card"
      aria-label={gt`AutoSwarm workers`}
      className="flex flex-col gap-1.5 rounded-lg border border-border/65 bg-card/45 px-2.5 py-2"
    >
      <div className="flex items-center justify-between gap-1.5">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-3xs font-semibold text-muted-foreground">
          <AutoSwarmIcon className="size-3 shrink-0" />
          <span className="truncate">
            <T context="Thread HUD AutoSwarm card title">AutoSwarm</T>
          </span>
        </span>
        <Link
          to="/swarm"
          search={{ env: environmentId }}
          className="inline-flex shrink-0 items-center gap-0.5 text-3xs font-medium text-muted-foreground hover:text-foreground"
        >
          <span>
            <T context="Thread HUD open AutoSwarm panel link">Open</T>
          </span>
          <ArrowUpRightIcon aria-hidden className="size-2.5" />
        </Link>
      </div>

      <div className="flex flex-col gap-0.5">
        {visibleIds.map((callId) => {
          const located =
            snapshot !== null
              ? findAutoswarmCallTarget(snapshot.sessions, snapshot.assistants, callId)
              : null;
          const provider = located?.call.canonicalProvider ?? located?.call.provider ?? null;
          const label = located?.node.name ?? shortCallId(callId);

          return (
            <Link
              key={callId}
              to="/swarm"
              search={{
                env: environmentId,
                call: callId,
                ...(located?.session ? { session: located.session.sessionId } : {}),
              }}
              data-testid="hud-autoswarm-call-link"
              data-call-id={callId}
              className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-2xs transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  located ? autoswarmStateDotClass(located.call.state) : "bg-muted-foreground/50",
                )}
              />
              {provider ? <AutoswarmProviderIcon provider={provider} size="xs" /> : null}
              <span className="min-w-0 flex-1 truncate font-medium text-foreground/90">
                {label}
              </span>
              <code className="shrink-0 font-mono text-3xs text-muted-foreground">
                {shortCallId(callId)}
              </code>
              <ArrowUpRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
            </Link>
          );
        })}
        {overflowCount > 0 ? (
          <Link
            to="/swarm"
            search={{ env: environmentId }}
            className="px-1.5 text-3xs text-muted-foreground hover:text-foreground tabular-nums"
          >
            {gt`+${{ count: overflowCount }} more`}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

export function useHasHudAutoSwarmLinks(
  environmentId: EnvironmentId,
  projection: ThreadStructure | null,
): boolean {
  const serverConfigs = useServerConfigs();
  if (!isAutoswarmServerEnabled(serverConfigs.get(environmentId))) return false;
  return extractAutoSwarmCallIdsFromProjection(projection).length > 0;
}

export function HudAutoSwarmLinksCard({
  environmentId,
  projection,
}: {
  readonly environmentId: EnvironmentId;
  readonly projection: ThreadStructure | null;
}) {
  const serverConfigs = useServerConfigs();
  if (!isAutoswarmServerEnabled(serverConfigs.get(environmentId))) return null;
  const callIds = extractAutoSwarmCallIdsFromProjection(projection);
  if (callIds.length === 0) return null;
  return <HudAutoSwarmLinksList environmentId={environmentId} callIds={callIds} />;
}
