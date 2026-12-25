import type { UsageSourceKind } from "@t3tools/client-runtime/usage-sources";
import { officialAcpRegistryIconUrlForAgentId } from "@t3tools/contracts/acpRegistry";
import { CloudIcon, DatabaseIcon, LinkIcon, NetworkIcon } from "lucide-react";

import { GitHubIcon, OllamaIcon, OpenAI, OpenRouterIcon } from "~/components/Icons";

import { BundledAcpRegistryIcon, resolveBundledAcpRegistryIcon } from "../acpRegistryIcons";

export interface UsageSourceSupport {
  /** The server decodes omp, kimi and zai. */
  readonly supportsExtendedSources?: boolean | undefined;
  /** The server decodes openrouter, copilot, ollama and openaiApi. */
  readonly supportsExternalSources?: boolean | undefined;
}

/** The kinds a server can save. An older one rejects settings that hold a kind it doesn't know. */
export const availableUsageSourceKinds = ({
  supportsExtendedSources = true,
  supportsExternalSources = true,
}: UsageSourceSupport): ReadonlyArray<UsageSourceKind> => [
  "cliproxy",
  "http",
  ...(supportsExtendedSources ? (["omp", "kimi", "zai"] as const) : []),
  ...(supportsExternalSources ? (["openrouter", "copilot", "ollama", "openaiApi"] as const) : []),
];

const KIMI_ICON = resolveBundledAcpRegistryIcon(officialAcpRegistryIconUrlForAgentId("kimi"));

export function UsageSourceKindIcon({ kind }: { readonly kind: UsageSourceKind }) {
  switch (kind) {
    case "cliproxy":
      return <NetworkIcon aria-hidden />;
    case "http":
      return <LinkIcon aria-hidden />;
    case "omp":
      return <DatabaseIcon aria-hidden />;
    case "kimi":
      return KIMI_ICON ? <BundledAcpRegistryIcon icon={KIMI_ICON} /> : <CloudIcon aria-hidden />;
    case "zai":
      return <CloudIcon aria-hidden />;
    case "openrouter":
      return <OpenRouterIcon aria-hidden />;
    case "copilot":
      return <GitHubIcon aria-hidden />;
    case "ollama":
      return <OllamaIcon aria-hidden />;
    case "openaiApi":
      return <OpenAI aria-hidden />;
  }
}
