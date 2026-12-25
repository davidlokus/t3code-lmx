import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  makeAntigravityUsageProbe,
  parseAntigravityUsageOutput,
} from "./antigravityUsageLimits.ts";
import { antigravityUsageEnvironment } from "./antigravityAuthSupport.ts";

const CHECKED_AT = "2026-12-03T17:21:00.000Z";

// Captured from `agy usage --json` (agy 1.5.23); the top-level text fields are trimmed.
const REAL_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response:
    "Gemini Models\tWeekly Limit Remaining\t92%\t2026-12-08T12:53:31Z\nGemini Models\tFive Hour Limit Remaining\t95%\t2026-12-03T20:51:23Z\n",
  duration_seconds: 0,
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      description: "Within each group, models share a weekly limit and a 5-hour limit.",
      groups: [
        {
          name: "Gemini Models",
          description:
            "Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (Neon), Orchestrator (Carbon), Orchestrator (Argon)",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              description:
                "You have used some of your weekly limit, it will fully refresh in 4 days, 19 hours.",
              window: "weekly",
              remaining_fraction: 0.9182029962539673,
              reset_time: "2026-12-08T12:53:31Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              description:
                "You have used some of your 5-hour limit, it will fully refresh in 3 hours, 29 minutes.",
              window: "5h",
              remaining_fraction: 0.9613075256347656,
              reset_time: "2026-12-03T20:51:23Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
};

function output(groups: ReadonlyArray<unknown>, status = "SUCCESS") {
  return JSON.stringify({ status, command: { name: "usage", data: { groups } } });
}

describe("parseAntigravityUsageOutput", () => {
  it("maps each bucket to a window keyed by its agy id", () => {
    const limits = parseAntigravityUsageOutput(JSON.stringify(REAL_OUTPUT), CHECKED_AT);
    expect(limits?.checkedAt).toBe(CHECKED_AT);
    expect(limits?.unavailable).toBeUndefined();
    // Gemini windows sort ahead of Claude/GPT windows, session before weekly within each family.
    expect(limits?.windows.map((window) => window.id)).toEqual([
      "gemini-5h",
      "gemini-weekly",
      "3p-5h",
      "3p-weekly",
    ]);
    const byId = new Map(limits?.windows.map((window) => [window.id, window]));
    expect(byId.get("gemini-5h")).toEqual({
      id: "gemini-5h",
      kind: "session",
      label: "Gemini 5h",
      category: "plan",
      usedPercent: expect.closeTo(3.86924, 4),
      windowDurationMins: 300,
      scopeLabel: "Gemini Models",
      resetsAt: "2026-12-03T20:51:23.000Z",
    });
    expect(byId.get("gemini-weekly")).toMatchObject({
      kind: "weekly",
      label: "Gemini weekly",
      usedPercent: expect.closeTo(8.1797, 3),
      windowDurationMins: 10080,
      resetsAt: "2026-12-08T12:53:31.000Z",
    });
    expect(byId.get("3p-5h")).toEqual({
      id: "3p-5h",
      kind: "session",
      label: "Claude/GPT 5h",
      category: "plan",
      usedPercent: 0,
      windowDurationMins: 300,
      scopeLabel: "Claude and GPT models",
    });
    expect(byId.get("3p-weekly")).toMatchObject({ label: "Claude/GPT weekly", usedPercent: 0 });
    expect(byId.get("3p-weekly")?.resetsAt).toBeUndefined();
  });

  it("omits the epoch reset of an idle bucket even when it has used some quota", () => {
    const limits = parseAntigravityUsageOutput(
      output([
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-5h",
              window: "5h",
              remaining_fraction: 0.5,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              id: "gemini-weekly",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "2026-12-08T12:53:31Z",
            },
          ],
        },
      ]),
      CHECKED_AT,
    );
    expect(limits?.windows.map((window) => [window.id, window.resetsAt])).toEqual([
      ["gemini-5h", undefined],
      // Full and undescribed means the cycle has not started.
      ["gemini-weekly", undefined],
    ]);
  });

  it("clamps fractions and skips invalid, disabled, and duplicate buckets", () => {
    const limits = parseAntigravityUsageOutput(
      output([
        {
          name: "Gemini Models",
          buckets: [
            { id: "gemini-5h", window: "5h", remaining_fraction: -0.2 },
            { id: "gemini-5h", window: "5h", remaining_fraction: 0.9 },
            { id: "gemini-weekly", window: "weekly", remaining_fraction: 1.4 },
            { id: "", window: "5h", remaining_fraction: 0.5 },
            { id: "no-fraction", window: "5h" },
            { id: "text-fraction", window: "5h", remaining_fraction: "0.5" },
            { id: "off-5h", window: "5h", remaining_fraction: 0.5, disabled: true },
            null,
          ],
        },
        { buckets: [{ id: "nameless-5h", window: "5h", remaining_fraction: 0.5 }] },
        {
          name: "Argon Models",
          buckets: [{ id: "argon-daily", window: "daily", remaining_fraction: 0.25 }],
        },
      ]),
      CHECKED_AT,
    );
    expect(
      limits?.windows.map((window) => [window.id, window.kind, window.label, window.usedPercent]),
    ).toEqual([
      ["gemini-5h", "session", "Gemini 5h", 100],
      ["gemini-weekly", "weekly", "Gemini weekly", 0],
      ["argon-daily", "other", "Argon daily", 75],
    ]);
    expect(limits?.windows[2]?.windowDurationMins).toBeUndefined();
  });

  it("reads malformed, failed, and empty reports as no reading", () => {
    expect(parseAntigravityUsageOutput("", CHECKED_AT)).toBeUndefined();
    expect(parseAntigravityUsageOutput("Error: Please sign in", CHECKED_AT)).toBeUndefined();
    expect(parseAntigravityUsageOutput("[]", CHECKED_AT)).toBeUndefined();
    expect(
      parseAntigravityUsageOutput(
        output(
          [{ name: "Gemini", buckets: [{ id: "gemini-5h", remaining_fraction: 0.5 }] }],
          "ERROR",
        ),
        CHECKED_AT,
      ),
    ).toBeUndefined();
    expect(parseAntigravityUsageOutput(output([]), CHECKED_AT)).toBeUndefined();
    expect(
      parseAntigravityUsageOutput(JSON.stringify({ status: "SUCCESS" }), CHECKED_AT),
    ).toBeUndefined();
  });
});

