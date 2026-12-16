import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { OmpAdapterV2Driver, OmpDriver } from "@t3tools/provider-omp/server";
import { describe } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  makeRpcReplayHarness,
  OMP_RPC_REPLAY_PROTOCOL,
} from "../src/orchestration-v2/Adapters/PiAdapter.testkit.ts";
import { itRunsReplayFixtures, runReplayFixture } from "../testkit/ProviderReplayFixtures.ts";

const harness = makeRpcReplayHarness(OmpDriver, OmpAdapterV2Driver, OMP_RPC_REPLAY_PROTOCOL, "omp");

describe("omp replay fixtures", () => {
  itRunsReplayFixtures("omp", (input) =>
    runReplayFixture({ ...input, harness }).pipe(Effect.provide(NodeCrypto.layerSecureRandom)),
  );
});
