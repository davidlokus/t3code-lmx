// fork: plan blueprint header with status, derived stats and a collapsible outline (Wave 2A).

import type { OrchestrationV2PlanArtifact } from "@t3tools/contracts/orchestrationV2";
import { msg, plural, part, T, useGT, useMessages, type Msg } from "gt-react";
import { ListTreeIcon } from "lucide-react";
import { useState, type ComponentProps, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { parsePlanStructure } from "./ompPayloads";

const PLAN_STATUS = {
  draft: { label: msg({ context: "plan status" })`Draft`, variant: "secondary" },
  active: { label: msg({ context: "plan status" })`Active`, variant: "info" },
  completed: { label: msg({ context: "plan status" })`Completed`, variant: "success" },
  superseded: { label: msg({ context: "plan status" })`Superseded`, variant: "outline" },
} as const satisfies Record<
  OrchestrationV2PlanArtifact["status"],
  {
    readonly label: string | Msg;
    readonly variant: NonNullable<ComponentProps<typeof Badge>["variant"]>;
  }
>;

/** A plan with fewer sections than this reads in one glance and needs no outline. */
const OUTLINE_MIN_SECTIONS = 3;

export function PlanBlueprintHeader({
  planMarkdown,
  status,
  linkedTodoProgress,
  title,
  onExpandPlan,
  children,
}: {
  readonly planMarkdown: string;
  readonly status?: OrchestrationV2PlanArtifact["status"] | undefined;
  readonly linkedTodoProgress?: { readonly done: number; readonly total: number } | undefined;
  readonly title: string;
  /** Expands a collapsed plan body, so an outline entry is reachable. */
  readonly onExpandPlan: () => void;
  /** The plan's own action menu. */
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const [outlineOpen, setOutlineOpen] = useState(false);
  const { sections, itemCount } = parsePlanStructure(planMarkdown);
  const sectionCount = sections.length;
  const showOutline = sectionCount >= OUTLINE_MIN_SECTIONS;
  const statusPresentation = status === undefined ? undefined : PLAN_STATUS[status];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Badge variant="secondary">{gt({ context: "badge, noun" })`Plan`}</Badge>
          {statusPresentation ? (
            <Badge size="sm" variant={statusPresentation.variant}>
              {m(statusPresentation.label)}
            </Badge>
          ) : null}
          <h3
            data-thread-find-text="true"
            className="truncate text-sm font-medium text-foreground"
            dir={textDirection(title)}
          >
            {title}
          </h3>
        </div>
        {children}
      </div>
      {sectionCount > 0 || itemCount > 0 || linkedTodoProgress !== undefined ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground tabular-nums">
          {sectionCount > 0 ? (
            <span>
              {gt`${plural(
                { count: sectionCount },
                {
                  one: part`${{ count: sectionCount }} section`,
                  other: part`${{ count: sectionCount }} sections`,
                },
              )}`}
            </span>
          ) : null}
          {itemCount > 0 ? (
            <span>
              {gt`${plural(
                { count: itemCount },
                {
                  one: part`${{ count: itemCount }} item`,
                  other: part`${{ count: itemCount }} items`,
                },
              )}`}
            </span>
          ) : null}
          {linkedTodoProgress ? (
            <Badge size="sm" variant="outline">
              {gt`${{ done: linkedTodoProgress.done }}/${{ total: linkedTodoProgress.total }} tasks`}
            </Badge>
          ) : null}
          {showOutline ? (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-expanded={outlineOpen}
              onClick={() => setOutlineOpen((value) => !value)}
            >
              <ListTreeIcon aria-hidden />
              <T>Outline</T>
            </Button>
          ) : null}
        </div>
      ) : null}
      {showOutline && outlineOpen ? (
        <ol className="flex flex-col gap-0.5 border-l border-border/60 ps-2">
          {sections.map((section) => (
            <li key={section.id}>
              <button
                type="button"
                className={cn(
                  "block w-full truncate rounded-sm px-1.5 py-0.5 text-left text-2xs text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  section.level === 3 && "ps-4",
                )}
                onClick={onExpandPlan}
              >
                {section.title}
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
