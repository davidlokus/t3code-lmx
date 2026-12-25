import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type {
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { T, useGT, Var, plural, part } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { ensureLocalApi } from "~/localApi";

const LISTED_NAME_LIMIT = 8;

export interface RemovableProviderInstance {
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly displayName: string;
}

/**
 * Removes every disabled extra instance after one confirmation. `removeInstance` resolves the
 * failure text, or null once the instance and its managed files are gone.
 */
export function ProviderDisabledInstancesCleanupRow({
  instances,
  removeInstance,
}: {
  readonly instances: ReadonlyArray<RemovableProviderInstance>;
  readonly removeInstance: (
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  ) => Promise<string | null>;
}) {
  const gt = useGT();
  const [isCleaning, setIsCleaning] = useState(false);
  const count = instances.length;

  const cleanUp = async () => {
    if (isCleaning || count === 0) return;
    const targets = [...instances];
    const names = targets.slice(0, LISTED_NAME_LIMIT).map((target) => `• ${target.displayName}`);
    if (targets.length > LISTED_NAME_LIMIT) {
      names.push(gt`+${{ count: targets.length - LISTED_NAME_LIMIT }} more`);
    }
    const message = [
      gt`${plural({ count: targets.length }, { one: part`Remove ${{ count: targets.length }} disabled provider instance?`, other: part`Remove ${{ count: targets.length }} disabled provider instances?` })}`,
      ...names,
      gt`Their saved settings will be removed. Default providers are not affected.`,
    ].join("\n");
    setIsCleaning(true);
    const confirmed = await settlePromise(() =>
      ensureLocalApi().dialogs.confirm(message, { variant: "destructive" }),
    );
    if (confirmed._tag !== "Success" || !confirmed.value) {
      setIsCleaning(false);
      return;
    }
    const failures: string[] = [];
    // One at a time: each removal writes the settings the next one starts from.
    for (const target of targets) {
      const failure = await removeInstance(target.instanceId, target.instance);
      if (failure !== null) failures.push(`${target.displayName}: ${failure}`);
    }
    setIsCleaning(false);
    const removed = targets.length - failures.length;
    if (failures.length > 0) {
      toastManager.add({
        type: "error",
        title: gt`${plural({ count: failures.length }, { one: part`Could not remove ${{ count: failures.length }} provider instance`, other: part`Could not remove ${{ count: failures.length }} provider instances` })}`,
        description: failures.join("\n"),
      });
    }
    if (removed > 0) {
      toastManager.add({
        type: "success",
        title: gt`${plural({ count: removed }, { one: part`Removed ${{ count: removed }} disabled provider instance`, other: part`Removed ${{ count: removed }} disabled provider instances` })}`,
      });
    }
  };

  if (count === 0) return null;
  return (
    <button
      type="button"
      data-testid="provider-cleanup-disabled-instances"
      disabled={isCleaning}
      aria-busy={isCleaning}
      className="flex w-56 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors outline-none hover:bg-destructive/8 hover:text-destructive focus-visible:bg-destructive/8 focus-visible:text-destructive disabled:cursor-default disabled:opacity-64 @min-[48rem]/providers:w-full"
      onClick={() => void cleanUp()}
    >
      {/* As wide as a provider's icon, so the label lines up with the names above. */}
      <span className="flex w-8 shrink-0 justify-center">
        <Trash2Icon aria-hidden className="size-3.5" />
      </span>
      <T>
        Clean up disabled (<Var>{count}</Var>)
      </T>
    </button>
  );
}
