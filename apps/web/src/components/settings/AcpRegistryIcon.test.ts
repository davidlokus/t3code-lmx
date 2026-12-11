import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  officialAcpRegistryIconUrlForAgentId,
  resolveOfficialAcpRegistryIconUrl,
} from "./AcpRegistryIcon";
import { resolveBundledAcpRegistryIcon } from "../../fork/acpRegistryIcons";

describe("ACP Registry icon cache", () => {
  const stored = new Map<string, Response>();
  const match = vi.fn(async (url: string) => stored.get(url)?.clone());
  const put = vi.fn(async (url: string, response: Response) => {
    stored.set(url, response.clone());
  });
  const fetchIcon = vi.fn();

  beforeEach(() => {
    stored.clear();
    match.mockClear();
    put.mockClear();
    fetchIcon.mockReset();
    vi.stubGlobal("caches", { open: vi.fn(async () => ({ match, put })) });
    vi.stubGlobal("fetch", fetchIcon);
  });

  it("accepts only credential-free HTTPS URLs on the official CDN", () => {
    expect(
      resolveOfficialAcpRegistryIconUrl(
        "https://cdn.agentclientprotocol.com/registry/icons/gemini.png",
      ),
    ).toBe("https://cdn.agentclientprotocol.com/registry/icons/gemini.png");
    expect(
      resolveOfficialAcpRegistryIconUrl("http://cdn.agentclientprotocol.com/icon.png"),
    ).toBeNull();
    expect(
      resolveOfficialAcpRegistryIconUrl("https://cdn.agentclientprotocol.com.evil/icon.png"),
    ).toBeNull();
    expect(
      resolveOfficialAcpRegistryIconUrl("https://user@cdn.agentclientprotocol.com/icon.png"),
    ).toBeNull();
    expect(
      resolveOfficialAcpRegistryIconUrl("https://cdn.agentclientprotocol.com:8443/icon.png"),
    ).toBeNull();
    expect(officialAcpRegistryIconUrlForAgentId("kilo")).toBe(
      "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
    );
    expect(officialAcpRegistryIconUrlForAgentId("../kilo")).toBeNull();
  });

  it("matches bundled official SVGs only for exact official CDN agent URLs", () => {
    for (const agentId of ["cursor", "devin", "factory-droid", "grok-build", "kimi", "kimi-code"]) {
      expect(resolveBundledAcpRegistryIcon(officialAcpRegistryIconUrlForAgentId(agentId))).not.toBe(
        null,
      );
    }
    expect(resolveBundledAcpRegistryIcon(officialAcpRegistryIconUrlForAgentId("kilo"))).toBeNull();
    expect(
      resolveBundledAcpRegistryIcon("https://cdn.agentclientprotocol.com/registry/icons/devin.png"),
    ).toBeNull();
    expect(resolveBundledAcpRegistryIcon(null)).toBeNull();
  });
});