// fork: the quota read never sees API-key or cloud-project credentials.
describe("antigravityUsageEnvironment", () => {
  it("uses the usage home and drops credentials from variables", () => {
    const environment = antigravityUsageEnvironment(
      "darwin",
      {
        PATH: "/instance/bin",
        HOME: "/home/user",
        GEMINI_API_KEY: "secret",
        google_api_key: "secret",
        GOOGLE_APPLICATION_CREDENTIALS: "/secret.json",
        GEMINI_HOME: "/elsewhere",
      },
      "/profile/usage-home",
      undefined,
    );
    expect(environment).toEqual({
      PATH: "/instance/bin",
      HOME: "/profile/usage-home",
      USERPROFILE: "/profile/usage-home",
      MISE_CONFIG_DIR: "/home/user/.config/mise",
      MISE_DATA_DIR: "/home/user/.local/share/mise",
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    });
    expect(
      antigravityUsageEnvironment(
        "darwin",
        { SSH_CONNECTION: "10.0.0.1 1 10.0.0.2 22" },
        "/profile/usage-home",
        undefined,
      ).SSH_CONNECTION,
    ).toBe("10.0.0.1 1 10.0.0.2 22");
  });
});

// Recorded from `agy usage --json` 1.5.22 (descriptions trimmed).
const USAGE_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response: "",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.4327886402606964,
              reset_time: "2026-12-08T06:54:52Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-02T20:37:12Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
};

const USER_HOME = "/t3-test-user-home";

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const writeLoginLog = `echo 'I1213 18:43:30.899282       1 server_oauth.go:314] applyAuthResult: email=person@x.com, authMethod=consumer, quotaProject=' > "$2"`;

