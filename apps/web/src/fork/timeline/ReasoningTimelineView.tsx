// fork: reasoning visual stratification for the timeline (Wave 2A).

import { useGT } from "gt-react";
import type { ReactNode } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import {
  sliceThoughtPreviewSource,
  thoughtPreviewMarkdown,
} from "~/components/chat/TimelineWorkEntryRow.logic";
import { extractReasoningHeadline } from "./ompPayloads";

/** A neutral rail and the muted prose scale keep a trace below the final assistant reply. */
export function ReasoningTraceRail({ children }: { readonly children: ReactNode }) {
  return (
    <div className="border-l-2 border-border/70 pl-3 text-xs leading-relaxed text-muted-foreground">
      {children}
    </div>
  );
}

export function ReasoningCollapsedLabel({
  detail,
  inProgress,
  cwd,
}: {
  readonly detail: string;
  readonly inProgress: boolean;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const label = inProgress ? gt`Thinking` : gt`Thought`;
  const headline = extractReasoningHeadline(detail);
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <span className="shrink-0 rounded-sm bg-muted/60 px-1.5 py-0.5 text-3xs text-muted-foreground">
        {label}
      </span>
      {headline ? (
        <span className="min-w-0 truncate font-medium text-foreground/75">{headline}</span>
      ) : (
        <ChatMarkdown
          inline
          text={sliceThoughtPreviewSource(detail)}
          cwd={cwd}
          parseRawHtml={false}
          extensions={thoughtPreviewMarkdown(label)}
        />
      )}
    </span>
  );
}
