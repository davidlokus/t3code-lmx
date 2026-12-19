# mcode-provider-core Delta Specification (Wave 2)

## ADDED Requirements

### Requirement: Local Historical Usage Scanning from MiniMax Code Runtime SQLite

The `mcode` provider driver SHALL expose a `kind: "scan"` `ProviderUsageReader` under `UsageProviderKind` `"mcode"` that reads `<dataDir>/v2/sqlite/runtime-state.sqlite` strictly read-only, maps MiniMax Code's token usage and session attribution into `UsageRecord`, and preserves backward compatibility with Wave 1 and older servers via an additive optional `extraUsageProviders` wire field.

#### Scenario: Read-only SQLite usage scan maps uncached input, cache tokens, titles, and project cwd accurately

- **WHEN** `mcodeUsageReader.scan` reads a profile data directory containing `v2/sqlite/runtime-state.sqlite` with rows in `local_runtime_token_usage` joined to `local_runtime_sessions`
- **THEN** each positive-token row produces a `UsageRecord` with `provider: "mcode"`, a physical-database-scoped `dedupeKey` (`"mcode:<dbIdentity>:<id>"`) so independent profile databases never collide on row IDs, `totals.uncachedInputTokens = input_tokens`, `totals.cachedInputTokens = cache_read_tokens`, `totals.cacheCreationTokens = cache_write_tokens`, `totals.outputTokens = max(output_tokens, reasoning_tokens)`, `totals.reasoningTokens = reasoning_tokens`, `cwd` from `project_workspace_dir || workspace_dir`, and `sessionTitles` from `local_runtime_sessions.title`

#### Scenario: Zero subscription cost falls back to rate-table pricing and missing models remain honest

- **WHEN** a `local_runtime_token_usage` row has `cost_usd = 0` or `NULL`, or has a `NULL`/empty `model` column
- **THEN** `cost_usd <= 0` maps to `reportedCostUsd: null` with a normalized `rateModel` fallback (stripping a leading `minimax/` prefix when present) so T3 pricing can estimate cost without fabricating `$0`, and rows with missing `model` use `"unknown"` so token totals remain preserved and unpriced

#### Scenario: Incremental snapshot caching and fail-soft behavior on missing, busy, or corrupt databases

- **WHEN** `runtime-state.sqlite` is missing, has an unchanged `(dev, ino, birthtimeNs, main stat, wal stat)` stamp, or is corrupt / missing expected tables
- **THEN** a missing database returns `files: null` with `status: "ok"`, an unchanged database serves cached records without reopening SQLite, and a corrupt or incomplete database returns `status: "partial"` with an actionable message without throwing or writing to the database

#### Scenario: Multi-profile isolation and wire backward compatibility for UsageProviderKind

- **WHEN** two `mcode` instances target different `profile` / `MINIMAX_DATA_DIR` paths (or share the same canonical path), or a client sends `UsageSummaryInput` including `"mcode"` to a Wave 1 or older server
- **THEN** distinct data directories are scanned separately using the same profile-override sanitization as the driver, identical canonical data directories are deduplicated once, and `UsageSummaryInput` encodes `"mcode"` inside its own additive `extraUsageProviders` field so Wave 1 (`localHistoryProviders: ["kimi", "zai"]`) and older servers decode the request without schema errors

### Requirement: In-App MiniMax Code Authentication and Sign-Out Controller

The `mcode` provider instance SHALL provide a `ProviderAuthController` built on `ProviderAuthFlow` supporting MiniMax China OAuth device-code sign-in, MiniMax Global OAuth device-code sign-in, MiniMax API key setup via one-shot environment injection, and sign-out via `mcode logout`, scoped to the instance's canonical data directory and profile.

#### Scenario: Device-code OAuth sign-in streams authorization URL and user code cleanly

- **WHEN** the user starts `minimax-oauth-cn` or `minimax-oauth-global` sign-in for a `mcode` instance
- **THEN** the controller spawns `mcode login --no-browser --region <cn|global>` (plus `--profile <name>` when configured) inside the instance's sanitized environment, strips ANSI control codes to extract the `https://` `Open:` URL and `Code:` user code, publishes a `deviceCode` interaction, terminates the child process on cancel or timeout, and triggers a provider snapshot refresh upon exit code 0

#### Scenario: MiniMax API key sign-in passes secrets only via one-shot environment variable

- **WHEN** the user selects `minimax-api-key` and submits a non-empty API key in the credentials interaction
- **THEN** the controller runs `mcode provider set-minimax-key --api-key-env <ENV>` (plus `--profile <name>` when configured) with the secret supplied only in that child process's environment (never in CLI arguments or diagnostic logs) and refreshes the provider snapshot on success

#### Scenario: Sign-out runs mcode logout and clears stale auth state

- **WHEN** the user invokes sign-out on a `mcode` instance
- **THEN** the controller executes `mcode logout` (plus `--profile <name>` when configured), clears cached live catalog / auth rejection state, and refreshes the provider snapshot

#### Scenario: Snapshot auth metadata accurately advertises setup and logout capabilities

- **WHEN** a `mcode` instance is enabled and installed with valid launch arguments
- **THEN** the snapshot advertises `setup.canAuthenticate: true` only when no explicit `apiKeyRegion` + `MCODE_PROVIDER_API_KEY` override is configured, sets `auth.canLogout: true` only when OAuth sign-in is active without an API key override (and explicitly `false` otherwise), and binds `credentialBinding.key` to the canonical resolved MiniMax data directory (resolving the nearest existing ancestor if the directory is not created yet) so sibling instances on the same profile coordinate without cross-profile leakage

### Requirement: Native Official MiniMax Code Session Listing and History Import

The `mcode` provider SHALL expose official MiniMax Code session listing and native history import through `ServerProvider.nativeSessions` and `ProviderInstance.acpSessionManagement`, surfaced in T3 Lab Settings alongside existing ACP session management controls.

#### Scenario: Authenticated installed mcode instance advertises nativeSessions and lists project sessions

- **WHEN** an enabled, installed, authenticated `mcode` instance handles `acpSessionManagement.listSessions({ cwd, cursor })`
- **THEN** it runs a bounded `mcode acp` `initialize` → `session/list` handshake with `{ cwd, cursor }`, validates session IDs, paths, and opaque cursors against ACP bounds, returns `canLoad` and `canResume` from negotiated capabilities, and closes the probe process cleanly via stdin EOF

#### Scenario: Importing a native mcode session replays conversation history into a T3 thread

- **WHEN** the user imports a listed `mcode` session via `AcpRegistrySessions.importSession`
- **THEN** T3 creates or repairs the deterministic T3 thread bound to `driver: "mcode"` and the native `sessionId`, replays native conversation history via `mcode acp` `session/load`, and updates the Settings (`ProviderInstanceCard` / `AcpSessionManagementSection`) row to `Imported` once the history copy completes (retaining retry when `nativeHistoryPending` is true)

#### Scenario: Unauthenticated, disabled, or invalid-config instances do not advertise nativeSessions and unsupported actions fail honestly

- **WHEN** a `mcode` instance is disabled, uninstalled, unauthenticated, or has invalid launch arguments, or when a caller invokes `deleteSession`, `listProviders`, `setProvider`, or `disableProvider`
- **THEN** the snapshot omits `nativeSessions` so background UI never spawns `mcode acp`, and unsupported session-management methods return typed `AcpRegistryOperationError` (`*_unsupported`) responses
