# MiniMax Code

Run the MiniMax Code CLI (`mcode`) natively in T3 Lab (Extend) over ACP with profile isolation, process-scoped permission modes, Plan mode, HTTP MCP, and mid-turn steering.

## Set up MiniMax Code

1. Install the MiniMax Code CLI on the server machine (default shim `~/.minimax-code/bin/mcode` or on `PATH`).
2. Sign in with `mcode login`, or configure both **API key region** and `MCODE_PROVIDER_API_KEY` in the instance's environment variables (MiniMax Code authenticates via ACP and saves the key into that profile's MiniMax data directory).
3. Open **Settings → Providers**, enable **MiniMax Code**, and click **Refresh** to load the authenticated model catalog.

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

## Steering, forks, and limitations

- **Steering**: Text messages sent mid-turn use `mcode/session/steer` directly on the running turn. Messages with attachments fall back cleanly rather than dropping images.
- **Forking**: Uses native `session/fork` from the current session head.
- **Compaction**: Supports `/compact` when advertised by the running session.
- **Checkpoints & updates**: MiniMax Code ACP does not expose native conversation rollback, so checkpoint rollbacks use portable history handoff. Update the CLI manually with `mcode update`.
