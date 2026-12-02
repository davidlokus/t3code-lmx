# Fork Chat Model Picker Specification

## Purpose

Defines T3 Lab (Extend)'s Fork-owned navigation invariants for the shared Agent + model picker used by the chat composer and settings callers: source-aware browsing of large multi-source catalogs, explicit search scope, provider-agnostic model identity, and strict separation between browsing and selecting an exact instance + model slug.

## ADDED Requirements

### Requirement: Source classification matches Settings semantics

The picker MUST classify each model of a browsed Agent instance with the same rule Settings uses: a `default` or `auto` alias first, then a non-empty trimmed `subProvider`, then the first non-empty slug prefix before `/`, then a custom or other fallback. Source keys MUST compare case-insensitively.

#### Scenario: Missing subProvider falls back to the slug prefix

- **WHEN** an instance reports `devin/claude-sonnet-5` with no `subProvider` and `devin/deepseek-v4-pro` with `subProvider` `devin`
- **THEN** both models belong to the same `devin` source

#### Scenario: Blank subProvider is ignored

- **WHEN** a model reports `subProvider` as whitespace and slug `magpie/region-east/model-a`
- **THEN** the model belongs to the `magpie` source, using only the first path segment

#### Scenario: Aliases and unprefixed models use non-provider kinds

- **WHEN** a catalog contains `default`, a user-added model `my-model`, and a built-in model `plain` with no prefix and no `subProvider`
- **THEN** they classify as the default, custom, and other kinds respectively, and none counts as a provider source

### Requirement: Grouped navigation only for real multi-source catalogs

The picker MUST show source groups for a browsed Agent instance only when the instance reports explicit sub-provider metadata or when its eligible models span two or more provider-kind sources. Alias, custom, and other models MUST NOT make a single-source Agent look multi-provider.

#### Scenario: Large catalog without sub-provider metadata

- **WHEN** an instance with no `subProviders` metadata reports 500 or more models spread over several slug prefixes
- **THEN** the picker shows one collapsible group per provider source without requiring `subProviders`

#### Scenario: One provider source plus aliases and custom models

- **WHEN** an instance reports `default`, two custom models, and models from a single `anthropic` source
- **THEN** the picker shows the simple flat list with no group headers and no source filter control

### Requirement: Explicit sub-provider metadata is preserved

When an instance reports `subProviders`, the picker MUST keep their reported order and MUST show a sub-provider with an `unavailableReason` as a disabled group that states the reason, even with zero models. The absence of metadata MUST NOT be treated as proof that a source is available or unavailable.

#### Scenario: Signed-out backend stays visible

- **WHEN** an instance reports `subProviders` with one backend carrying `unavailableReason` and no models from that backend
- **THEN** the picker lists that backend as a disabled group showing the reason, and choosing it cannot expand or select anything

#### Scenario: Inferred sources carry no status claim

- **WHEN** a source is inferred only from slug prefixes
- **THEN** the picker shows no available or unavailable status badge for that source

### Requirement: Grouped layout and initial expansion

In the grouped view, alias, custom, and other models MUST be listed above the groups without a header, and each group MUST hold all eligible models of its source, favorites first, with legacy models inside the group. Only groups that contain a currently selected model of the browsed instance MUST start expanded.

#### Scenario: Current model's source opens

- **WHEN** the selected model is `devin/claude-sonnet-5` and the picker opens on that OMP instance
- **THEN** the `devin` group is expanded with that instance's `devin` favorites first, every other source group is collapsed, and `default` is listed above the groups

#### Scenario: Browsing an instance without a selected model

- **WHEN** the user browses a multi-source instance that holds no selected model
- **THEN** all its source groups start collapsed and its alias, custom, and other models are listed above them

#### Scenario: Favorites stay one step away

- **WHEN** the user has favorites in collapsed groups of a large instance
- **THEN** the Favorites tab in the Agent rail still lists them together, as it did before

### Requirement: Source filter counts equal its logical results

The source filter MUST be searchable and count logical model rows, including favorites, legacy, disabled-reason rows, and retained unavailable selections. Selecting a source MUST expose every counted row without show-more. Hidden, instance-invisible, and lock-incompatible rows MUST be excluded. Group headers MUST NOT count as models, and counted disabled rows MUST remain non-selectable.

