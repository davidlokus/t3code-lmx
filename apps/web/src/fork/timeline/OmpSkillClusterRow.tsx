// fork: clusters consecutive skill:// reads into one interactive pill row (Wave 2A).

import { useSyncLayout } from "@legendapp/list/react";
import { plural, part, useGT } from "gt-react";
import { BookOpenIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";

export interface OmpSkillClusterItem {
  readonly id: string;
  readonly name: string;
}

export function OmpSkillClusterRow({
  skills,
  renderSkillDetail,
}: {
  readonly skills: ReadonlyArray<OmpSkillClusterItem>;
  /** Renders the selected skill's own inspector body; the cluster owns the toggle. */
  readonly renderSkillDetail: (id: string) => ReactNode;
}) {
  const gt = useGT();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const syncLayout = useSyncLayout();
  const toggleSkill = (id: string) => {
    setSelectedId((current) => (current === id ? null : id));
    syncLayout();
  };
  return (
    <div className="rounded-lg border border-border/65 bg-card/45 px-2.5 py-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <BookOpenIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
        <span className="text-xs font-medium text-foreground">
          {gt`${plural(
            { count: skills.length },
            {
              one: part`Loaded ${{ count: skills.length }} skill`,
              other: part`Loaded ${{ count: skills.length }} skills`,
            },
          )}`}
        </span>
        {skills.map((skill) => (
          <button
            key={skill.id}
            type="button"
            aria-expanded={selectedId === skill.id}
            onClick={() => toggleSkill(skill.id)}
            className={cn(
              "min-w-0 max-w-full truncate rounded-full border border-border/65 bg-muted/55 px-2 py-0.5 text-2xs text-muted-foreground transition-colors hover:border-border hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              selectedId === skill.id && "border-border bg-muted text-foreground",
            )}
          >
            {skill.name}
          </button>
        ))}
      </div>
      {selectedId === null ? null : <div className="mt-2">{renderSkillDetail(selectedId)}</div>}
    </div>
  );
}
