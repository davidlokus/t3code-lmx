# omp-timeline-ui-craft Specification

## Purpose

Elevate the Web timeline visual hierarchy, readability, and OMP-native tool craft across TODO snapshots, reasoning traces, proposed plans, subagent cards/inspectors, and OMP structured tool payloads (`skill://`, `https://`, `args.i`, `eval`, `wait`, `lsp_diagnostics`, `ask`), while strictly obeying T3 Code's semantic design tokens, React Compiler rules, accessibility, and 10-locale Web i18n.

## ADDED Requirements

### Requirement: Structured TODO Timeline Card and Inspector

The Web timeline SHALL render `todo_list` items using structured semantic checklist cards rather than raw monospace `<pre>` text.

#### Scenario: Latest TODO snapshot expands inline with progress bar

- **WHEN** a thread timeline contains one or more `todo_list` entries
- **THEN** the latest `todo_list` entry MUST render as an inline `TodoTimelineCard` expanded by default, showing a completion counter (`done/total`), a 2px progress bar, and semantic status icons for completed, running, and pending steps
- **AND** earlier historical `todo_list` snapshots in the same timeline MUST default to a collapsed compact summary bar that expands on user interaction

#### Scenario: Phase prefixes render as grouped eyebrows

- **WHEN** `todo_list` steps contain structured phase prefixes such as `[Phase 1] ...` or `Phase 1: ...`
- **THEN** consecutive steps sharing a phase MUST display a single restrained phase eyebrow above their steps without duplicating the prefix in each step label

#### Scenario: V2ItemInspector never renders raw preformatted TODO text

- **WHEN** `V2ItemInspector` renders an item with `type === "todo_list"`
- **THEN** it MUST render the structured `TodoStepList` component instead of `<StructuredValue>` / `<pre>`

### Requirement: Reasoning Visual Stratification and Headline Extraction

The Web timeline SHALL visually differentiate reasoning traces from both standard tool rows and final assistant prose.

#### Scenario: Collapsed reasoning extracts bold OMP headline

- **WHEN** a collapsed reasoning entry starts with a bold Markdown headline such as `**Checking GitHub URL**`
- **THEN** the collapsed row MUST render a muted `Thought` or `Thinking` micro-pill alongside the extracted headline
- **AND** when no leading headline is present, it MUST fall back cleanly to the existing compact Markdown preview

#### Scenario: Expanded reasoning uses a restrained neutral left rail

- **WHEN** a reasoning trace is expanded in `ReasoningTraceContent` or `V2ItemInspector`
- **THEN** it MUST render inside a muted container with a neutral left border (`border-l-2 border-border/70`) and secondary muted prose scale so it remains visually distinct from assistant responses

### Requirement: Proposed Plan Blueprint Header and Outline

`ProposedPlanCard` SHALL display structured plan metadata, status, optional linked TODO progress, and a collapsible outline for long plans without regressing existing plan actions or ThreadFind integration.

#### Scenario: Plan status and section stats render in the header

- **WHEN** `ProposedPlanTimelineRow` renders a `ProposedPlanCard`
- **THEN** it MUST pass the plan's `status` (`draft`, `active`, `completed`, or `superseded`) and display a corresponding semantic `Badge`
- **AND** the card header MUST display derived section and item counts, plus a linked TODO progress chip when an active `todo_list` exists on the thread

#### Scenario: Long multi-section plans offer a collapsible Table of Contents

- **WHEN** a proposed plan contains 3 or more H2/H3 Markdown headings
- **THEN** the card MUST offer a collapsible outline toggle listing those sections
- **AND** selecting an outline entry on a collapsed plan MUST expand the plan body while preserving ThreadFind attributes (`data-thread-find-text`, `data-thread-find-fold`)

### Requirement: Subagent Bordered Card, Role Pill, and Usage Metrics

Subagent timeline entries, subagent group headers, and `NativeSubagentInspectorPane` SHALL surface structured role/model badges and already-collected `OrchestrationV2Subagent.usage` metrics.

#### Scenario: Subagent timeline card splits role and displays usage telemetry

- **WHEN** a subagent renders in `SubagentTimelineLink` with a role-prefixed title and non-empty `usage` (`toolUses`, `totalTokens`, `costUsd`, or `contextTokens`/`contextWindow`)
- **THEN** the card MUST render inside a subtle bordered surface separating the title, optional role pill, and model pill
- **AND** it MUST render a compact tabular usage metrics strip, highlighting context utilization at warning (`>= 75%`) and destructive (`>= 90%`) thresholds without dividing by zero when `contextWindow` is 0 or absent