#### Scenario: Counts agree with the filtered results

- **WHEN** the user opens the source filter for an instance whose `devin` source has 58 eligible models, two of them legacy, and then chooses `devin`
- **THEN** the filter showed `devin` with 58, the filtered result holds exactly those 58 models of that instance, and both legacy models can be reached and selected without a show-more toggle

#### Scenario: Typing narrows the source list

- **WHEN** the user opens the source filter and types `mag`
- **THEN** only sources whose label contains `mag` remain, together with their counts

#### Scenario: No chip wall or extra column

- **WHEN** an instance reports dozens of sources
- **THEN** the picker keeps its existing columns, shows one source control, and lists sources only inside the source filter

### Requirement: A removed source filter is not revived

When a catalog refresh removes the source used as the filter, the picker MUST fall back to all sources and MUST NOT narrow to that source again during the same open picker unless the user chooses it again. The fallback MUST NOT change the selected model or its options.

#### Scenario: Source removed and re-added

- **WHEN** the `magpie` filter is active, a refresh removes every `magpie` model, and a later refresh reports `magpie` again
- **THEN** after the first refresh all sources are shown, after the second refresh all sources are still shown with no active source filter, and no model or option change is committed

### Requirement: Readable browsing identity

While an Agent instance or Favorites is browsed, the picker MUST show the browsed target's readable name next to the Agent navigation rail. Instances of the same Agent MUST remain distinguishable by name and instance badge.

#### Scenario: Two OMP instances

- **WHEN** two OMP instances named `omp` and `OMP work` are configured and the user browses `OMP work`
- **THEN** the picker names `OMP work` as the browsed target and the rail marks that instance with its badge

### Requirement: Explicit search scope

Typing a query MUST keep the Agent navigation rail visible and MUST search only the browsed Agent instance by default. The picker MUST show the active scope and offer an explicit All Agents scope. In Favorites, the query MUST default to All Agents with an explicit Favorites-only scope.

#### Scenario: Default search stays in the browsed Agent

- **WHEN** the user browses the Claude instance and types `GPT-5.4`, which only a Codex instance reports
- **THEN** no Codex model is listed, the rail stays visible, and the scope control shows the Claude instance as the active scope

#### Scenario: Switching to All Agents

- **WHEN** the user then chooses the All Agents scope
- **THEN** matching models of every eligible Agent are listed and the rail still marks Claude as the browsed instance

#### Scenario: Searching from Favorites

- **WHEN** the picker shows Favorites and the user types a query
- **THEN** the scope control shows All Agents as active, and choosing Favorites-only limits results to favorites

#### Scenario: Matching fields

- **WHEN** the query matches only a model's full slug, its source label, or its instance display name
- **THEN** the model is listed within the active scope

### Requirement: Global scope carries no source filter

Source filters MUST belong to the browsed instance. Switching to the All Agents scope MUST clear the active source filter, and while All Agents or Favorites is active the picker MUST NOT show a source control, source chip, or source count. All Agents MUST last only while the query is non-empty, and a source can only be chosen in the browsed instance's scope.

#### Scenario: Source filter, then All Agents, then back

- **WHEN** the `devin` filter is active on an OMP instance with a query, the user switches to All Agents, and then switches back to the OMP instance scope
- **THEN** All Agents results are not limited to `devin` and show no source control, and back in the OMP scope the query is kept with no source filter active

#### Scenario: Choosing a source requires the instance scope

- **WHEN** the All Agents scope is active and the user either switches back to the browsed instance's scope or clears the query
- **THEN** no source control was offered while All Agents was active, and afterwards the browsed instance's default scope applies and the source control is offered again with all sources selected

#### Scenario: Favorites never offers a source control

- **WHEN** the Favorites tab is browsed, with or without a query, in either the Favorites-only or the All Agents scope
- **THEN** no source control, source chip, or source count is shown

### Requirement: Search keeps the existing relevance ranking

Searched results MUST keep the existing model search ranking, including its favorite boost and favorite tie-break, in every scope. The picker MUST NOT add a second ordering that places favorites above more relevant matches.

#### Scenario: Exact match beats a weak favorite

- **WHEN** the query exactly matches the name of a non-favorite model and only loosely matches a favorite
- **THEN** the non-favorite exact match is listed before the favorite

