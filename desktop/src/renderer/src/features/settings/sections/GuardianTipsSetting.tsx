import { useId, useMemo } from "react";
import { GUARDIAN_TIPS_COPY, SetupTipsSwitch, useGuardianTipsSetting, type GuardianTipsClient } from "@matrix-os/ui/guardian-tips";
import { createDesktopGuardianTipsClient } from "../../../lib/guardian-tips-client";
import { useConnection } from "../../../stores/connection";
import { Card } from "./section-kit";

/** Electron Desktop Settings -> System -> Notifications: the Guardian "Setup tips" switch, bound to the active runtime. */
export default function GuardianTipsSetting() {
  const api = useConnection((s) => s.api);
  const runtimeSlot = useConnection((s) => s.runtimeSlot),
    authGeneration = useConnection((s) => s.authGeneration);
  const client = useMemo(() => (api ? createDesktopGuardianTipsClient(api.forRuntime(runtimeSlot)) : null), [api, runtimeSlot]);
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
        <SetupTipsSwitch
          className="no-drag focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          checkedColor="var(--accent)"
          uncheckedColor="var(--border-subtle)"
          aria-label={GUARDIAN_TIPS_COPY.label}
          aria-describedby={descriptionId}
          checked={model.enabled}
          disabled={model.phase !== "ready" || model.pending}
          onCheckedChange={model.setEnabled}
        />
      </div>
      {model.error ? <p role="alert" className="text-sm" style={{ color: "var(--danger-text)" }}>{model.error}</p> : null}
    </Card>
  );
}
