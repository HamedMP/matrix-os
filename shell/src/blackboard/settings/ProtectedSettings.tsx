"use client";

/**
 * The protected part of Settings (spec 2797 → Protected core), drawn by the
 * host above every view: account, security, billing, AI providers and keys,
 * and recovery, each embedding the shell's own Settings section. "All
 * settings" opens today's Settings for what is not yet part of the view.
 * Billing is left out on self-hosted runtimes, as in today's Settings.
 */
import { useState, type KeyboardEvent } from "react";
import { Settings } from "@/components/Settings";
import { AgentSection } from "@/components/settings/sections/AgentSection";
import { BillingSection } from "@/components/settings/sections/BillingSection";
import { SecuritySection } from "@/components/settings/sections/SecuritySection";
import { UserButton } from "@/components/UserButton";
import { XIcon } from "@/lib/hugeicons";
import { isSelfHostedRuntime } from "@/lib/self-host-mode";
import { safeModeShortcutLabel } from "../host/safe-mode";
import { useSafeMode } from "../host/SafeMode";
import { PROTECTED_SETTINGS, type ProtectedSettingId } from "./protected";
import { SETTINGS_CSS, SETTINGS_STYLE_ID } from "./styles";

function Recovery() {
  const safe = useSafeMode((state) => state.active);
  const toggle = useSafeMode((state) => state.toggle);
  return (
    <div className="bb-settings-recovery">
      <p>{`Safe mode shows your space with the Matrix theme and composer, without blocks you made. Shortcut: ${safeModeShortcutLabel()}.`}</p>
      <p>Every change is kept. Open Versions from the system button to go back to an earlier one.</p>
      <button type="button" className="bb-settings-link" aria-pressed={safe} onClick={toggle}>{safe ? "Leave safe mode" : "Turn on safe mode"}</button>
    </div>
  );
}

function Section({ id }: { id: ProtectedSettingId }) {
  if (id === "account") return <UserButton variant="settings" />;
  if (id === "security") return <SecuritySection />;
  if (id === "billing") return <BillingSection />;
  if (id === "agents-providers") return <AgentSection automaticCreditRefreshEnabled />;
  return <Recovery />;
}

export function ProtectedSettings() {
  const [open, setOpen] = useState<ProtectedSettingId | null>(null);
  const [all, setAll] = useState(false);
  const sections = PROTECTED_SETTINGS.filter((section) => section.id !== "billing" || !isSelfHostedRuntime());
  const current = sections.find((section) => section.id === open);
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    setOpen(null);
  };
  return (
    <>
      <style href={SETTINGS_STYLE_ID} precedence="medium">{SETTINGS_CSS}</style>
      <nav aria-label="Account and security" className="bb-settings-nav" data-host-surface="settings">
        <h2>Settings</h2>
        <ul>
          {sections.map((section) => (
            <li key={section.id}>
              <button type="button" className="bb-settings-link" aria-pressed={open === section.id} onClick={() => setOpen(open === section.id ? null : section.id)}>
                {section.label}
              </button>
            </li>
          ))}
        </ul>
        <button type="button" className="bb-settings-link" data-quiet="" onClick={() => setAll(true)}>All settings</button>
      </nav>
      {current ? (
        // A native dialog shown in place (not in the top layer), so it stays inside the host layer.
        <dialog open aria-label={current.label} className="bb-settings-sheet" data-host-surface="settings" onKeyDown={closeOnEscape}>
          <header className="bb-settings-sheet-head">
            <h2>{current.label}</h2>
            <button type="button" className="bb-icon-button" aria-label={`Close ${current.label}`} onClick={() => setOpen(null)}>
              <XIcon size={16} aria-hidden />
            </button>
          </header>
          <Section id={current.id} />
        </dialog>
      ) : null}
      {all ? <Settings open onOpenChange={setAll} /> : null}
    </>
  );
}
