import { xaiIcon } from "@t3tools/client-runtime/provider-clients";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { mSource, msg, useMessages } from "gt-react";
import { BotIcon } from "lucide-react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { ProviderPackageIcon } from "~/components/chat/ProviderPackageIcon";
import { type MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";

export interface AutoswarmProviderMeta {
  readonly canonicalId: string;
  readonly label: string;
  readonly monogram: string;
  readonly driverKind: ProviderDriverKind | null;
  readonly iconKind: "driver" | "xai" | "monogram" | "bot";
}

interface ProviderDefinition {
  readonly canonicalId: string;
  readonly aliases: ReadonlyArray<string>;
  readonly label: string;
  readonly monogram: string;
  readonly driverKind?: string;
  readonly iconKind?: "xai";
}

const KNOWN_PROVIDERS: ReadonlyArray<ProviderDefinition> = [
  {
    canonicalId: "claude-code",
    aliases: ["claude", "claude_code"],
    label: "Claude Code",
    monogram: "CC",
    driverKind: "claudeAgent",
  },
  {
    canonicalId: "codex",
    aliases: [],
    label: "Codex",
    monogram: "CX",
    driverKind: "codex",
  },
  {
    canonicalId: "muse",
    aliases: ["muse-code", "meta-muse-code"],
    // oxlint-disable-next-line t3code/no-untranslated-copy -- provider brand name
    label: "Muse",
    monogram: "MU",
    driverKind: "muse",
  },
  {
    canonicalId: "opencode",
    aliases: [],
    label: "OpenCode",
    monogram: "OC",
    driverKind: "opencode",
  },
  {
    canonicalId: "cursor",
    aliases: ["cursor-agent"],
    label: "Cursor",
    monogram: "CU",
    driverKind: "cursor",
  },
  {
    canonicalId: "copilot",
    aliases: ["github-copilot"],
    // oxlint-disable-next-line t3code/no-untranslated-copy -- provider brand name
    label: "Copilot CLI",
    monogram: "CP",
  },
  {
    canonicalId: "codebuddy",
    aliases: ["codebuddy-code"],
    label: "CodeBuddy",
    monogram: "CB",
  },
  {
    canonicalId: "hermes",
    aliases: ["hermes-agent"],
    // oxlint-disable-next-line t3code/no-untranslated-copy -- provider brand name
    label: "Hermes",
    monogram: "HM",
  },
  {
    canonicalId: "nanobot",
    aliases: ["nanobot-ai"],
    // oxlint-disable-next-line t3code/no-untranslated-copy -- provider brand name
    label: "Nanobot",
    monogram: "NB",
  },
  {
    canonicalId: "dsh",
    aliases: ["deepseek-harness"],
    // oxlint-disable-next-line t3code/no-untranslated-copy -- provider brand name
    label: "DeepSeek Harness",
    monogram: "DS",
  },
  {
    canonicalId: "grok",
    aliases: ["grok-build", "grok_build"],
    label: "Grok Build",
    monogram: "GK",
    iconKind: "xai",
  },
  {
    canonicalId: "kimi",
    aliases: ["kimi-code", "kimi-cli"],
    // oxlint-disable-next-line t3code/no-untranslated-copy -- provider brand name
    label: "Kimi Code",
    monogram: "KM",
  },
  {
    canonicalId: "jiuwen",
    aliases: ["jiuwenswarm", "jiuwen-swarm", "workswarm", "openjiuwen"],
    label: "JiuwenSwarm",
    monogram: "JW",
  },
  {
    canonicalId: "agy",
    aliases: ["antigravity", "antigravity-cli"],
    label: "Antigravity",
    monogram: "AG",
    driverKind: "antigravity",
  },
  {
    canonicalId: "pi",
    aliases: ["pi-agent", "pi-coding-agent"],
    label: "Pi",
    monogram: "PI",
    driverKind: "pi",
  },
  {
    canonicalId: "omp",
    aliases: ["oh-my-pi"],
    // oxlint-disable-next-line t3code/no-untranslated-copy -- provider brand name
    label: "Oh-My-Pi",
    monogram: "OM",
    driverKind: "omp",
  },
  {
    canonicalId: "devin",
    aliases: [],
    // oxlint-disable-next-line t3code/no-untranslated-copy -- provider brand name
    label: "Devin",
    monogram: "DV",
  },
];

const PROVIDER_LOOKUP = (() => {
  const map = new Map<string, AutoswarmProviderMeta>();
  for (const entry of KNOWN_PROVIDERS) {
    const meta: AutoswarmProviderMeta = {
      canonicalId: entry.canonicalId,
      label: entry.label,
      monogram: entry.monogram,
      driverKind: entry.driverKind ? ProviderDriverKind.make(entry.driverKind) : null,
      iconKind: entry.driverKind ? "driver" : (entry.iconKind ?? "monogram"),
    };
    map.set(entry.canonicalId, meta);
    for (const alias of entry.aliases) {
      map.set(alias, meta);
    }
  }
  return map;
})();

const UNKNOWN_PROVIDER_LABEL = msg({ context: "unknown AutoSwarm provider name" })`Unknown`;

function fallbackLabel(raw: string, resolve: MessageResolver): string {
  const cleaned = raw.trim();
  if (!cleaned) return resolve(UNKNOWN_PROVIDER_LABEL);
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function fallbackMonogram(raw: string): string {
  const parts = raw
    .trim()
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]!.charAt(0)}${parts[1]!.charAt(0)}`.toUpperCase();
  }
  const single = parts[0] ?? "";
  return single.slice(0, 2).toUpperCase() || "??";
}

export function resolveAutoswarmProviderMeta(
  provider: string | null | undefined,
  resolve: MessageResolver = mSource,
): AutoswarmProviderMeta {
  const normalized = provider?.trim().toLowerCase() ?? "";
  if (!normalized) {
    return {
      canonicalId: "unknown",
      label: resolve(UNKNOWN_PROVIDER_LABEL),
      monogram: "??",
      driverKind: null,
      iconKind: "bot",
    };
  }
  const known = PROVIDER_LOOKUP.get(normalized);
  if (known) return known;
  return {
    canonicalId: normalized,
    label: fallbackLabel(provider ?? normalized, resolve),
    monogram: fallbackMonogram(provider ?? normalized),
    driverKind: null,
    iconKind: "bot",
  };
}

export function AutoswarmProviderIcon({
  provider,
  size = "sm",
  className,
}: {
  readonly provider: string | null | undefined;
  readonly size?: "xs" | "sm";
  readonly className?: string;
}) {
  const resolve = useMessages();
  const meta = resolveAutoswarmProviderMeta(provider, resolve);
  const boxClass = size === "xs" ? "size-4" : "size-5";
  const iconClass = size === "xs" ? "size-3" : "size-3.5";

  if (meta.iconKind === "driver" && meta.driverKind !== null) {
    return (
      <span
        data-autoswarm-provider={meta.canonicalId}
        className={cn("inline-flex shrink-0 items-center justify-center", boxClass, className)}
      >
        <ProviderInstanceIcon
          driverKind={meta.driverKind}
          displayName={meta.label}
          size="compact"
          iconClassName={iconClass}
        />
      </span>
    );
  }

  if (meta.iconKind === "xai") {
    return (
      <span
        data-autoswarm-provider={meta.canonicalId}
        className={cn("inline-flex shrink-0 items-center justify-center", boxClass, className)}
      >
        <ProviderPackageIcon icon={xaiIcon} className={cn("shrink-0", iconClass)} aria-hidden />
      </span>
    );
  }

  if (meta.iconKind === "monogram") {
    return (
      <span
        data-autoswarm-provider={meta.canonicalId}
        aria-hidden
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-sm border border-border/70 bg-muted/70 font-mono font-semibold text-foreground/85 uppercase",
          size === "xs" ? "size-4 text-4xs leading-none" : "size-5 text-4xs leading-none",
          className,
        )}
      >
        {meta.monogram}
      </span>
    );
  }

  return (
    <span
      data-autoswarm-provider={meta.canonicalId}
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-sm border border-border/70 bg-muted/60 text-muted-foreground",
        boxClass,
        className,
      )}
    >
      <BotIcon className={iconClass} />
    </span>
  );
}

export function AutoswarmProviderBadge({
  provider,
  size = "sm",
  className,
}: {
  readonly provider: string | null | undefined;
  readonly size?: "xs" | "sm";
  readonly className?: string;
}) {
  const resolve = useMessages();
  const meta = resolveAutoswarmProviderMeta(provider, resolve);
  return (
    <span
      data-testid="autoswarm-provider-badge"
      data-provider={meta.canonicalId}
      className={cn(
        "inline-flex min-w-0 max-w-full shrink-0 items-center gap-1 rounded-sm border border-border/70 bg-muted/40 text-foreground/90",
        size === "xs" ? "h-4.5 px-1 text-3xs leading-none" : "h-5 px-1.5 text-2xs leading-none",
        className,
      )}
    >
      <AutoswarmProviderIcon provider={provider} size="xs" />
      <span className="truncate font-medium">{meta.label}</span>
    </span>
  );
}
