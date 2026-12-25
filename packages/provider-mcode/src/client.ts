import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { McodeSettings } from "./settings.ts";

// Geometric 5-bar waveform "M" mark representing MiniMax Code in flat coral-rose for crisp Web & RN rendering.
const MINIMAX_WAVE_M_PATH =
  "M2 7.5a1.5 1.5 0 0 1 3 0V18.5a1.5 1.5 0 0 1-3 0Z" +
  "M6.25 4.5a1.5 1.5 0 0 1 3 0V13.5a1.5 1.5 0 0 1-3 0Z" +
  "M10.5 9.5a1.5 1.5 0 0 1 3 0V17.5a1.5 1.5 0 0 1-3 0Z" +
  "M14.75 4.5a1.5 1.5 0 0 1 3 0V13.5a1.5 1.5 0 0 1-3 0Z" +
  "M19 7.5a1.5 1.5 0 0 1 3 0V18.5a1.5 1.5 0 0 1-3 0Z";

export const mcodeClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("mcode"),
  label: "MiniMax Code",
  featured: false,
  settingsSchema: McodeSettings,
  signInKey: {
    name: "MCODE_PROVIDER_API_KEY",
    label: "MiniMax API key",
    description:
      "Optional. Requires API key region; authenticates and saves the key into this profile.",
    placeholder: "Paste API key",
    action: "Use API key",
    choice: "Sign in, or use an API key.",
  },
  icon: {
    viewBox: "0 0 24 24",
    fill: { light: "#F23F5D", dark: "#F23F5D" },
    paths: [{ d: MINIMAX_WAVE_M_PATH }],
  },
});