### Requirement: Filtered results never hide behind collapsed groups

A non-empty query or an active source filter MUST list its matches, including legacy models, as a flat list without group headers or a show-more step. Search and filtering MUST NOT change the grouped view's expansion state, so clearing them restores the expansion the user had before.

#### Scenario: Match inside a collapsed group

- **WHEN** the `magpie` group is collapsed and the user types the name of a model that only `magpie` reports
- **THEN** that model is listed directly without expanding any group

#### Scenario: Clearing restores the prior expansion

- **WHEN** the user had expanded `cursor`, collapsed `devin`, typed a query, and then cleared it
- **THEN** `cursor` is expanded and `devin` is collapsed again

### Requirement: Agent change resets view-only filters

Changing the browsed Agent through the rail or the previous/next provider shortcut MUST keep the current query, clear the source filter, reset the search scope to the new target's default, and keep each instance's group expansion. Closing the picker MUST reset all view state.

#### Scenario: Query survives an Agent change

- **WHEN** the user has typed `sonnet` with the `devin` source filter on an OMP instance and then selects the Pi instance in the rail
- **THEN** the query `sonnet` is kept, Pi results are searched, and no source filter is active

### Requirement: Empty results offer an explicit wider scope

When the browsed scope yields no models for a query, the picker MUST offer an explicit action that widens the scope: clearing the source filter when one is active, otherwise searching all Agents. Widening MUST only happen through that action or the scope control.

#### Scenario: No match in the browsed Agent

- **WHEN** a query matches nothing in the browsed instance and no source filter is active
- **THEN** the empty state offers an action to search all Agents, and choosing it lists matches from every eligible Agent

#### Scenario: No match inside the source filter

- **WHEN** a query matches nothing inside the active source filter
- **THEN** the empty state offers an action to clear the source filter

### Requirement: Ambiguous rows show their full identity

For every Agent, when two or more rows in the current view's candidate set share a display name but differ in instance or slug, each such row MUST show its full slug as visible row text, plus its instance name when the rows span instances. OMP rows MUST keep showing their full route. This text MUST be readable by pointer, keyboard, touch, and assistive technology, not only on hover.

#### Scenario: Same name within one Pi source

- **WHEN** a Pi instance reports synthetic models `magpie/region-a/model-x` and `magpie/region-b/model-x`, both named `Model X` with `subProvider` `magpie`, on a 360 px wide viewport
- **THEN** both rows show their complete slug without truncation, and choosing the second commits the Pi instance with `magpie/region-b/model-x`

#### Scenario: Same name within one OpenCode source

- **WHEN** an OpenCode instance reports synthetic models `openrouter/anthropic/claude-x` and `openrouter/anthropic/claude-x-beta`, both named `Claude X` with `subProvider` `OpenRouter`
- **THEN** both rows show their complete slug, and Enter on the highlighted second row commits that exact slug

#### Scenario: Same name across instances in All Agents

- **WHEN** the All Agents scope lists `devin/claude-fable-5` from both the `omp` and the `OMP work` instances
- **THEN** each row shows its instance name with the slug, and choosing one commits that instance

#### Scenario: Unique names stay compact

- **WHEN** a non-OMP row's display name is unique in the current view's candidate set
- **THEN** the row keeps its single-line layout with the inline source label

### Requirement: Selection commits the exact instance and model slug

Every model selection path, including pointer, Enter, jump shortcuts, favorites, and additive multi-model selection, MUST commit the row's original instance identifier and complete model slug. The picker MUST NOT merge models by display name or shorten the slug used for routing.

#### Scenario: Same name across sources and instances

- **WHEN** `anthropic/claude-fable-5` and `cursor/claude-fable-5` on one OMP instance and `devin/claude-fable-5` on a second OMP instance share the name `Claude Fable 5`
- **THEN** all three are separate rows, and choosing the second OMP instance's row commits that instance with `devin/claude-fable-5`

#### Scenario: Nested gateway route stays readable

- **WHEN** an OMP model's slug is `magpie/region-east/subscription-routing/shared-model-revision-a` on a 360 px wide viewport
- **THEN** the full slug is readable without truncation in its row and the same slug is committed when it is chosen

### Requirement: Browsing does not change the selection

