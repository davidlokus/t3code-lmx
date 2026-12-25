// Shared with the client settings form; keep schema code browser-safe.
import { TrimmedString } from "@t3tools/contracts/baseSchemas";
import { CustomModelSetting } from "@t3tools/contracts/model";
import { makeBinaryPathSetting, makeProviderSettingsSchema } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const MCODE_PTC_MODES = ["", "enabled", "disabled"] as const;
const McodePtcModeSchema = Schema.Literals(MCODE_PTC_MODES);
export type McodePtcMode = (typeof McodePtcModeSchema)["Type"];

const PTC_MODE_LABELS = {
  "": "Follow config",
  enabled: "Enabled (--ptc)",
  disabled: "Disabled (--no-ptc)",
} satisfies Record<McodePtcMode, string>;

const MCODE_API_KEY_REGIONS = ["", "cn", "global"] as const;
const McodeApiKeyRegionSchema = Schema.Literals(MCODE_API_KEY_REGIONS);
export type McodeApiKeyRegion = (typeof McodeApiKeyRegionSchema)["Type"];

const API_KEY_REGION_LABELS = {
  "": "Disabled (CLI login)",
  cn: "Mainland China (saves key to profile)",
  global: "Global (saves key to profile)",
} satisfies Record<McodeApiKeyRegion, string>;

export const McodeSettings = makeProviderSettingsSchema(
  {
    // Opt-in like Kiro and omp: users enable MiniMax Code from Settings.
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("mcode").pipe(
      Schema.annotateKey({
        title: "Command",
        description: "Program to run, as a name or a full path.",
        providerSettingsForm: { placeholder: "mcode", clearWhenEmpty: "omit" },
      }),
    ),
    profile: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Profile",
        description:
          "Named MiniMax Code profile (~/.minimax-NAME). Leave empty or use default for ~/.minimax.",
        providerSettingsForm: { placeholder: "Optional", clearWhenEmpty: "omit" },
      }),
    ),
    ptcMode: McodePtcModeSchema.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Programmatic tool calling",
        description: "Override MiniMax Code PTC mode (--ptc or --no-ptc) for this instance.",
        providerSettingsForm: {
          control: "select",
          clearWhenEmpty: "omit",
          options: MCODE_PTC_MODES.map((value) => ({ value, label: PTC_MODE_LABELS[value] })),
        },
      }),
    ),
    apiKeyRegion: McodeApiKeyRegionSchema.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "API key region",
        description:
          "When MCODE_PROVIDER_API_KEY is set on this instance, signs in via MiniMax Code's ACP authenticate method and saves the key into this profile.",
        providerSettingsForm: {
          control: "select",
          signIn: true,
          clearWhenEmpty: "omit",
          options: MCODE_API_KEY_REGIONS.map((value) => ({
            value,
            label: API_KEY_REGION_LABELS[value],
          })),
        },
      }),
    ),
    launchArgs: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Launch arguments",
        description: "Additional CLI arguments passed on session start.",
        providerSettingsForm: { clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath", "profile", "ptcMode", "apiKeyRegion", "launchArgs"],
  },
);
export type McodeSettings = typeof McodeSettings.Type;
