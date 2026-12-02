# Specification: AutoSwarm Observer Panel (Phase 1 · Read-Only)

## Purpose

Provide an environment-scoped, opt-in, zero-sidecar, read-only AutoSwarm observer in T3 Lab (Extend) that discovers AutoSwarm sessions, worker hierarchies, approvals/interactions, peer messages, and on-demand paginated event streams across all 17 supported providers (including Devin and generic ACP fallback) without modifying core orchestration streams or introducing write operations.

## ADDED Requirements

### Requirement: Opt-In Environment Settings and Bidirectional Capability Negotiation

The server settings contract SHALL provide a per-environment `autoswarmObserver` configuration (`enabled: boolean`, default `false`; `homePath: string`, default `""`), and clients and servers SHALL perform bidirectional capability negotiation via `ExecutionEnvironmentCapabilities.autoswarmObserver` and the `clientCapabilities` query parameter `autoswarmObserver`.

#### Scenario: Observer defaults to disabled and performs zero filesystem I/O when off

- **WHEN** `autoswarmObserver.enabled` is `false` (including fresh environments and settings-file corruption recovery)
- **THEN** the server SHALL NOT read, stat, list, or watch any path under `AUTOSWARM_HOME`
- **AND** `autoswarm.listSessions` SHALL return `{ enabled: false, exists: false, sessions: [], assistants: [], warnings: [] }`
- **AND** `autoswarm.getCallDetail` SHALL fail with `AutoswarmObserverError` having `reason: "disabled"`

#### Scenario: Older clients do not receive custom host paths or fail schema decoding

- **WHEN** a client connects without `autoswarmObserver` in `clientCapabilities`
- **THEN** `redactServerSettingsForClient` SHALL normalize `autoswarmObserver` to `{ enabled: false, homePath: "" }` in the delivered `ServerSettings`
- **AND** subsequent settings patches from that older client omitting `autoswarmObserver` SHALL preserve the server's stored `autoswarmObserver` settings unchanged

#### Scenario: Newer clients degrade cleanly against older servers

- **WHEN** the web client connects to an environment whose `ExecutionEnvironmentCapabilities.autoswarmObserver` is not `true`
- **THEN** Settings → Labs, Settings search, Sidebar utility navigation, and Command Palette SHALL hide AutoSwarm observer controls for that environment
- **AND** navigating directly to `/swarm?env=<olderEnv>` SHALL display a clear unsupported-server state without issuing unknown RPCs

### Requirement: Read-Only AutoSwarm Home Resolution and macOS TCC-Safe Path Guard

`AutoswarmObserverService` SHALL resolve `AUTOSWARM_HOME` in order `settings.autoswarmObserver.homePath` > `process.env.AUTOSWARM_HOME` > platform default (`~/Library/Application Support/autoswarm` on macOS, `${XDG_STATE_HOME || ~/.local/state}/autoswarm` on Linux, `${LOCALAPPDATA || ~/AppData/Local}/autoswarm` on Windows), SHALL NEVER create directories or lock files, and SHALL enforce strict path security and macOS TCC protection.

#### Scenario: Missing AutoSwarm home directory degrades cleanly without creating files

- **WHEN** `autoswarmObserver.enabled` is `true` and the resolved `AUTOSWARM_HOME` does not exist
- **THEN** the observer SHALL return `{ enabled: true, exists: false, sessions: [], assistants: [], warnings: [] }`
- **AND** SHALL NOT call `mkdir`, write any file, or create any `.lock` entry

#### Scenario: Forbidden paths and macOS TCC-protected directories are rejected fail-closed

- **WHEN** `autoswarmObserver.homePath` or `AUTOSWARM_HOME` points to `~/.t3/userdata`, the server's own state directory, or (on macOS) any TCC-protected directory (`~/Desktop`, `~/Documents`, `~/Downloads`, `~/Movies`, `~/Music`, `~/Pictures`, `~/Library/Mail`, `~/Library/Messages`, `~/Library/Safari`, `~/Library/Calendars`, `~/Library/Contacts`, `~/Library/Reminders`, `~/Library/Photos`, `~/Library/CloudStorage`, `~/Library/Mobile Documents`, `/Volumes`) directly or through an ancestor symlink
- **THEN** outermost-first per-scan ancestor `readLink` validation (capped at 128 ancestors, allowing only benign macOS `/var -> private/var` and `/tmp -> private/tmp`) SHALL reject the path before calling `stat` or `readdir` on protected directories
- **AND** the observer SHALL return a structured `home_rejected_tcc` or `home_rejected_forbidden` warning with empty results

#### Scenario: Internal symlinks and invalid record identifiers are rejected

- **WHEN** a directory entry inside `AUTOSWARM_HOME` is a symbolic link or a caller supplies a `callId` failing `/^call_[a-f0-9]{1,64}$/`
- **THEN** internal symlinks SHALL be skipped via `lstat` with a `symlink_skipped` warning and never followed outside the canonical root
- **AND** invalid RPC record identifiers SHALL fail immediately with `AutoswarmObserverError` (`reason: "invalid_id"`) before any path join

