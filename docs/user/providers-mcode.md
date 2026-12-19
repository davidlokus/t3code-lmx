# MiniMax Code

Run the MiniMax Code CLI (`mcode`) natively in T3 Lab (Extend) over ACP with profile isolation, process-scoped permission modes, Plan mode, HTTP MCP, and mid-turn steering.

## Set up MiniMax Code

1. Install the MiniMax Code CLI on the server machine (default shim `~/.minimax-code/bin/mcode` or on `PATH`).
2. Open **Settings → Providers** and enable **MiniMax Code**.
3. Sign in directly from **Settings → Providers → MiniMax Code** using **MiniMax Account (China)** (`account.minimax.cn`), **MiniMax Account (Global)** (`account.minimax.io`), or **MiniMax API Key** (or sign in from a terminal with `mcode login`, or configure both **API key region** and `MCODE_PROVIDER_API_KEY` in the instance's environment variables).
4. Click **Refresh** (or start a thread) to load the authenticated model catalog.

## Profiles and launch options

- **Binary path**: Defaults to `mcode`. When left at the default, T3 resolves `mcode` from `PATH` and falls back to `~/.minimax-code/bin/mcode` on macOS and Linux.
- **Profile**: Maps to `mcode acp --profile <name>` and isolates data under `~/.minimax-<name>`. Leave empty or set `default` to use `~/.minimax`.
- **Programmatic tool calling**: Choose **Follow config**, **Enabled (`--ptc`)**, or **Disabled (`--no-ptc`)** per instance.
- **API key region**: Leave **Disabled (CLI login)** when using `mcode login`. Select **Mainland China** or **Global** together with `MCODE_PROVIDER_API_KEY` to authenticate and save the key into this instance's profile on first Refresh or thread start.
- **Launch arguments**: Extra flags appended to `mcode acp`. Do not duplicate `--profile`, `--ptc`, or `--no-ptc` when configured via the fields above.

## Models, thinking effort, and context windows

- Passive health checks verify `mcode --version`, configured providers (`mcode provider list --json`), and credential presence without starting a session.
- Use **Refresh** (or start any thread) to populate the full managed and custom provider model catalog, grouped by provider source (`MiniMax`, `DeepSeek`, `Z.AI Coding Plan`, etc.).
- Models that expose thinking effort or multiple context windows show **Thinking effort** and **Context window** controls in the composer.

## Permission modes and Plan mode

- **Supervised** (`approval-required`): Sets `permissionMode=default` for the session process.
- **Auto-accept edits** (`auto-accept-edits`): Sets `permissionMode=auto` for the session process.
- **Full access** (`full-access`): Sets `permissionMode=bypassPermissions` for the session process.

Permission mode changes are strictly process-scoped and do not modify `~/.minimax/permission.json`.

Toggle **Plan** mode to collaborate on Markdown implementation plans before applying edits.

## Local usage tracking and session import

- **Local usage (`/usage`)**: Turn on **Usage access** on the MiniMax Code instance (or grant access when prompted on `/usage`) to scan `<dataDir>/v2/sqlite/runtime-state.sqlite` read-only. Usage is grouped by model, attributed to workspace projects and session titles, and kept isolated per `--profile` or `MINIMAX_DATA_DIR`.
- **Import official sessions**: In **Settings → Providers → MiniMax Code**, open the **Sessions** section, choose a project, click **Load sessions**, and import any MiniMax Code CLI session directly into a T3 thread with its conversation history replayed via `session/load`.

## Steering, forks, and limitations

- **Steering**: Text messages sent mid-turn use `mcode/session/steer` directly on the running turn. Messages with attachments fall back cleanly rather than dropping images.
- **Forking**: Uses native `session/fork` from the current session head.
- **Compaction**: Supports `/compact` when advertised by the running session.
- **Checkpoints & updates**: MiniMax Code ACP does not expose native conversation rollback, so checkpoint rollbacks use portable history handoff. Update the CLI manually with `mcode update`.
