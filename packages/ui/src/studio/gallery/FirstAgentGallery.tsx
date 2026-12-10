import { FirstAgentPrompt, type FirstAgentOption } from "../shell/FirstAgentPrompt.js";

const AGENTS: readonly FirstAgentOption[] = [
  { id: "claude", label: "Claude Code", installed: true },
  { id: "codex", label: "Codex", installed: false },
  { id: "opencode", label: "OpenCode", installed: false },
  { id: "pi", label: "Pi", installed: false },
];

/** Figma L3.1 First terminal · start your first agent (3183:122875). Fixture: buttons do nothing here. */
export function FirstAgentGallery() {
  return (
    <section aria-label="L3.1 First agent" className="st-gallery-board" style={{ position: "relative", minHeight: 420 }}>
      <h3>L3.1 Start your first agent</h3>
      <FirstAgentPrompt computerLabel="This computer" description="Runs free on this computer. Sign in for cloud sync." agents={AGENTS}
        onStart={() => undefined} onInstall={() => undefined} onDismiss={() => undefined} />
    </section>
  );
}
