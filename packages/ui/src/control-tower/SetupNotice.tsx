"use client";

import { Wrench } from "lucide-react";
import { factoryErrorCopy, type FactoryErrorCode } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";

const SETUP_STEPS: Partial<Record<FactoryErrorCode, readonly string[]>> = {
  factory_unavailable: [
    "Open Control Tower on your main computer; the factory runs there.",
    "Make sure the platform factory settings are configured for your account.",
    "Describe your factory in Chat to write its first factory file.",
  ],
  not_primary_computer: ["Switch to your main computer to manage the factory."],
};

/** Shown when the coordinator is not available: fixed copy for the code plus the next steps. */
export function SetupNotice({ code, onOpenChat }: { code: FactoryErrorCode; onOpenChat?(prompt: string): void }) {
  const steps = SETUP_STEPS[code] ?? [];
  return <div role="status" className="ct-empty" data-slot="control-tower-setup">
    <div className="ct-empty__icon" aria-hidden><Wrench size={20} /></div>
    <p className="ct-empty__title">{factoryErrorCopy(code)}</p>
    {steps.length ? <ol className="ct-section" style={{ gap: 6, maxWidth: 420, textAlign: "left", marginTop: 4 }}>
      {steps.map((step, index) => <li key={step} style={{ display: "flex", gap: 10 }} className="ct-quiet">
        <span className="ct-step__mark" aria-hidden>{index + 1}</span>{step}
      </li>)}
    </ol> : null}
    {code === "factory_unavailable" && onOpenChat
      ? <div className="ct-empty__actions"><Button onClick={() => onOpenChat("Set up a software factory for my project.")}>Open Chat</Button></div> : null}
  </div>;
}
