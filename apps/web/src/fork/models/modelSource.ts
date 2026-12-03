import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export interface ModelSourceDescriptor {
  /** Lowercased grouping key; `default`, `custom` and `other` are reserved for the non-provider kinds. */
  readonly key: string;
  readonly kind: "default" | "provider" | "custom" | "other";
  /** The source as the provider spelled it; null for kinds the UI labels itself. */
  readonly rawLabel: string | null;
}

const ALIAS_SLUGS = new Set(["default", "auto"]);

const DEFAULT_SOURCE: ModelSourceDescriptor = { key: "default", kind: "default", rawLabel: null };
const CUSTOM_SOURCE: ModelSourceDescriptor = { key: "custom", kind: "custom", rawLabel: null };
const OTHER_SOURCE: ModelSourceDescriptor = { key: "other", kind: "other", rawLabel: null };

export function resolveModelSourceGroup(model: {
  readonly slug: string;
  readonly subProvider?: string | undefined;
  readonly isCustom?: boolean | undefined;
}): ModelSourceDescriptor {
  if (ALIAS_SLUGS.has(model.slug)) return DEFAULT_SOURCE;
  const subProvider = model.subProvider?.trim();
  if (subProvider) {
    return { key: subProvider.toLowerCase(), kind: "provider", rawLabel: subProvider };
  }
  const slashIndex = model.slug.indexOf("/");
  const prefix = slashIndex > 0 ? model.slug.slice(0, slashIndex).trim() : "";
  if (prefix) return { key: prefix.toLowerCase(), kind: "provider", rawLabel: prefix };
  return model.isCustom === true ? CUSTOM_SOURCE : OTHER_SOURCE;
}

export function modelSourceLabel(source: ModelSourceDescriptor, resolve: MessageResolver): string {
  switch (source.kind) {
    case "default":
      return resolve(msg({ context: "group of provider default model aliases" })`Default`);
    case "custom":
      return resolve(msg({ context: "group of user-added models" })`Custom`);
    case "other":
      return resolve(msg({ context: "group of models without a source" })`Other`);
    case "provider":
      return source.rawLabel ?? source.key;
  }
}
