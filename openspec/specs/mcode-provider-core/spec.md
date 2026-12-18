# mcode-provider-core Specification

## Purpose

Defines the core provider contract for native MiniMax Code (`mcode`) instances in T3 Lab (Extend), covering profile and PTC instance configuration, passive health probing and on-demand/live model catalog discovery, process-scoped permission and plan alignment, native mid-turn steering over MiniMax Code ACP extensions, questionnaire elicitation consolidation, cache-inclusive per-turn token usage accounting, and multi-surface registration.

## Requirements

### Requirement: First-Class MiniMax Code Instance Configuration and Profile Isolation

A `mcode` provider instance SHALL register under driver kind `"mcode"` with display name `"MiniMax Code"` and default `enabled: false` (opt-in), SHALL support optional first-class settings for `binaryPath`, `profile`, `ptcMode`, and `launchArgs`, SHALL resolve the executable via explicit `binaryPath`, then `PATH`, then the Unix shim `~/.minimax-code/bin/mcode` without guessing versioned release paths, and SHALL validate `profile` names and flag conflicts before spawning `mcode`.

#### Scenario: Named profile isolates MiniMax Code data directory and ACP launch arguments

- **WHEN** a `mcode` instance is configured with `profile: "work"` and `ptcMode: "disabled"`
- **THEN** path resolution maps the instance data directory to `~/.minimax-work` and ACP session launches invoke `mcode acp --profile work --no-ptc`

#### Scenario: Default or unset profile resolves to the default MiniMax data directory

- **WHEN** a `mcode` instance leaves `profile` empty or sets `profile: "default"` and leaves `ptcMode` empty
- **THEN** path resolution maps the instance data directory to `~/.minimax` and ACP session launches invoke `mcode acp` without extra `--profile` or `--ptc` / `--no-ptc` flags

#### Scenario: Invalid profile name or conflicting manual launch argument fails fast

- **WHEN** a `mcode` instance configures `profile: "../escape"` (or a Windows reserved device name) or passes `--profile`, `--ptc`, or `--no-ptc` in `launchArgs` while the corresponding first-class setting is active
- **THEN** launch validation fails with an actionable error before spawning `mcode`

#### Scenario: Minimal or legacy persisted Mcode settings decode cleanly

- **WHEN** persisted settings omit optional fields (`profile`, `ptcMode`, `launchArgs`, `customModels`)
- **THEN** schema decoding succeeds with safe empty defaults and `enabled: false` when unspecified

### Requirement: Passive Health Checks, On-Demand Catalog Discovery, and Live Session Updates

Background health checks for `mcode` SHALL remain strictly passive without starting an ACP session (`session/new`), loading plugins, or spawning MCP servers; explicit model refresh SHALL discover the full authenticated catalog via an isolated ACP session that closes cleanly; and live sessions SHALL publish discovered models, per-model options, slash commands, and skills into the instance snapshot while preserving previously discovered models across transient warning or error probes.

#### Scenario: Passive status probe verifies CLI version, configured providers, and credential presence without opening a session

- **WHEN** T3 runs a background status probe for an enabled `mcode` instance
- **THEN** the driver runs only passive checks (`mcode --version`, `mcode provider list --json`, and symlink-following credential presence checks without reading secret contents), never invokes `session/new`, and reports `installed`, `version`, passive `auth` status, and any passively discovered custom provider models alongside the `"default"` sentinel

#### Scenario: Explicit model refresh populates managed and custom models with source grouping and options

- **WHEN** a user triggers `refreshModels` on an enabled, authenticated `mcode` instance
- **THEN** the driver runs an isolated `mcode acp` `initialize` → `session/new` (`mcpServers: []`) → `session/close` handshake, extracts each model's `providerName` as `subProvider`, `contextLimit`, `contextWindowOptions`, and `thinking.effortOptions` (preserving `"default"` when offered), updates the instance snapshot, and terminates the probe process cleanly via stdin EOF

#### Scenario: Live session configuration updates enrich the provider snapshot

- **WHEN** an active `mcode` thread receives `session/new`, `config_option_update`, or `available_commands_update` notifications
- **THEN** the instance snapshot updates its advertised models, `thinkingEffort` / `contextWindow` option descriptors, slash commands (including `/compact`), and skills without discarding previously discovered models when a subsequent passive probe reports a warning or error

### Requirement: Process-Scoped Permission Alignment, Plan Mode, and Honest Capabilities

The `mcode` provider SHALL align T3 thread runtime modes with `mcode`'s process-scoped `permissionMode` config option without mutating global `~/.minimax` permission files, SHALL support native `Default` and `Plan` modes with Markdown plan card updates, SHALL inject T3 MCP servers over HTTP, and SHALL honestly disable capabilities that `mcode acp` does not support (`supportsRollback: false`, `audio: false`, `supportsTextGeneration: false`, manual-only updates).

#### Scenario: Thread runtime modes map to process-scoped MiniMax Code permission modes

- **WHEN** a `mcode` thread runs under `approval-required`, `auto-accept-edits`, or `full-access`
- **THEN** session configuration sets `permissionMode` to `"default"`, `"auto"`, or `"bypassPermissions"` respectively, affecting only that ACP child process and never persisting changes to `~/.minimax/permission.json`

#### Scenario: Plan mode renders proposed plans and handles deferred transitions