const probeWith = Effect.fn("probeWith")(function* (input: {
  readonly script: string;
  readonly version?: string | null;
  readonly signedIn?: boolean;
  readonly unified?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-" });
  const profileDirectory = path.join(root, "profile");
  if (input.signedIn !== false) {
    yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"), { recursive: true });
    yield* fs.writeFileString(
      path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
      "instance-token",
    );
  }
  if (input.unified) {
    const token = path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token-unified");
    yield* fs.writeFileString(token, JSON.stringify({ id_token_email: "active@example.com" }));
    yield* fs.writeFileString(`${token}-session`, "");
  }
  const executablePath = path.join(root, "agy");
  yield* fs.writeFileString(executablePath, `#!/bin/sh\n${input.script}\n`);
  yield* fs.chmod(executablePath, 0o755);
  const usage = yield* makeAntigravityUsageProbe({
    profileDirectory,
    authMethod: "oauth-personal",
    environment: { PATH: "/usr/bin:/bin", HOME: USER_HOME },
    executable: Effect.succeed({
      executablePath,
      version: input.version === undefined ? "1.5.22" : input.version,
    }),
  });
  return { ...usage, profileDirectory };
});

// The fake agy is a POSIX shell script.
describe("Antigravity usage limits", () => {
  it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))((it) => {
    it.effect("reads `agy usage --json` with the instance's sign-in", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const usage = yield* probeWith({
          script: [
            `[ "$1 $3 $4" = "--log-file usage --json" ] || exit 9`,
            `[ "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" = "1" ] || exit 7`,
            `[ "$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")" = instance-token ] || exit 8`,
            writeLoginLog,
            `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
          ].join("\n"),
        });
        const limits = yield* usage.probe;
        expect(limits.unavailable).toBeUndefined();
        expect(yield* usage.accountEmail).toBe("person@x.com");
        // Neither credential includes an email. Replacing it invalidates the CLI's last address.
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.writeFileString(
          path.join(usage.profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
          "another-token",
        );
        expect(yield* usage.accountEmail).toBeUndefined();
        expect(limits.windows).toEqual([
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini 5h",
            category: "plan",
            usedPercent: 100,
            windowDurationMins: 300,
            scopeLabel: "Gemini Models",
            resetsAt: "2026-12-02T20:37:12.000Z",
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini weekly",
            category: "plan",
            usedPercent: expect.closeTo(56.72, 2),
            windowDurationMins: 10080,
            scopeLabel: "Gemini Models",
            resetsAt: "2026-12-08T06:54:52.000Z",
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude/GPT 5h",
            category: "plan",
            usedPercent: 0,
            windowDurationMins: 300,
            scopeLabel: "Claude and GPT models",
          },
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("discards an in-flight reading when an email-less token is replaced", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const usage = yield* probeWith({
          script: [
            'if grep -q instance-token "$HOME/.gemini/antigravity-cli/antigravity-oauth-token"; then',
            '  echo replacement > "$(dirname "$0")/profile/antigravity-acp/antigravity-oauth-token"',
            `  printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
            "else",
            "  echo 'Please sign in' >&2; exit 1",
            "fi",
          ].join("\n"),
        });
        const result = yield* usage.probe;
        expect(result.windows).toEqual([]);
        expect(result.unavailable?.message).toContain("Sign in");
      }).pipe(Effect.scoped),
    );

    it.effect("requires sign-in without probing the user's home when no profile token exists", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const usage = yield* probeWith({
          signedIn: false,
          script: "exit 9",
        });
        const limits = yield* usage.probe;
        expect(limits.windows).toEqual([]);
        expect(limits.unavailable).toMatchObject({
          reason: "unsupported",
          message: expect.stringContaining("Sign in"),
        });
        expect(yield* usage.accountEmail).toBeUndefined();
      }).pipe(Effect.scoped),
    );

    // mise 2026.12 resolves a shim's tool from its data dir under $HOME and exits 1 when it is missing.
    it.effect("reads usage when agy is a mise shim that needs the user's home", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const userHome = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-mise-home-" });
        const installed = path.join(userHome, ".local/share/mise/installs/agy/1.5.30/bin/agy");
        yield* fs.makeDirectory(path.dirname(installed), { recursive: true });
        yield* fs.writeFileString(
          installed,
          [
            "#!/bin/sh",
            `[ "$1 $3 $4" = "--log-file usage --json" ] || exit 9`,
            `[ "$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")" = instance-token ] || exit 8`,
            `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
          ].join("\n"),
        );
        yield* fs.chmod(installed, 0o755);
        const mise = path.join(userHome, ".local/bin/mise");
        yield* fs.makeDirectory(path.dirname(mise), { recursive: true });
        yield* fs.writeFileString(
          mise,
          [
            "#!/bin/sh",
            `tool="\${MISE_DATA_DIR:-$HOME/.local/share/mise}/installs/agy/1.5.30/bin/agy"`,
            `if [ "$(basename "$0")" = mise ]; then [ "$1 $2" = "which agy" ] && [ -x "$tool" ] && echo "$tool" && exit 0; exit 1; fi`,
            `[ -x "$tool" ] || { echo "mise ERROR agy is not a valid shim." >&2; exit 1; }`,
            `exec "$tool" "$@"`,
          ].join("\n"),
        );
        yield* fs.chmod(mise, 0o755);
        const shim = path.join(userHome, ".local/share/mise/shims/agy");
        yield* fs.makeDirectory(path.dirname(shim), { recursive: true });
        yield* fs.symlink(mise, shim);

        const profileDirectory = path.join(userHome, "profile");
        yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"), {
          recursive: true,
        });
        yield* fs.writeFileString(
          path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
          "instance-token",
        );
        const usage = yield* makeAntigravityUsageProbe({
          profileDirectory,
          authMethod: "oauth-personal",
          environment: {
            PATH: `${path.dirname(shim)}:${path.dirname(mise)}:/usr/bin:/bin`,
            HOME: userHome,
          },
          executable: Effect.succeed({ executablePath: shim, version: "1.5.30" }),
        });
        const limits = yield* usage.probe;
        expect(limits.unavailable).toBeUndefined();
        expect(limits.windows).toHaveLength(3);
      }).pipe(Effect.scoped),
    );

    it.effect("uses the active unified sign-in even when the old account is still on disk", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const usage = yield* probeWith({
          unified: true,
          version: "1.5.30",
          script: [
            `token="$HOME/.gemini/antigravity-cli/antigravity-oauth-token"`,
            `[ "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" = 1 ] || exit 1`,
            `[ -f "$token-unified-session" ] && [ ! -e "$token" ] || exit 1`,
            `grep -q 'active@example.com' "$token-unified" || exit 1`,
            `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
          ].join("\n"),
        });
        expect((yield* usage.probe).windows).toHaveLength(3);
        expect(yield* usage.accountEmail).toBe("active@example.com");
      }).pipe(Effect.scoped),
    );

    it.effect("groups Gemini 5-hour and weekly ahead of Claude and GPT windows", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const payload = {
          ...USAGE_OUTPUT,
          command: {
            ...USAGE_OUTPUT.command,
            data: {
              groups: [
                {
                  name: "Claude and GPT models",
                  buckets: [
                    {
                      id: "3p-weekly",
                      name: "Weekly Limit Remaining",
                      window: "weekly",
                      remaining_fraction: 0.6,
                      reset_time: "2026-12-08T06:54:52Z",
                    },
                    {
                      id: "3p-5h",
                      name: "Five Hour Limit Remaining",
                      window: "5h",
                      remaining_fraction: 0.9,
                      reset_time: "2026-12-02T20:37:12Z",
                    },
                  ],
                },
                USAGE_OUTPUT.command.data.groups[0],
              ],
            },
          },
        };
        const usage = yield* probeWith({
          script: `printf '%s' ${shellQuote(JSON.stringify(payload))}`,
        });
        const limits = yield* usage.probe;
        expect(limits.windows.map((window) => [window.id, window.label])).toEqual([
          ["gemini-5h", "Gemini 5h"],
          ["gemini-weekly", "Gemini weekly"],
          ["3p-5h", "Claude/GPT 5h"],
          ["3p-weekly", "Claude/GPT weekly"],
        ]);
      }).pipe(Effect.scoped),
    );

    // fork: stdio-based wrappers must see EOF at once instead of hanging the read (PR #61).
    it.effect("closes stdin so wrappers that read it do not hang", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const usage = yield* probeWith({
          script: [
            "cat >/dev/null",
            `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
          ].join("\n"),
        });
        const limits = yield* usage.probe;
        expect(limits.windows).toHaveLength(3);
      }).pipe(Effect.scoped),
    );

    it.effect.each([
      {
        name: "a managed account whose CLI directs the user to their administrator",
        script: `printf '%s' ${shellQuote(
          JSON.stringify({
            status: "SUCCESS",
            command: {
              name: "usage",
              data: {
                groups: [
                  {
                    name: "Gemini Models",
                    description: "Contact your administrator for usage details.",
                    buckets: [],
                  },
                  { name: "Third-Party Models", buckets: [] },
                ],
              },
            },
          }),
        )}`,
        expected: { reason: "unsupported", message: expect.stringContaining("administrator") },
        externalUsage: {
          label: "Antigravity quota",
          url: "https://docs.cloud.google.com/gemini-enterprise/client/team/admin/manage-antigravity",
        },
      },
      {
        name: "an unexplained empty quota response",
        script: `echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}}}'`,
        expected: { reason: "probeFailed" },
      },
      {
        name: "a runtime older than 1.5.22",
        version: "1.5.21",
        script: "exit 9",
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "an unversioned runtime without the subcommand",
        version: null,
        script: `echo 'Error: unexpected argument "usage".' >&2; exit 1`,
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "a signed-out CLI",
        script: "echo 'Error: Please sign in to view account usage.' >&2; exit 1",
        expected: { reason: "unsupported", message: expect.stringContaining("Sign in") },
      },
      {
        name: "a failed read without echoing its output",
        script: "echo 'token=ya29.secret' >&2; exit 2",
        expected: { reason: "probeFailed", message: expect.not.stringContaining("ya29") },
      },
      {
        name: "a failed read",
        script: "echo 'Error: network unreachable' >&2; exit 1",
        expected: { reason: "probeFailed" },
      },
      {
        name: "an unexpected payload",
        script: `echo '{"status":"SUCCESS","command":{"name":"usage","data":{}}}'`,
        expected: { reason: "probeFailed" },
      },
    ])("reports $name as unavailable", ({ script, version, expected, externalUsage }) =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const usage = yield* probeWith({ script, ...(version === undefined ? {} : { version }) });
        const limits = yield* usage.probe;
        expect(limits.windows).toEqual([]);
        expect(limits.unavailable).toMatchObject(expected);
        expect(limits.externalUsage).toEqual(externalUsage);
      }).pipe(Effect.scoped),
    );

    it.effect.each([
      {
        name: "the token file's account",
        token: JSON.stringify({ token: { access_token: "a" }, id_token_email: " person@x.com " }),
        expected: "person@x.com",
      },
      {
        name: "nothing for an API key",
        authMethod: "gemini-api-key" as const,
        token: JSON.stringify({ id_token_email: "person@x.com" }),
        expected: undefined,
      },
      { name: "nothing without a token file", token: undefined, expected: undefined },
      { name: "nothing for malformed JSON", token: "{", expected: undefined },
      {
        name: "nothing for an empty email",
        token: JSON.stringify({ id_token_email: "" }),
        expected: undefined,
      },
    ])("reports $name as the account email", ({ token, authMethod, expected }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profileDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-email-" });
        if (token !== undefined) {
          yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"));
          yield* fs.writeFileString(
            path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
            token,
          );
        }
        const usage = yield* makeAntigravityUsageProbe({
          profileDirectory,
          authMethod: authMethod ?? "oauth-personal",
          environment: { PATH: "/usr/bin:/bin", HOME: USER_HOME },
          executable: Effect.die("not spawned"),
        });
        expect(yield* usage.accountEmail).toBe(expected);
      }).pipe(Effect.scoped),
    );
  });
});
