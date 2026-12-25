import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { providerColors } from "./providerColors";

export const PROVIDER_ORDER: readonly UsageProviderKind[] = [
  "codex",
  "claude",
  "grok",
  "cursor",
  "opencode",
  "antigravity",
  "pi",
  "omp", // fork:
  "mcode", // fork:
  "githubCopilot",
  "muse",
  "kimi", // fork: opt-in local history
  "zai",
];

export function usageProviderKind(driver: string): UsageProviderKind | null {
  if (driver === "claudeAgent") return "claude";
  return PROVIDER_ORDER.find((kind) => kind === driver) ?? null;
}

export const PROVIDER_LABEL: Record<UsageProviderKind, string> = {
  claude: "Claude Code",
  codex: "Codex",
  grok: PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make("grok")] ?? "Grok",
  cursor: PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make("cursor")] ?? "Grok Build",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  pi: "Pi",
  omp: "omp", // fork:
  mcode: "MiniMax Code", // fork:
  githubCopilot: "GitHub Copilot",
  muse: "Muse Code",
  kimi: "Kimi Code",
  zai: "Z.ai / BigModel",
};

export function useProviderColors(): Record<UsageProviderKind, string> {
  return providerColors(useAppearancePreferences().themeAppearance);
}

export function useUsageMixColors() {
  const { themeAppearance: scheme } = useAppearancePreferences();
  const dark = scheme === "dark";
  return {
    input: dark ? "#939393" : "#848484",
    cacheRead: dark ? "#646464" : "#c0c0c0",
    cacheWrite: dark ? "#b5b5b5" : "#6d6d6d",
    output: dark ? "#e6e6e6" : "#3c3c43",
    other: dark ? "#7a7a7a" : "#a3a3a3",
    standard: dark ? "#646464" : "#b8b8b8",
    fast: dark ? "#a3a3a3" : "#797979",
    ultrafast: dark ? "#e6e6e6" : "#3c3c43",
  };
}