### Requirement: Pure-Node Cross-Platform Call State and Process Liveness Derivation

The server SHALL derive each call's state (`running`, `completed`, `failed`, `cancelled`, `interrupted`) without invoking Python or creating lock files, closing the publish-then-exit race and handling macOS locale variations safely.

#### Scenario: Terminal result takes precedence without probing process liveness

- **WHEN** `calls/<call_id>/result.json` exists
- **THEN** the call state SHALL be `result.outcome` (`completed`, `failed`, or `cancelled`, defaulting to `failed`)
- **AND** negative POSIX signal exit codes such as `-15` SHALL be preserved verbatim without failing schema decoding
- **AND** no process liveness probe SHALL run for that call

#### Scenario: Active calls verify liveness safely and double-read result.json before marking interrupted

- **WHEN** `calls/<call_id>/result.json` is absent
- **THEN** Linux SHALL check `/proc/locks` FLOCK inode match on existing `runner.lock` before falling back to `/proc/<pid>/stat` (rejecting zombie state `Z`)
- **AND** Windows SHALL probe byte 0 read-only on existing `runner.lock` (`EBUSY`/`EACCES` indicates alive) before falling back to `process.kill(pid, 0)`
- **AND** macOS SHALL pre-check `process.kill(pid, 0)` then run `ps` without a shell, matching `handle.identity` directly or falling back to `LC_ALL=C` `lstart` within ±5 seconds of `handle.started_at` while rejecting zombie state `Z`
- **AND** when the liveness check returns not alive, the scanner SHALL re-read `result.json` once before classifying the call as `interrupted`

### Requirement: Session Hierarchy, Aliasing, Cycle Guard, and Needs-User Projection

The server SHALL project raw agents, calls, approvals, and messages into deterministic session trees matching AutoSwarm Desk semantics while tolerating legacy records and cyclic ownership graphs.

#### Scenario: Managed workers, host aliases, and assistants partition cleanly

- **WHEN** a child agent's `parent` binding matches a managed worker's `provider:native_session_id`
- **THEN** the host controller SHALL alias to the managed worker instead of creating a duplicate root session
- **AND** `desk-assistant` / `desk-assistant.*` agents owned by a single `desk_controller` SHALL be separated into `assistants[]` rather than `sessions[]`
- **AND** cyclic `owner_id` references SHALL terminate via cycle detection and surface under a synthetic `unresolved:*` external root with `missingOwner: true`

#### Scenario: Approvals, interactions, and dual-shape records derive node state and Needs-You counts accurately

- **WHEN** a call has approvals/interactions (with string or numeric `native_request_id`) and agent messages (with or without `delivery.json`)
- **THEN** `pending` SHALL be true only when the call is alive and lacks `decision.json`, `resolution.json`, and `cancel.json`
- **AND** `needsUser` SHALL be true when `pending` is true and (`user_required` is true, or `delegate_to_parent` is false, or the parent node is absent or not `running`)
- **AND** node state SHALL promote to `waiting` if any attached request has `needsUser`, else `delegated` if any attached request is `pending`
- **AND** messages lacking `delivery.json` SHALL default to `deliveryState: "queued"`
- **AND** session `done` SHALL be true only when every member state is in `completed | failed | cancelled` (`interrupted` SHALL NOT count as `done`)

### Requirement: On-Demand Backward-Paginated Event Stream and 17-Provider Lens Normalization

`autoswarm.getCallDetail` SHALL load `events.jsonl` (or `live.jsonl` while active) on demand using UTF-8 byte offsets and normalize events across all 17 AutoSwarm providers (`claude-code`, `codex`, `muse`, `opencode`, `cursor`, `copilot`, `codebuddy`, `hermes`, `nanobot`, `dsh`, `grok`, `kimi`, `jiuwen`, `agy`, `pi`, `omp`, `devin`) plus generic ACP and unknown provider fallback without ever loading stream files during session listing.

#### Scenario: Backward byte-offset paging handles partial lines, oversized single lines, replay markers, and capture truncation

- **WHEN** `autoswarm.getCallDetail` reads a stream file with `PAGE_BYTES = 524_288` and `PAGE_LINES = 400`
- **THEN** trailing incomplete UTF-8/JSON lines after the last `0x0a` byte SHALL be trimmed safely
- **AND** when a single JSONL line exceeds 512 KiB (such as a 556 KiB `omp` `agent_end` line), the pager SHALL scan backward up to a 4 MiB cap to the preceding newline, emit a single `notice` event recording the skipped oversized line, and return `before` positioned before that line so paging always makes progress
- **AND** encountering `{"autoswarm":"prompt"}` SHALL discard preceding replay events in the page and set `before = 0`
- **AND** encountering `{"autoswarm":"capture_truncated"}` SHALL set `captureTruncated: true` and emit a truncation `notice`
- **AND** `raw` payloads SHALL be omitted by default and capped at 2,048 characters when `includeRaw: true`

