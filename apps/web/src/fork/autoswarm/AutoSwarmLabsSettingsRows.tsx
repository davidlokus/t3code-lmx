import { resolvePastedPath } from "@t3tools/shared/path";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useRef } from "react";

import { SettingResetButton, SettingsRow } from "~/components/settings/settingsLayout";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import {
  useScopedSettings,
  useUpdateScopedSettings,
} from "~/components/settings/useScopedSettings";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { isAutoswarmServerCapable } from "./autoswarmState";

export function AutoSwarmLabsSettingsRows() {
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments, targets } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const edited = useRef(false);
  const draft = useRef("");

  if (
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some((environment) => !isAutoswarmServerCapable(environment.serverConfig))
  ) {
    return null;
  }

  const firstTarget = targets[0];
  const enabledMixed =
    firstTarget !== undefined &&
    targets.some(
      (candidate) =>
        candidate.settings.autoswarmObserver.enabled !==
        firstTarget.settings.autoswarmObserver.enabled,
    );
  const homePathMixed =
    firstTarget !== undefined &&
    targets.some(
      (candidate) =>
        candidate.settings.autoswarmObserver.homePath !==
        firstTarget.settings.autoswarmObserver.homePath,
    );
  const enabled = settings.autoswarmObserver.enabled;
  const homePath = settings.autoswarmObserver.homePath;
  const scopeKey = targets.map((target) => target.environmentId).join(",");

  const commitHomePath = (rawValue: string) => {
    const value = rawValue.trim();
    if (edited.current && (homePathMixed || value !== homePath)) {
      updateSettings({ autoswarmObserver: { homePath: value } });
    }
    edited.current = false;
  };

  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("autoswarm-observer")}
      settingKeys={["autoswarmObserver"]}
      mixed={enabledMixed}
      description={
        <T>
          Observe AutoSwarm workers, approvals, and logs on this server in read-only mode at{" "}
          <Link to="/swarm" className="underline underline-offset-2">
            /swarm
          </Link>
          . While off, the AutoSwarm directory is never read.
        </T>
      }
      control={
        <Switch
          mixed={enabledMixed}
          checked={enabledMixed ? false : enabled}
          onCheckedChange={(checked) =>
            updateSettings({ autoswarmObserver: { enabled: Boolean(checked) } })
          }
          aria-label={gt("AutoSwarm observer")}
        />
      }
    >
      {enabled || enabledMixed ? (
        <div className="mt-2 mb-2 border-l-2 border-border/60 ps-3">
          <SettingsRow
            serverScoped
            {...searchableSetting("autoswarm-observer-home")}
            settingKeys={["autoswarmObserver"]}
            mixed={homePathMixed}
            className="px-0 py-2 sm:px-0"
            description={gt(
              "Optional custom AUTOSWARM_HOME directory on this machine. Leave empty to use the AUTOSWARM_HOME environment variable or the default platform path.",
            )}
            resetAction={
              homePathMixed || homePath !== "" ? (
                <SettingResetButton
                  ariaLabel={gt("Reset AutoSwarm home path to default")}
                  onClick={() => updateSettings({ autoswarmObserver: { homePath: "" } })}
                />
              ) : null
            }
            control={
              <Input
                key={`${scopeKey}:${homePathMixed}:${homePath}`}
                size="sm"
                font="mono"
                aria-label={gt("AutoSwarm home path")}
                autoCapitalize="none"
                spellCheck={false}
                placeholder={homePathMixed ? gt("Mixed") : gt("Default platform path")}
                defaultValue={homePathMixed ? "" : homePath}
                onFocus={(event) => {
                  draft.current = event.target.value;
                }}
                onChange={(event) => {
                  edited.current = true;
                  draft.current = resolvePastedPath(draft.current, event.target.value);
                  event.target.value = draft.current;
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    commitHomePath(event.currentTarget.value);
                  }
                }}
                onBlur={(event) => {
                  commitHomePath(event.target.value);
                }}
              />
            }
          />
        </div>
      ) : null}
    </SettingsRow>
  );
}
