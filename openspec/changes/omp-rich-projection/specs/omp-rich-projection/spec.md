# omp-rich-projection Specification

## Purpose

Defines native OMP tool-to-TurnItem projections (`edit` to `file_change`, `grep`/`glob`/`find` to `file_search`, `web_search` to `web_search`, `local://PLAN.md` writes to `proposed_plan`), structured metadata preservation (`args.i`, `eval`, `wait`, `read`, `bash`, LSP `diagnostics`, `learn`), and redundant raw tool suppression for `todo`, `task`, and `ask` without modifying shared contracts or leaking OMP-specific parsing into `provider-pi`.

## ADDED Requirements

### Requirement: Native OMP edit projection to file_change

The `omp` protocol layer MUST project `edit` tool executions (including hashline/patch calls whose arguments contain `{ input }` without `args.path`) into `file_change` turn items using `details.path`, `details.diff`, and `details.perFileResults`, computing accurate `additions` and `deletions` counts.

#### Scenario: Hashline single-file edit projects to file_change with diff stats

- **WHEN** `omp` emits `tool_execution_start` and `tool_execution_end` for `edit` with `args: { input, i }` and `result.details: { path, diff, op }`
- **THEN** T3 emits a `file_change` turn item with `fileName` equal to `details.path`, `diffStr` equal to `details.diff`, and accurate non-negative `additions` and `deletions` counts

#### Scenario: Multi-file edit via perFileResults populates changes list

- **WHEN** `omp` emits `tool_execution_end` for `edit` with `result.details.perFileResults` containing multiple files
- **THEN** T3 emits a `file_change` turn item whose `fileName` is the first file path and whose `changes` array lists every edited file path with summed `additions` and `deletions`

#### Scenario: Failed edit preserves error details

- **WHEN** `omp` emits `tool_execution_end` for `edit` with `isError: true`
- **THEN** T3 emits a `failed` `file_change` turn item retaining the error message in `diffStr` without losing failure status

### Requirement: Native OMP search projection to file_search and web_search

The `omp` protocol layer MUST project `grep`, `glob`, and `find` into bounded `file_search` turn items with structured `results`, and MUST project `web_search` into bounded `web_search` turn items with structured `results` from `details.response.sources`.

#### Scenario: Grep and glob project to structured file_search items

- **WHEN** `omp` completes a `grep` call with `details.fileMatches` or a `glob` call with `details.files`
- **THEN** T3 emits a `file_search` turn item with `pattern` and bounded `results` entries (at most 200 entries) usable by `FileSearchResults`

#### Scenario: Semantic find projects hits and line ranges to file_search

- **WHEN** `omp` completes a `find` call with `args.query` and `details.hits` containing `rel` and `ranges`
- **THEN** T3 emits a `file_search` turn item with `pattern` set from `args.query` and `results` carrying positive `line` numbers and bounded `preview` snippets

#### Scenario: Web search projects response sources to web_search

- **WHEN** `omp` completes a `web_search` call with `args.query` and `details.response.sources`
- **THEN** T3 emits a `web_search` turn item with `patterns: [query]` and bounded `results` entries containing `title`, non-empty `url`, and truncated `snippet` (at most 400 characters)

### Requirement: Native OMP local plan document projection to proposed_plan

When `omp` successfully completes a `write` or `edit` targeting `local://PLAN.md` (or `local://*_PLAN.md` / `local://*-plan.md`) with non-empty markdown content, the `omp` protocol layer MUST emit a `proposed_plan` artifact and turn item reusing the turn's `planId` on subsequent updates while keeping `showInteractionModeToggle: false`.

#### Scenario: Writing local://PLAN.md emits a proposed_plan card

- **WHEN** `omp` completes a non-error `write` with `args.path === "local://PLAN.md"` and non-empty `args.content`
- **THEN** T3 emits `plan.updated` (`kind: "proposed_plan"`) and `turn_item.updated` (`type: "proposed_plan"`) with the bounded markdown content, and `OmpProviderCapabilities` keeps `showInteractionModeToggle: false`

#### Scenario: Updating local://PLAN.md in the same turn reuses planId

- **WHEN** `omp` writes `local://PLAN.md` twice within the same turn
- **THEN** both `proposed_plan` emissions share the same `planId` rather than creating duplicate plan cards

### Requirement: Redundant orchestration shell tool suppression with fail-open error preservation

The `omp` protocol layer MUST suppress redundant raw `dynamic_tool` emissions for `todo`/`todo_write`, `task`, and `ask` only when they succeed and have a corresponding structured projection (`todo_list`, `subagent`, or resolved `user_input_request`), and MUST NEVER suppress failed calls or `todo(op: "view")`.

#### Scenario: Successful todo mutation emits only todo_list without duplicate dynamic_tool

- **WHEN** `omp` runs `todo` with `op: "init"` and valid `details.phases` without error
- **THEN** T3 emits `t3.todo_list_update` and suppresses the redundant raw `dynamic_tool` item for that `toolCallId`

#### Scenario: Failed todo, task, or ask call remains visible as a failed tool item

- **WHEN** `omp` emits `tool_execution_end` with `isError: true` for `todo`, `task`, or `ask`
- **THEN** T3 emits the failed tool item so the failure is never hidden from the user

### Requirement: Structured metadata and intent preservation for OMP tools

The `omp` protocol layer MUST preserve human-readable `args.i` intent in projected tool titles and carry bounded structured metadata for `read` (`isDirectory`, `finalUrl`, `contentType`, `totalLines`), `eval` (`language`, `title`, `cells`, `isError`), `wait` (`jobs`, `waited`, `interrupted`), `bash` (`async`, `exitCode`, intent title without breaking streaming updates), `learn`/`manage_skill`, and post-write LSP `diagnostics`.

#### Scenario: Intent and structured metadata survive projection within size budgets

- **WHEN** `omp` runs `bash` with `args.i` and `async: true`, `eval` with `details.cells`, `wait` with `details.jobs`, `read` with `details.isDirectory` or `details.finalUrl`, or `write` with non-empty `details.diagnostics.messages`
- **THEN** T3 preserves the concise intent title and bounded structured metadata while keeping all outputs within the 64 KB structured tool output limit and keeping `bash` live output streaming intact

### Requirement: Dialect-agnostic PiAdapterV2 projection hooks

`packages/provider-pi/src/server/adapter.ts` MUST handle `t3.tool_item_projection` and `t3.proposed_plan_update` generically without embedding any `omp`-specific tool names or payload parsing, and MUST enforce monotonic terminal guards for ended `toolCallId`s.

#### Scenario: Generic projection frames emit standard V2 events and reject stale updates

- **WHEN** a dialect emits `t3.tool_item_projection` (`phase: "end"`) followed by a late `t3.tool_item_projection` (`phase: "update"`) for the same `toolCallId`
- **THEN** `PiAdapterV2` emits the terminal turn item and ignores the late update without regressing status back to `running`