- **WHEN** a user toggles Plan mode on a `mcode` thread and the agent emits `plan_update` (`type: "markdown"`) or `plan_removed`
- **THEN** T3 applies `session/set_mode` (`"plan"` / `"default"`), tolerates deferred `_meta["minimax-code/transition"] === "next_prompt"` responses, and projects Markdown plans into T3 proposed-plan artifacts

#### Scenario: Unsupported capabilities degrade honestly without runtime errors

- **WHEN** a thread checks rollback, audio input, text generation, or self-update capabilities for a `mcode` instance
- **THEN** conversation rollback is declared unsupported so checkpoints use portable history handoff, audio attachments are not sent as native audio blocks, text generation is disabled, and maintenance reports manual-only with `mcode update`

### Requirement: Native Mid-Turn Steering via MiniMax Code ACP Extensions

The `mcode` provider SHALL opt into MiniMax Code's ACP extension protocol during `initialize` (`_meta["minimax-code/extensions"]: { version: 1, notifications: true }`) and SHALL deliver mid-turn user steering through `mcode/session/steer` when supported by the server.

#### Scenario: Mid-turn user message steers active prompt via native extension RPC

- **WHEN** the user sends a steering message while a `mcode` prompt turn is actively running and `initialize` advertised `mcode/session/steer`
- **THEN** the adapter invokes `mcode/session/steer` with `{ sessionId, text, clientRequestId }` instead of cancelling and restarting the turn

#### Scenario: Steering during turn settlement degrades without dropping input

- **WHEN** `mcode/session/steer` fails because the active turn is already stopping or settling (`prompt-turn-stopping` / `prompt-turn-settling`)
- **THEN** the adapter surfaces the steer failure cleanly so orchestration does not silently lose the user's message or wedge the session

### Requirement: Questionnaire Elicitation Consolidation and Permission Fallback

The `mcode` provider SHALL present MiniMax Code questionnaires as native T3 user-input questions both when delivered via ACP `elicitation/create` form requests and when delivered via legacy `session/request_permission` (`kind: "other"`) fallback requests.

#### Scenario: Elicitation form consolidates single-select choice and __other companion field

- **WHEN** `mcode acp` sends an `elicitation/create` form whose properties pair `<stepId>` (`type: "string"`, `oneOf`) with `<stepId>__other` (`type: "string"`, title ending with `— Other`)
- **THEN** T3 renders one question per `<stepId>` with custom free-text support, writes selected option IDs back under `<stepId>`, and writes custom text back under `<stepId>__other`

#### Scenario: Multi-select or non-matching elicitation forms fall back safely

- **WHEN** `mcode acp` sends an `elicitation/create` form containing multi-select (`type: "array"`) or unrecognised fields
- **THEN** the `mcode` extractor returns `undefined` so T3's standard ACP elicitation parser handles the form without hiding fields

#### Scenario: Permission-based questionnaire fallback does not misclassify tool approvals

- **WHEN** `mcode acp` sends `session/request_permission` with `toolCall.kind === "other"` and `questionnaire:` option ID prefixes
- **THEN** the adapter routes it as a user-input question and maps the chosen option back to the exact `optionId`, while ordinary tool permission requests continue through standard approval handling

### Requirement: Accurate Per-Turn Token Usage, Context HUD, and Failure Classification

The `mcode` provider SHALL accurately map `mcode acp` per-turn `PromptResponse.usage` and streamed `usage_update` notifications into T3's `TurnTokenUsage` and context-window HUD, and SHALL classify MiniMax Code authentication and quota/rate-limit errors accurately.

#### Scenario: Cache-exclusive input tokens are normalized to T3's cache-inclusive TurnTokenUsage contract

- **WHEN** `mcode acp` completes a prompt with `usage: { inputTokens: 21470, outputTokens: 17, cachedReadTokens: 3072, cachedWriteTokens: 500, totalTokens: 25059 }` and `_meta["minimax-code/turn"].usageIncomplete === false`
- **THEN** T3 records `TurnTokenUsage` with `inputTokens: 25042`, `outputTokens: 17`, `cachedInputTokens: 3072`, `cacheCreationTokens: 500`, and `usageStatus: "complete"`

#### Scenario: Incomplete turn usage is marked partial rather than complete

- **WHEN** `PromptResponse._meta["minimax-code/turn"].usageIncomplete` is `true`
- **THEN** T3 records `TurnTokenUsage` with `usageStatus: "partial"` so downstream telemetry does not treat partial counts as complete

#### Scenario: Authentication and quota errors map to actionable failure classes

- **WHEN** `mcode acp` fails a request with `-32000 Authentication required` or a rate-limit / usage-limit / credits-exhausted error
- **THEN** `-32000` is recognized as sign-in required and quota/rate-limit errors are classified as `usage_limit`

### Requirement: Multi-Surface Brand Registration, Localization, and User Documentation

MiniMax Code (`mcode`) SHALL be registered consistently across Web, Desktop, Mobile, Mobile-Nitro, and Server with a browser/RN-safe client definition, synced provider icons, localized Web settings labels across all supported locales, and user documentation in `docs/user/providers-mcode.md`.

#### Scenario: Provider renders consistently across Settings, Model Picker, Sidebar, and Mobile chips

- **WHEN** a user opens Settings → Providers, the Chat Model Picker, the Sidebar, or Mobile composer chips with `mcode` enabled
- **THEN** `MiniMax Code` renders with its dedicated brand icon, localized field labels and descriptions (`vp run i18n:check` passes), and model rows grouped cleanly by `subProvider`
