import type { AutoswarmCallId, AutoswarmNodeSummary } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { AlertTriangleIcon, MessageSquareIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { cn } from "~/lib/utils";
import { AutoswarmProviderIcon } from "./autoswarmProviders";
import { AutoswarmRelativeTime, AutoswarmStateBadge } from "./AutoSwarmStatusBadge";
import { autoswarmStateDotClass, flattenSessionNodes } from "./autoswarmTurns.logic";

function shortCallLabel(callId: string): string {
  return callId.length > 14 ? `${callId.slice(0, 13)}…` : callId;
}

export function AutoSwarmSessionTree({
  root,
  selectedCallId,
  onSelectCall,
}: {
  readonly root: AutoswarmNodeSummary;
  readonly selectedCallId: AutoswarmCallId | null;
  readonly onSelectCall: (callId: AutoswarmCallId) => void;
}) {
  const gt = useGT();
  const rows = flattenSessionNodes(root);

  return (
    <nav aria-label={gt("Swarm worker hierarchy")} className="flex flex-col gap-1 p-2">
      {rows.map(({ node, depth }) => {
        const primaryCallId = node.latestCallId ?? node.calls[0]?.callId ?? null;
        const ownsSelectedCall =
          selectedCallId !== null && node.calls.some((call) => call.callId === selectedCallId);
        const clickable = primaryCallId !== null;
        const indentPx = Math.min(depth, 6) * 16;

        return (
          <div key={node.id} style={{ paddingInlineStart: `${indentPx}px` }}>
            <div
              className={cn(
                "rounded-lg border transition-colors",
                ownsSelectedCall
                  ? "border-border bg-accent/80"
                  : "border-transparent hover:bg-accent/45",
              )}
            >
              {clickable ? (
                <button
                  type="button"
                  data-testid="autoswarm-tree-node"
                  data-node-id={node.id}
                  aria-current={ownsSelectedCall ? "true" : undefined}
                  onClick={() => onSelectCall(primaryCallId)}
                  className="flex w-full cursor-pointer flex-col gap-1 rounded-lg px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <NodeRowBody node={node} />
                </button>
              ) : (
                <div
                  data-testid="autoswarm-tree-node"
                  data-node-id={node.id}
                  className="flex flex-col gap-1 px-2.5 py-2"
                >
                  <NodeRowBody node={node} />
                </div>
              )}

              {ownsSelectedCall && node.calls.length > 1 ? (
                <div className="flex flex-wrap items-center gap-1 border-t border-border/50 px-2.5 py-1.5">
                  <span className="text-3xs text-muted-foreground">
                    <T context="AutoSwarm worker call history selector">Calls</T>
                  </span>
                  {node.calls.map((call, index) => {
                    const isCurrent = call.callId === selectedCallId;
                    return (
                      <button
                        key={call.callId}
                        type="button"
                        onClick={() => onSelectCall(call.callId)}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-3xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isCurrent
                            ? "border-border bg-background text-foreground"
                            : "border-transparent bg-muted/50 text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <span
                          aria-hidden
                          className={cn(
                            "size-1.5 rounded-full",
                            autoswarmStateDotClass(call.state),
                          )}
                        />
                        <span>
                          #{node.calls.length - index} {shortCallLabel(call.callId)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>
        );
      })}
    </nav>
  );
}

function NodeRowBody({ node }: { readonly node: AutoswarmNodeSummary }) {
  const gt = useGT();
  const provider = node.canonicalProvider ?? node.provider;

  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", autoswarmStateDotClass(node.state))}
        />
        {provider ? <AutoswarmProviderIcon provider={provider} size="xs" /> : null}
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {node.name}
        </span>
        <AutoswarmStateBadge state={node.state} />
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-1.5 pl-3 text-2xs text-muted-foreground">
        {node.peerName ? (
          <span className="font-mono text-foreground/75">@{node.peerName}</span>
        ) : null}
        {node.model ? <span className="max-w-36 truncate font-mono">{node.model}</span> : null}
        {node.external ? (
          <Badge size="sm" variant="outline">
            {node.externalBinding?.host ??
              gt("External", { $context: "AutoSwarm external host node" })}
          </Badge>
        ) : null}
        {node.missingOwner ? (
          <Badge size="sm" variant="warning">
            <AlertTriangleIcon aria-hidden className="size-2.5" />
            <T context="AutoSwarm unresolved owner node">Unresolved parent</T>
          </Badge>
        ) : null}
        {node.needsUserCount > 0 ? (
          <Badge size="sm" variant="warning">
            {gt("{count} waiting", { count: node.needsUserCount })}
          </Badge>
        ) : node.pendingApprovalCount > 0 ? (
          <Badge size="sm" variant="info">
            {gt("{count} pending", { count: node.pendingApprovalCount })}
          </Badge>
        ) : null}
        {node.messageCount > 0 ? (
          <span className="inline-flex items-center gap-0.5 tabular-nums">
            <MessageSquareIcon aria-hidden className="size-3" />
            {node.messageCount}
          </span>
        ) : null}
        <span className="ml-auto shrink-0">
          <AutoswarmRelativeTime value={node.updatedAt} />
        </span>
      </div>
    </>
  );
}
