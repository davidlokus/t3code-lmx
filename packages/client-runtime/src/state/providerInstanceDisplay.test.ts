import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";

import { createProviderInstanceBadgeResolver } from "./providerInstanceDisplay.ts";

// fork: a local command that names an official registry agent keeps that agent's identity.
it("tells local ACP commands apart by their registry agent", () => {
  const agents = { devin: "devin", droid: " factory-droid ", droid_2: "factory-droid", custom: "" };
  const badgeFor = createProviderInstanceBadgeResolver({
    providers: Object.keys(agents).map((instanceId) => ({
      instanceId,
      driver: "acpRegistry",
      enabled: true,
    })),
    settings: {
      providerInstances: Object.fromEntries(
        Object.entries(agents).map(([instanceId, agentId]) => [
          instanceId,
          { driver: "acpRegistry", enabled: true, config: { source: "local", agentId } },
        ]),
      ),
    },
  } as unknown as ServerConfig);

  expect(Object.keys(agents).map((id) => badgeFor(ProviderInstanceId.make(id))?.showBadge)).toEqual(
    [false, true, true, false],
  );
});
