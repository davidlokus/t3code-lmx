import { secretForUrl } from "@t3tools/client-runtime/secret-request";
import {
  defaultUsageLimitSourceRegion,
  defaultUsageLimitSourceUrl,
  type UsageSourceKind,
  usageSourceFields,
  usageSourceId,
  usageSourceKeyLabel,
  usageSourceKeyNote,
  usageSourceKeyProblem,
  usageSourceKindLabel,
  usageSourceName,
  usageSourceTitle,
  usageSourceUrlProblem,
  usageSourceUrlTaken,
  usageSourceWithUrl,
} from "@t3tools/client-runtime/usage-sources";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import type {
  UnifiedSettings,
  UsageLimitSourceConfig,
  UsageLimitSourceRegion,
} from "@t3tools/contracts/settings";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import type { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { T, useGT, useMessages, Var } from "gt-react";
import { useId, useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { FieldProblem, useSaveEnvironmentSettings } from "./SettingsItemRow";
import {
  availableUsageSourceKinds,
  type UsageSourceSupport,
} from "../../fork/settings/usageSourceKinds";

/** What the dialog is open for: a new source of a kind, or a saved one. */
export interface UsageSourceTarget {
  readonly kind: UsageSourceKind;
  readonly saved: {
    readonly id: UsageLimitSourceId;
    readonly source: UsageLimitSourceConfig;
  } | null;
}

interface UsageLimitSourceDialogProps extends UsageSourceSupport {
  readonly target: UsageSourceTarget;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly sources: UnifiedSettings["usageLimitSources"];
  readonly onClose: () => void;
}

/**
 * Adds or edits a usage source. The key goes once to the environment's secret storage; settings
 * keep only a redaction marker.
 */
export function UsageLimitSourceDialog(props: UsageLimitSourceDialogProps) {
  // fork: a draft starts over when the server stops supporting its kind while this is open.
  return (
    <UsageLimitSourceForm
      key={`${props.environmentId}:${availableUsageSourceKinds(props).join()}`}
      {...props}
    />
  );
}

function UsageLimitSourceForm({
  target: { kind: targetKind, saved },
  environmentId,
  environmentLabel,
  sources,
  onClose,
  ...support
}: UsageLimitSourceDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const saveSettings = useSaveEnvironmentSettings(environmentId);
  const secretSources = useSecretSources(environmentId);
  const availableKinds = availableUsageSourceKinds(support);
  const [kind, setKind] = useState<UsageSourceKind>(
    saved !== null || availableKinds.includes(targetKind) ? targetKind : "http",
  );
  const [region, setRegion] = useState<UsageLimitSourceRegion | undefined>(
    saved?.source.region ?? defaultUsageLimitSourceRegion(kind),
  );
  const [label, setLabel] = useState(saved?.source.label ?? "");
  const [urlDraft, setUrlDraft] = useState(
    // A default path has no address to edit, only the placeholder that says where it is.
    saved === null || saved.source.url === defaultUsageLimitSourceUrl(kind) ? "" : saved.source.url,
  );
  const [keyDraft, setKeyDraft] = useState<string | SecretReference>(
    isSecretReference(saved?.source.managementKey) ? saved.source.managementKey : "",
  );
  const [keyValid, setKeyValid] = useState(true);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);

  const http = kind === "http";
  const local = kind === "omp" || kind === "ollama";
  const fields = usageSourceFields(kind);
  const savedRegion = saved?.source.region ?? defaultUsageLimitSourceRegion(kind);
  const url = fields.url
    ? urlDraft.trim() || defaultUsageLimitSourceUrl(kind)
    : saved !== null && region === savedRegion
      ? saved.source.url
      : defaultUsageLimitSourceUrl(kind, region);
  // The live entry: another client can change or remove it while this is open.
  const current =
    saved !== null && Object.hasOwn(sources, saved.id) ? sources[saved.id] : undefined;
  const removed = saved !== null && !saving && current === undefined;
  const key = secretForUrl(
    current === undefined ? null : { url: current.url, secret: current.managementKey },
    url,
    typeof keyDraft === "string" ? keyDraft.trim() : keyDraft,
  );
  const duplicate = usageSourceWithUrl(sources, { kind, url }, saved?.id);
  const urlProblem =
    usageSourceUrlProblem(url, m, kind) ?? (duplicate ? usageSourceUrlTaken(duplicate, m) : null);
  const keyProblem = !fields.key
    ? null
    : !keyValid
      ? gt`Enter a valid secret reference.`
      : usageSourceKeyProblem(kind, key, m);

  const changeKind = (next: UsageSourceKind | null) => {
    if (next === null || next === kind || !availableKinds.includes(next)) return;
    setKind(next);
    setRegion(defaultUsageLimitSourceRegion(next));
    setUrlDraft("");
    setKeyDraft("");
    setKeyValid(true);
    setAttempted(false);
  };

  const save = async () => {
    setAttempted(true);
    if (saving || removed || urlProblem !== null || keyProblem !== null) return;
    const source: UsageLimitSourceConfig = {
      kind,
      ...(region === undefined ? {} : { region }),
      ...(label.trim() ? { label: label.trim() } : {}),
      url,
      managementKey: fields.key ? key.value : "",
      enabled: current?.enabled ?? true,
    };
    setSaving(true);
    const done = await saveSettings({
      usageLimitSources: { [saved?.id ?? usageSourceId(url, sources, kind, region)]: source },
    });
    setSaving(false);
    if (!done) return;
    onClose();
    const name = usageSourceTitle(source, m);
    toastManager.add({
      type: "success",
      title: saved === null ? gt`Added ${{ name }}` : gt`Saved ${{ name }}`,
      ...(saved === null ? { description: gt`Its limits show in Usage → Limits.` } : {}),
    });
  };

  const keyLabel = usageSourceKeyLabel(kind, m);
  const regionLabel = (value: UsageLimitSourceRegion) =>
    kind === "kimi"
      ? value === "global"
        ? gt`Global (api.kimi.ai)`
        : gt`China (api.kimi.com)`
      : value === "cn"
        ? gt`China (open.bigmodel.cn)`
        : gt`Global (api.z.ai)`;
  const namePlaceholder = () => {
    switch (kind) {
      case "cliproxy":
      case "http":
        return usageSourceUrlProblem(url) === null
          ? usageSourceName({ url })
          : gt`If empty, uses the host name`;
      case "omp":
        return gt`Defaults to OMP local cache`;
      case "kimi":
        return gt`Defaults to Kimi Code`;
      case "zai":
        return gt`Defaults to Z.ai`;
      case "openrouter":
        return gt`Defaults to OpenRouter`;
      case "copilot":
        return gt`Defaults to GitHub Copilot`;
      case "ollama":
        return gt`Defaults to Ollama Cloud`;
      case "openaiApi":
        return gt`Defaults to OpenAI API`;
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {saved !== null ? (
              gt`Edit ${{ name: usageSourceTitle(saved.source, m) }}`
            ) : http ? (
              gt`Add an HTTP quota source`
            ) : kind === "omp" ? (
              <T>Add OMP local cache</T>
            ) : kind === "kimi" ? (
              <T>Add Kimi Code quota</T>
            ) : kind === "zai" ? (
              <T>Add Z.ai / BigModel quota</T>
            ) : kind === "openrouter" ? (
              <T>Add OpenRouter quota</T>
            ) : kind === "copilot" ? (
              <T>Add GitHub Copilot quota</T>
            ) : kind === "ollama" ? (
              <T>Add Ollama Cloud quota</T>
            ) : kind === "openaiApi" ? (
              <T>Add OpenAI API costs</T>
            ) : (
              gt`Add a CLIProxyAPI hub`
            )}
          </DialogTitle>
          <DialogDescription>
            {http ? (
              <T>
                Shows the limits an endpoint reports. <Var>{environmentLabel}</Var> reads it and
                stores the token.
              </T>
            ) : kind === "omp" ? (
              <T>
                Read cached quota reports read-only from agent.db on <Var>{environmentLabel}</Var>.
                Never reads OAuth credentials or refreshes tokens.
              </T>
            ) : kind === "kimi" ? (
              <T>
                Read Kimi Code plan quotas and Booster balance on <Var>{environmentLabel}</Var>. The
                API key stays on that server.
              </T>
            ) : kind === "zai" ? (
              <T>
                Read GLM Coding Plan quotas and renewal date on <Var>{environmentLabel}</Var>. The
                API key stays on that server.
              </T>
            ) : kind === "openrouter" ? (
              <T>
                Read OpenRouter credits, key limits, and period spend on{" "}
                <Var>{environmentLabel}</Var>. The API key stays on that server.
              </T>
            ) : kind === "copilot" ? (
              <T>
                Read GitHub Copilot quota snapshots and overage on <Var>{environmentLabel}</Var>.
                The token stays on that server.
              </T>
            ) : kind === "ollama" ? (
              <T>
                Sign read-only Ollama Cloud balance requests using the local Ed25519 key on{" "}
                <Var>{environmentLabel}</Var>. The private key never leaves that host.
              </T>
            ) : kind === "openaiApi" ? (
              <T>
                Read OpenAI organization API spend on <Var>{environmentLabel}</Var> using an
                organization Admin key. Never reads OPENAI_API_KEY or Codex OAuth.
              </T>
            ) : (
              <T>
                Shows the limits of every Codex, Claude, and Grok account the hub pools.{" "}
                <Var>{environmentLabel}</Var> reads it and stores the key.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={saving} className="contents">
              {saved === null ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="usage-source-kind">
                    <T>Source type</T>
                  </Label>
                  <Select value={kind} onValueChange={changeKind}>
                    <SelectTrigger id="usage-source-kind" aria-label={gt`Source type`}>
                      <SelectValue>{usageSourceKindLabel(kind, m)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {availableKinds.map((option) => (
                        <SelectItem key={option} value={option}>
                          {usageSourceKindLabel(option, m)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
              {region !== undefined ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="usage-source-region">
                    <T>Region</T>
                  </Label>
                  <Select
                    value={region}
                    onValueChange={(next) => {
                      if (next === "cn" || next === "global") setRegion(next);
                    }}
                  >
                    <SelectTrigger id="usage-source-region" aria-label={gt`Region`}>
                      <SelectValue>{regionLabel(region)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="cn">{regionLabel("cn")}</SelectItem>
                      <SelectItem value="global">{regionLabel("global")}</SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
              {fields.url ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="usage-source-url">
                    {http ? (
                      <T>Endpoint URL</T>
                    ) : kind === "omp" ? (
                      <T>Database path (optional)</T>
                    ) : kind === "ollama" ? (
                      <T>Signing key path (optional)</T>
                    ) : (
                      <T>Hub URL</T>
                    )}
                  </Label>
                  <Input
                    id="usage-source-url"
                    dir="ltr"
                    inputMode={local ? "text" : "url"}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={
                      http
                        ? "https://example.com/quota.json"
                        : kind === "omp"
                          ? "~/.omp/agent/agent.db"
                          : kind === "ollama"
                            ? "~/.ollama/id_ed25519"
                            : "https://hub.example.ts.net:8318"
                    }
                    value={urlDraft}
                    aria-invalid={attempted && urlProblem !== null}
                    onChange={(event) => setUrlDraft(event.target.value)}
                    autoFocus
                  />
                  <FieldProblem>{attempted ? urlProblem : null}</FieldProblem>
                </div>
              ) : null}
              {fields.key ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="usage-source-key">{keyLabel}</Label>
                  <SecretSourceInput
                    // fork: another kind starts without the last one's secret source or draft.
                    key={kind}
                    id="usage-source-key"
                    aria-label={keyLabel}
                    aria-invalid={attempted && keyProblem !== null}
                    value={keyDraft}
                    configured={key.stored}
                    sources={secretSources}
                    environmentId={environmentId}
                    onChange={(event) => setKeyDraft(event.target.value)}
                    onSecretChange={(secret) => setKeyDraft(secret ?? "")}
                    onValidityChange={setKeyValid}
                  />
                  {attempted && keyProblem !== null ? (
                    <FieldProblem>{keyProblem}</FieldProblem>
                  ) : key.leftBehind && keyDraft === "" ? (
                    <p className="text-xs text-muted-foreground">{usageSourceKeyNote(kind, m)}</p>
                  ) : null}
                </div>
              ) : null}
              <div className="grid gap-1.5">
                <Label htmlFor="usage-source-label">
                  <T>Name (optional)</T>
                </Label>
                <Input
                  id="usage-source-label"
                  placeholder={namePlaceholder()}
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </div>
              <FieldProblem>
                {removed ? gt`This usage source no longer exists.` : null}
              </FieldProblem>
            </fieldset>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="ghost" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} aria-busy={saving} disabled={saving || removed}>
            {saving ? <Spinner /> : null}
            {saved === null
              ? saving
                ? gt`Adding`
                : gt`Add source`
              : saving
                ? gt`Saving`
                : gt`Save`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
