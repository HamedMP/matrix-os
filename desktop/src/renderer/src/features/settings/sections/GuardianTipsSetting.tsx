import { useId, useMemo } from "react";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import { createGuardianTipsClient, GUARDIAN_TIPS_COPY, useGuardianTipsSetting, type GuardianTipsClient } from "@matrix-os/ui/guardian-tips";
import { useConnection } from "../../../stores/connection";
import { Card } from "./section-kit";

/** Electron Desktop Settings -> System -> Notifications: the Guardian "Setup tips" switch, bound to the active runtime. */
export default function GuardianTipsSetting() {
  const api = useConnection((s) => s.api);
  const runtimeSlot = useConnection((s) => s.runtimeSlot),
    authGeneration = useConnection((s) => s.authGeneration);
  const client = useMemo(() => {
    if (!api) return null;
    const runtime = api.forRuntime(runtimeSlot);
    return createGuardianTipsClient({
      get: (path, signal) => runtime.get(path, { signal, cache: "no-store" }),
      post: (path, body, signal) => runtime.post(path, body, { signal }),
    });
  }, [api, runtimeSlot]);
  if (!client) return null;
  return <SetupTips key={`${runtimeSlot}:${authGeneration}`} client={client} />;
}

function SetupTips({ client }: { client: GuardianTipsClient }) {
  const model = useGuardianTipsSetting(client);
  const descriptionId = useId();
  if (model.phase === "hidden") return null;
  return (
    <Card>
      <h4 className="text-md font-normal" style={{ color: "var(--text-primary)" }}>Notifications</h4>
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col">
          <span className="text-sm" style={{ color: "var(--text-primary)" }}>{GUARDIAN_TIPS_COPY.label}</span>
          <span id={descriptionId} className="text-xs" style={{ color: "var(--text-secondary)" }}>{GUARDIAN_TIPS_COPY.description}</span>
        </div>
        <SwitchPrimitive.Root
          aria-label={GUARDIAN_TIPS_COPY.label}
          aria-describedby={descriptionId}
          checked={model.enabled}
          disabled={model.phase !== "ready" || model.pending}
          onCheckedChange={model.setEnabled}
          className="inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-[var(--accent)] data-[state=unchecked]:bg-[var(--border-subtle)]"
        >
          <SwitchPrimitive.Thumb className="pointer-events-none block size-4 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0" />
        </SwitchPrimitive.Root>
      </div>
      {model.error ? <p role="alert" className="text-sm" style={{ color: "var(--danger-text)" }}>{model.error}</p> : null}
    </Card>
  );
}
