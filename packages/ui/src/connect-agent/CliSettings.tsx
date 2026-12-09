"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

export const CLI_INSTALL_COMMAND = "npm i -g @finnaai/matrix";
export const CLI_RUN_COMMAND = "matrix run -it -- claude";

export interface CliBehaviour {
  openLinksInStudio: boolean;
  shellIntegration: boolean;
  profileLabel: string;
  onToggleOpenLinks(next: boolean): void;
  onToggleShellIntegration(next: boolean): void;
  onChooseProfile(): void;
}

export interface CliSettingsProps {
  /** From a local `matrix --version` probe; only Electron Desktop can run one (spec 2773 C7). */
  installedVersion?: string | null;
  /** Per-device behaviour; left out where nothing on this device acts on it (Web). */
  behaviour?: CliBehaviour;
  copy?(text: string): Promise<void>;
}

const PRIMARY = "var(--text-primary, var(--foreground, #171717))";
const SECONDARY = "var(--text-secondary, var(--muted-foreground, #737373))";
const LINE = "var(--border-default, #e5e5e5)";

function CommandRow({ command, copy }: { command: string; copy?: CliSettingsProps["copy"] }) {
  const [copied, setCopied] = useState(false);
  async function onCopy() {
    try {
      await (copy ?? ((text: string) => navigator.clipboard.writeText(text)))(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 2_000);
    } catch (error: unknown) {
      console.warn("[cli-settings] copy failed", error instanceof Error ? error.name : "UnknownError");
    }
  }
  return (
    <div className="flex items-center justify-between rounded-md border px-3 py-2" style={{ borderColor: LINE }}>
      <code className="text-[12px]" style={{ color: PRIMARY }}>{command}</code>
      <button type="button" aria-label={`Copy ${command}`} onClick={() => { void onCopy(); }} style={{ color: SECONDARY }}>
        {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      </button>
    </div>
  );
}

function Toggle({ label, detail, checked, onChange }: { label: string; detail?: string; checked: boolean; onChange(next: boolean): void }) {
  return (
    <div className="flex items-center justify-between px-3 py-2.5">
      <div>
        <div className="text-[13px]" style={{ color: PRIMARY }}>{label}</div>
        {detail ? <div className="text-[12px]" style={{ color: SECONDARY }}>{detail}</div> : null}
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
        className="relative h-[18px] w-8 rounded-full" style={{ background: checked ? PRIMARY : "rgba(127,127,127,0.35)" }}>
        <span className="absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-transform motion-reduce:transition-none"
          style={{ transform: `translateX(${checked ? 16 : 2}px)` }} />
      </button>
    </div>
  );
}

/** Settings · CLI (3g.10, spec 2773 C7). */
export function CliSettings({ installedVersion, behaviour, copy }: CliSettingsProps) {
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2 rounded-lg border p-4" style={{ borderColor: LINE }}>
        <div className="flex items-center gap-2">
          <h3 className="text-[14px] font-semibold" style={{ color: PRIMARY }}>matrix CLI</h3>
          {installedVersion ? <span className="rounded px-1.5 text-[11px]" style={{ background: "rgba(22,163,74,0.12)", color: "#16a34a" }}>Installed {installedVersion}</span> : null}
        </div>
        <p className="text-[12px]" style={{ color: SECONDARY }}>Run agents and open terminals on any computer from your own terminal.</p>
        <CommandRow command={CLI_INSTALL_COMMAND} {...(copy ? { copy } : {})} />
        <CommandRow command={CLI_RUN_COMMAND} {...(copy ? { copy } : {})} />
      </section>
      {behaviour ? (
        <section>
          <h3 className="mb-2 text-[14px] font-semibold" style={{ color: PRIMARY }}>Behaviour</h3>
          <div className="divide-y rounded-lg border" style={{ borderColor: LINE }}>
            <Toggle label="Open links from the CLI in Studio" checked={behaviour.openLinksInStudio} onChange={behaviour.onToggleOpenLinks} />
            <Toggle label="Shell integration" detail="Adds status and cwd reporting to zsh and bash." checked={behaviour.shellIntegration} onChange={behaviour.onToggleShellIntegration} />
            <button type="button" onClick={behaviour.onChooseProfile} className="flex w-full items-center justify-between px-3 py-2.5 text-left text-[13px]" style={{ color: PRIMARY }}>
              Signed-in profile <span style={{ color: SECONDARY }}>{behaviour.profileLabel} ›</span>
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
