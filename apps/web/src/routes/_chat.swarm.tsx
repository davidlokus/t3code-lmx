import { createFileRoute } from "@tanstack/react-router";

import { AutoSwarmPage } from "../fork/autoswarm/AutoSwarmPage";
import { validateAutoswarmSearch } from "../fork/autoswarm/autoswarmTurns.logic";

export const Route = createFileRoute("/_chat/swarm")({
  validateSearch: validateAutoswarmSearch,
  component: AutoSwarmPage,
});