Changing the browsed Agent, the search scope, the source filter, group expansion, or the query MUST NOT change the selected model or its reasoning settings. A catalog refresh or filter that hides or removes the selected model MUST NOT replace the selection.

#### Scenario: Browsing another Agent

- **WHEN** a Codex model is selected and the user browses OMP, expands a group, filters by source, switches scope, and types a query
- **THEN** no model change is committed and the parameter column still shows the Codex model's options

#### Scenario: Refresh removes the selected model

- **WHEN** a refreshed catalog no longer reports the selected model
- **THEN** the picker keeps the selection and still shows it through the existing unavailable-model handling

### Requirement: Parameter column names the selected model

When the picker docks a parameter column, the column MUST identify the currently selected model with its instance icon and name, expose the full instance and slug identity to assistive technology, and keep using that model's supported options. It MUST NOT reflect the browsed or highlighted candidate.

#### Scenario: Deliberate selection updates the column

- **WHEN** the user browses OMP while a Codex model is selected and then chooses an OMP model
- **THEN** the column header switches from the Codex model to the chosen OMP model, and the column shows only that model's supported options

### Requirement: Existing picker restrictions still apply

Locked-provider and continuation-group restrictions, disabled reasons, provider setup prompts, unavailable-current-model rows, hidden-model preferences, favorites, sorting, and additive multi-model selection MUST apply in grouped, filtered, and searched views and in every scope. The legacy show-more toggle MUST remain in unfiltered flat browsing.

#### Scenario: Locked thread searches all Agents

- **WHEN** a thread is locked to Claude and the user searches with the All Agents scope
- **THEN** models of other Agents are not listed and locked rail entries stay disabled with their reason

#### Scenario: Disabled rows inside a group

- **WHEN** a source contains two catalog-visible model rows, one with a disabled reason, and the source group is expanded or that source is filtered
- **THEN** its source count is two, both model rows remain visible, and the disabled row shows its reason, cannot be selected by pointer or Enter, and receives no jump shortcut

#### Scenario: Legacy toggle in a single-source list

- **WHEN** a single-source instance with legacy models is browsed without a query
- **THEN** its legacy models stay behind the existing show-more toggle

### Requirement: One projection drives the list

Grouping, the source filter, and the search scope MUST transform the single item projection that the list rendering, keyboard navigation, jump shortcuts, empty states, and selection consume. Group headers MUST be navigable items that toggle expansion and never select a model.

#### Scenario: Keyboard walks headers and models

- **WHEN** the user presses the arrow keys through a grouped list and presses Enter on a group header and then on a model
- **THEN** Enter on the header toggles that group, Enter on the model selects it, and jump shortcut labels number only the visible selectable models in display order

### Requirement: Large catalogs stay bounded and probe-free

The model list MUST remain virtualized, so a large result keeps a bounded number of mounted rows while its logical result stays complete. Navigation MUST NOT add network or CLI probes, polling, or global scans per keystroke or per view change beyond the existing catalog refresh when the picker opens.

#### Scenario: Bounded mounted rows with a complete result

- **WHEN** a browsed instance has a 600-model source and the user filters to that source
- **THEN** the mounted model rows stay far below 600 while the last model of the result can still be reached and selected

### Requirement: Overlay, focus, and input behavior is preserved

The source filter MUST open inside the existing picker surface without a second nested popover. Popup size, focus return, touch keyboard behavior, composition input, and theme tokens MUST be preserved for the new controls.

#### Scenario: Composition input in the source filter

- **WHEN** the user types in the source filter with an input method and presses Enter or Escape while composing
- **THEN** no source is chosen and the source filter stays open

#### Scenario: Leaving the source filter

- **WHEN** the user presses Escape in the source filter
- **THEN** the source filter closes, the model list returns, focus returns to the model search field, and the picker stays open

#### Scenario: Touch devices

- **WHEN** a coarse-pointer user opens the source filter or taps a rail Agent
- **THEN** no text field is focused automatically, so the on-screen keyboard stays down

### Requirement: Settings source grouping is unchanged

Sharing the source classification with the chat picker MUST NOT change Settings' source groups, enabled and hidden counts, bulk action scope, or filter restoration.

#### Scenario: Settings regression guard

- **WHEN** the shared classification is used by both Settings and the chat picker
- **THEN** the existing Settings source grouping, filter, and bulk-toggle tests pass unchanged apart from import paths
