"use client";

import { Wrench } from "lucide-react";
import { factoryErrorCopy, type FactoryErrorCode } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { tone } from "./style.js";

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
  return <div role="status" className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-14 text-center" data-slot="control-tower-setup">
    <div className="grid size-11 place-items-center rounded-2xl" style={{ ...tone.secondary, background: "var(--bg-hover, var(--muted))" }} aria-hidden><Wrench size={20} /></div>
    <p className="text-[15px] font-semibold" style={tone.primary}>{factoryErrorCopy(code)}</p>
    {steps.length ? <ol className="max-w-[400px] list-decimal pl-5 text-left text-[13px]" style={tone.secondary}>
      {steps.map((step) => <li key={step}>{step}</li>)}
    </ol> : null}
    {code === "factory_unavailable" && onOpenChat
      ? <Button size="sm" className="mt-2" onClick={() => onOpenChat("Set up a software factory for my project.")}>Open Chat</Button> : null}
  </div>;
}