#### Scenario: Missing events.jsonl under capture auto degrades gracefully

- **WHEN** a completed call (such as `claude-code`, `codex`, `cursor`, `hermes`, `kimi`, or `grok` under `events.capture: "auto"`) has no `events.jsonl` and no active `live.jsonl`
- **THEN** `autoswarm.getCallDetail` SHALL succeed with `stream.available: false` and `stream.source: "none"` while still returning full `prompt`, `result`, `approvals`, and `messages`

#### Scenario: All 17 providers and generic ACP streams normalize events and silence known telemetry noise

- **WHEN** stream events originate from Claude Code, Codex, Muse, OpenCode (ACP or HTTP SSE), ACP providers (including `agy`, `cursor`, `grok`, `kimi`, `copilot`, `codebuddy`, `hermes`, `nanobot`, `dsh`, `jiuwen`, `devin`, or unknown ACP-shaped streams), Pi, or Oh-My-Pi (`omp`)
- **THEN** the lens SHALL map messages, thoughts, normalized tool kinds (`read|search|edit|execute|fetch|think|other`), plans, usage, turns, and errors consistently
- **AND** known vendor noise (`_`-prefixed ACP notifications, `muse` `session/*` / `hookRun` / `reminderChild`, and `omp` `prompt_result` / `session_settled`) SHALL be silenced so timelines remain readable

### Requirement: Dedicated Read-Only RPC Surface, Debounced Live Subscriptions, and Stream Isolation

AutoSwarm observer data SHALL be served exclusively through dedicated read-only WebSocket RPC methods authorized with `AuthOrchestrationReadScope`, using debounced filesystem watching without bloating `ShellStream` or `ThreadStream`.

#### Scenario: Subscriptions emit only on meaningful state change and stay idle when no calls are active

- **WHEN** a client subscribes to `autoswarm.subscribeSessions` or `autoswarm.subscribeCounts` on an enabled environment
- **THEN** filesystem bursts inside `AUTOSWARM_HOME` SHALL be debounced (~150ms) and deduplicated so unchanged snapshots do not emit redundant frames
- **AND** periodic liveness re-checks (3s) SHALL run ONLY while at least one scanned call lacks `result.json`
- **AND** `ShellStream` and `ThreadStream` payloads SHALL remain completely unchanged

### Requirement: Web AutoSwarm Observer UI, Entry Points, Thread Link, and Localization

The web client SHALL expose a dedicated `/swarm` observer workspace, minimal entry-point hooks, optional thread HUD call links, and complete 10-locale translations.

#### Scenario: User enables AutoSwarm Observer in Settings and navigates via Sidebar or Command Palette

- **WHEN** an environment advertises `capabilities.autoswarmObserver === true` and the user enables AutoSwarm Observer (with optional custom home path) in Settings → Labs
- **THEN** the Sidebar footer displays the Swarm utility icon with live `Needs you` / `Running` badge counts from `autoswarm.subscribeCounts`, and Command Palette offers `Open AutoSwarm observer`
- **AND** navigating to `/swarm` renders the 3-tab session list (`Needs you` / `Running` / `All`), multi-environment selector, session hierarchy tree, peer-to-peer message timeline, and Worker detail inspector reusing `<ChatMarkdown>` and displaying badges for all 17 providers (including `agy`, `pi`, `omp`, and `devin`)

#### Scenario: Thread HUD surfaces a direct link when a thread references an AutoSwarm call ID

- **WHEN** an active thread projection on an AutoSwarm-enabled environment references one or more `call_<hex>` identifiers in its visible tool activity or assistant output
- **THEN** the Thread HUD SHALL render a compact read-only AutoSwarm link card navigating directly to `/swarm?env=<environmentId>&call=<callId>` without modifying core orchestration state

#### Scenario: All user-facing UI strings pass localization checks

- **WHEN** `vp run i18n:check` executes against the repository
- **THEN** every new user-facing string in `/swarm`, Labs settings, Sidebar, Command Palette, and Thread HUD SHALL be wrapped with `gt-react` and translated across all 10 non-English web locale files

### Requirement: Phase 1 Read-Only Boundary

Phase 1 SHALL NOT execute any AutoSwarm CLI mutation commands or mutate any file under `AUTOSWARM_HOME`, while presenting clear read-only status and CLI copy helpers for pending approvals/interactions to prepare for Phase 2.

#### Scenario: Pending approval or interaction in Worker Inspector remains strictly read-only

- **WHEN** a user inspects a call with a pending approval or interaction in Phase 1
- **THEN** the UI SHALL clearly indicate read-only observation mode and offer a copyable CLI command hint without invoking any server-side mutation RPC or child process
