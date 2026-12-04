# omp-live-controls-backend Specification

## Purpose

Expose additive, capability-negotiated WebSocket RPCs backed by live OMP v19.4.3 RPC sessions for subagent transcript inspection/steering/cancellation, interactive TODO synchronization, goal management, and `/btw` side-question workflows, with strict authorization scopes, bounded wire payloads, and zero regressions on non-OMP threads or older servers.

## ADDED Requirements

### Requirement: Additive OMP Live Control Wire Contracts and Authorization

The contract and server layers SHALL register additive optional `omp.*` WS RPCs with strict read/operate scope separation.

#### Scenario: Read and operate RPCs declare distinct authorization scopes

- **WHEN** `omp.getCapabilities`, `omp.getSubagentMessages`, `omp.getGoal`, and `omp.getBtwHistory` are registered in `WS_METHODS`, `WsRpcGroup`, `RPC_REQUIRED_SCOPES`, and `RPC_AGGREGATES`
- **THEN** each read RPC MUST require `AuthOrchestrationReadScope`
- **AND** `omp.steerSubagent`, `omp.cancelSubagent`, `omp.setTodos`, `omp.setGoal`, `omp.askBtw`, and `omp.cancelBtw` MUST each require `AuthOrchestrationOperateScope` in both `RPC_REQUIRED_SCOPES` and `CLIENT_GUARDED_RPC_SCOPES`

#### Scenario: Contracts validate non-empty inputs and provide unavailable fallbacks

- **WHEN** invalid empty strings are passed to `steerSubagent`, `cancelSubagent`, `askBtw`, or `setGoal` (`create`)
- **THEN** schema decoding MUST reject the malformed payload
- **AND** helper factories (`unavailableOmpCapabilities`) MUST construct valid fallback results for inactive threads and older servers

### Requirement: Scoped Live OMP Connection Registry

`packages/provider-omp` SHALL track active non-fork OMP RPC connections by `ThreadId` with race-safe scoped cleanup.

#### Scenario: Live connections register on connect and unregister without clobbering newer connections

- **WHEN** `OmpAdapterV2Driver` connects a non-fork session carrying `T3CODE_THREAD_ID`
- **THEN** `liveControls.ts` MUST register that connection for the thread and remove it in an `Effect.Scope` finalizer only if the currently registered handle still matches the closing connection
- **AND** `--fork` inspection connections MUST NOT overwrite or register over the thread's live session

### Requirement: Bounded OMP Live Control Handlers

`packages/provider-omp/src/server/liveControls.ts` SHALL translate between T3 WS RPC payloads and OMP v19.4.3 RPC commands while bounding output size and failing gracefully on unavailable sessions or errors.

#### Scenario: Subagent messages, steering, and cancellation normalize IDs and bound output

- **WHEN** `getOmpSubagentMessages`, `steerOmpSubagent`, or `cancelOmpSubagent` is called with either a raw OMP `subagentId` or a T3 `nativeTaskRef` (`${toolCallId}:subagent:${taskKey}`)
- **THEN** the adapter MUST strip the `:subagent:` prefix before sending the OMP RPC command
- **AND** `getOmpSubagentMessages` MUST normalize and cap returned messages (max 200 messages, max 16,384 chars per text/thinking block) while preserving `sessionFile`, `fromByte`, `nextByte`, and `reset`

#### Scenario: Interactive todos, goal, and btw proxy live OMP commands with graceful degradation

- **WHEN** an active OMP session exists for `threadId`
- **THEN** `setOmpTodos`, `getOmpGoal`, `setOmpGoal`, `getOmpBtwHistory`, `askOmpBtw`, and `cancelOmpBtw` MUST invoke the corresponding OMP 19.4.3 RPC commands (`set_todos`, `goal`, `get_btw_history`, `btw`, `btw_cancel`) with bounded timeouts and return normalized results
- **WHEN** no active OMP session exists for `threadId` or the OMP RPC fails or times out
- **THEN** read handlers MUST return `{ available: false, ... }` and write handlers MUST return `{ ok: false, error: ... }` without throwing unhandled exceptions

### Requirement: Client-Runtime Atoms with Older-Server Capability Degradation

`packages/client-runtime/src/state/server.ts` SHALL expose query atom families and RPC commands for all `omp.*` live controls with graceful degradation against older servers.

#### Scenario: Unknown RPC method falls back cleanly on older servers

- **WHEN** a client queries `ompCapabilities`, `ompSubagentMessages`, `ompGoal`, or `ompBtwHistory` against a server that does not implement `omp.*` RPCs (`Unknown request tag: omp.*`)
- **THEN** the query atom MUST catch `isUnknownRpcMethodCause` and resolve to the unavailable fallback payload instead of crashing the view
- **AND** all 6 write operations MUST be exposed via `createEnvironmentRpcCommand`