#### Scenario: Subagent group header and inspector pane display usage metrics

- **WHEN** multiple subagents are grouped in `V2SubagentGroup` or a native subagent is opened in `NativeSubagentInspectorPane`
- **THEN** `V2SubagentGroup` MUST show aggregated usage metrics across its members when present
- **AND** `NativeSubagentInspectorPane` MUST display a structured usage metrics strip in its header area when `agent.usage` contains metrics

### Requirement: OMP Native Tool Presentation Craft

The Web timeline and item inspector SHALL provide specialized, privacy-safe presentations for OMP tool patterns and structured payloads.

#### Scenario: Consecutive skill:// reads cluster into interactive pills

- **WHEN** 2 or more consecutive non-failed visible work entries in a group are OMP `skill://` reads
- **THEN** the timeline MUST cluster them into a compact `OmpSkillClusterRow` with `BookOpenIcon`, a count summary, and clickable skill name pills that toggle inline inspection of the selected skill entry
- **AND** failed skill reads MUST remain individually visible and never be hidden inside a collapsed cluster

#### Scenario: Web-fetch https:// reads render clickable safe links

- **WHEN** a read work entry targets an `http://` or `https://` URI verified by `resolveExternalWebLinkHref`
- **THEN** the row MUST render a clickable link using the app's `useOpenLink` / `resolveLinkTarget` behavior without toggling the row or requesting external third-party favicons

#### Scenario: Intent-first labels preserve raw command inspection

- **WHEN** a tool call provides a non-empty intent (`args.i` or `eval` `args.title`)
- **THEN** the collapsed work row MUST display the concise intent as its primary label while keeping the raw shell command or structured arguments visible in the expanded inspector

#### Scenario: Eval, wait, lsp_diagnostics, and ask render structured views

- **WHEN** `V2ItemInspector` inspects an `eval` dynamic tool or `structuredContent.ompEval` payload
- **THEN** it MUST render a Notebook Cell card with language pill, syntax-highlighted code (with safe fallback), and separated output/images
- **WHEN** `V2ItemInspector` inspects a `wait` dynamic tool or `structuredContent.ompWait` payload
- **THEN** it MUST render per-job semantic status chips with tabular durations and interrupted/error indicators
- **WHEN** `V2ItemInspector` inspects an `lsp_diagnostics` tool or `structuredContent.ompDiagnostics` payload
- **THEN** it MUST render a structured diagnostics card with server badge and severity-styled lines, and the collapsed row MUST show a compact diagnostics count pill
- **WHEN** an answered `user_input_request` (`ask`) entry expands
- **THEN** it MUST render a structured `QuestionAnswerCard` distinguishing prompts, selected answers, and attachments

#### Scenario: Command exit code, slow tool duration, and refined system dividers

- **WHEN** a `command_execution` item has a non-zero `exitCode`
- **THEN** the work row trailing area MUST render an `exit N` semantic error `Badge`
- **WHEN** a settled tool item has `startedAt` and `completedAt` spanning at least 5,000 ms
- **THEN** the work row trailing area MUST render a quiet tabular duration pill
- **WHEN** a `ContextCompactionTimelineRow` renders with `before > after > 0` token counts
- **THEN** it MUST display inside a refined subtle pill with the percentage reduction delta
- **AND** `ModelSwitchRow` MUST include a crisp switch icon in `TimelineSystemDivider`

### Requirement: Design Token, Lint, and 10-Locale Web i18n Compliance

All new UI code SHALL strictly comply with T3 Code's frontend rules and Web localization.

#### Scenario: Semantic tokens and 10-locale Web translations pass automated gates

- **WHEN** all changes in `apps/web` are validated
- **THEN** they MUST use only semantic CSS tokens and existing UI primitive variants (zero raw Tailwind palette classes, zero `SparklesIcon`, zero manual `useMemo`/`useCallback`, zero native `title=` attributes, zero continuously repainting animations)
- **AND** every new user-facing string MUST be translated across all 10 non-English locales in `apps/web/src/i18n/translations/*.json` so `vp run i18n:check`, `vp run lint`, `vp run knip:check`, and `vp run check:changed` pass with 0 errors
