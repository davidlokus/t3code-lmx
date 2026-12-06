// fork: unified segmented tool detail card (tool-call-ui-polish).
// One quiet surface with eyebrow-labelled sections, matching the Wave 2A OMP cards.

import { msg, useGT } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";

const COPY_TARGET = {
  target: "tool details",
  unavailableMessage: msg("Clipboard API is unavailable while copying tool details."),
  failureMessage: msg("Failed to copy tool details to the clipboard."),
};

/** A low-contrast copy icon that flashes a check once the text is on the clipboard. */
export function ToolCopyButton({
  text,
  label,
}: {
  readonly text: string;
  readonly label?: string;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({ timeout: 1500, target: COPY_TARGET });
  return (
    <Button
      size="icon-micro"
      variant="ghost-muted"
      aria-label={label ?? gt`Copy`}
      data-copied={isCopied ? "" : undefined}
      onClick={(event) => {
        event.stopPropagation();
        copyToClipboard(text, undefined);
      }}
    >
      {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
    </Button>
  );
}

/** The card frame. Sections divide themselves with hairlines; a failure only tints the border. */
export function ToolDetailCard({
  failed = false,
  className,
  children,
  ...props
}: ComponentProps<"div"> & { readonly failed?: boolean }) {
  return (
    <div
      {...props}
      data-tool-detail-card=""
      data-failed={failed ? "" : undefined}
      className={cn(
        "min-w-0 divide-y divide-border/55 overflow-hidden rounded-lg border bg-card/45",
        failed ? "border-destructive/40" : "border-border/65",
        className,
      )}
    >
      {children}
    </div>
  );
}

const SECTION_SCROLL = {
  input: "max-h-36 overflow-auto",
  output: "max-h-72 overflow-auto",
  none: "",
} as const;

export function ToolDetailSection({
  label,
  meta,
  actions,
  copyText,
  copyLabel,
  failed = false,
  scroll = "output",
  className,
  children,
}: {
  readonly label: ReactNode;
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
  readonly copyText?: string | null | undefined;
  readonly copyLabel?: string;
  readonly failed?: boolean;
  /** `none` hosts a child that owns its scroller, such as the live command output panel. */
  readonly scroll?: keyof typeof SECTION_SCROLL;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  return (
    <section data-tool-detail-section="" className="min-w-0">
      <div className="flex min-h-7 min-w-0 items-center justify-between gap-2 bg-muted/25 px-2.5 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 text-3xs font-medium tracking-wide text-muted-foreground/85 uppercase">
            {label}
          </span>
          {meta}
        </div>
        {actions || copyText ? (
          <div className="flex shrink-0 items-center gap-0.5">
            {actions}
            {copyText ? (
              <ToolCopyButton text={copyText} {...(copyLabel ? { label: copyLabel } : {})} />
            ) : null}
          </div>
        ) : null}
      </div>
      {children === undefined || children === null ? null : (
        <div
          className={cn(
            "min-w-0 px-2.5 py-2",
            SECTION_SCROLL[scroll],
            failed && "bg-destructive/5",
            className,
          )}
        >
          {children}
        </div>
      )}
    </section>
  );
}

/** Aligned two-column arguments: muted keys on the left, wrapped values on the right. */
export function ToolKeyValueArgs({
  rows,
}: {
  readonly rows: ReadonlyArray<{ readonly key: string; readonly value: ReactNode }>;
}) {
  return (
    <dl className="grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-3 gap-y-1">
      {rows.map((row) => (
        <div key={row.key} className="contents">
          <dt className="max-w-40 truncate text-muted-foreground">{row.key}</dt>
          <dd className="min-w-0 wrap-anywhere text-foreground/85">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
