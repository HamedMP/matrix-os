import { useEffect, useMemo, useState } from "react";
import { FolderOpen } from "lucide-react";
import { brainErrorCopy, type BrainIndexState, type BrainStatus } from "@matrix-os/contracts/brain";
import type { BrainClient } from "./brain-client.js";
import { BrainPauseStore, useBrainPause } from "./brain-pause.js";
import { PausedBanner, PauseButton } from "./PauseControl.js";
import { PrivacyView } from "./PrivacyView.js";
import { SourcesPanel } from "./sources/SourcesPanel.js";
import "./brain.css";

export interface BrainSettingsPanelProps {
  client: BrainClient;
}

type Load = { status: "loading" } | { status: "error"; code: unknown } | { status: "ready"; brain: BrainStatus; index: BrainIndexState };

function indexLine(index: BrainIndexState): string {
  if (index.mode === "off") return "Not indexed yet";
  const mode = index.mode === "polling" ? " · checking for changes every 5 s (watch limit reached)" : "";
  return `${index.indexed.toLocaleString()} indexed${index.limitReached ? " · index limit reached" : ""}${mode}`;
}

/**
 * Settings → Brain (spec S-1/S-3/S-5; interfaces.md `BrainSettingsPanel`, mounted by WS-15). Sources
 * with what Matrix reads (the vault, then Gmail and Calendar with consent and Forget, 7B-L1), Pause,
 * and the privacy facts. Without personal sources (flag off) only the vault is listed.
 */
export function BrainSettingsPanel({ client }: BrainSettingsPanelProps) {
  const pauseStore = useMemo(() => new BrainPauseStore(client), [client]);
  const pause = useBrainPause(pauseStore);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  useEffect(() => {
    let cancelled = false;
    void pauseStore.load();
    Promise.all([client.status(), client.index()])
      .then(([brain, index]) => { if (!cancelled) setLoad({ status: "ready", brain, index }); })
      .catch((error: unknown) => { if (!cancelled) setLoad({ status: "error", code: (error as { code?: unknown } | null)?.code }); });
    return () => { cancelled = true; };
  }, [client, pauseStore]);
  const loadFacts = useMemo(() => () => client.privacy(), [client]);

  return (
    <div className="mxb-root mxb-settings" aria-label="Brain settings">
      <header className="mxb-header">
        <span className="mxb-header__title">Brain</span>
        <span className="mxb-note__spacer" />
        <PauseButton state={pause} onToggle={() => void pauseStore.toggle()} />
      </header>
      <PausedBanner state={pause} onResume={() => void pauseStore.toggle()} onDismissError={() => pauseStore.dismissError()} />
      <section className="mxb-settings__section" aria-label="Sources">
        <h3 className="mxb-sidebar__label">Sources</h3>
        {load.status === "loading" && <div aria-busy="true" />}
        {load.status === "error" && <p className="mxb-privacy__error" role="alert">{brainErrorCopy(load.code)}</p>}
        {load.status === "ready" && (
          <ul className="mxb-settings__sources">
            <li className="mxb-settings__source">
              <FolderOpen size={16} aria-hidden="true" />
              <span className="mxb-settings__source-main">
                <span className="mxb-settings__source-name">Vault · {load.brain.vaultPath} on {load.brain.computerName}</span>
                <span className="mxb-settings__source-meta">
                  Matrix reads your Markdown notes · {load.brain.noteCount.toLocaleString()} {load.brain.noteCount === 1 ? "note" : "notes"} · {indexLine(load.index)}
                </span>
              </span>
            </li>
          </ul>
        )}
        {client.sources && <SourcesPanel client={client.sources} onPause={pause.settings && !pause.settings.paused ? () => void pauseStore.toggle() : undefined} />}
      </section>
      <PrivacyView loadFacts={loadFacts} />
    </div>
  );
}
