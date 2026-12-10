import { Plus } from "lucide-react";
import { TerminalAgentChooserMenu, type TerminalChooserAgent } from "../shell/TerminalAgentChooser.js";

const AGENTS: readonly TerminalChooserAgent[] = [
  { id: "claude", label: "Claude", state: "installed" },
  { id: "codex", label: "Codex", state: "installed" },
  { id: "opencode", label: "OpenCode", state: "installed" },
  { id: "pi", label: "Pi", state: "installed" },
  { id: "hermes", label: "Hermes", state: "installed" },
  { id: "antigravity", label: "Antigravity", state: "missing", installable: true, installNote: "official installer, about 40 s" },
];

const noop = () => undefined;

/**
 * Figma 25.1 Terminal + menu (3127:74396), open: synthetic facts for Main computer with Antigravity missing. Fixture
 * only: nothing starts or installs from here.
 */
export function TerminalChooserGallery() {
  return (
    <section aria-label="25.1 Terminal + menu" className="st-gallery-board" style={{ position: "relative", minHeight: 500 }}>
      <h3>25.1 Terminal + menu</h3>
      <TerminalAgentChooserMenu defaultOpen
        trigger={<button type="button" className="st-icon-btn" aria-label="New terminal on Main computer"><Plus aria-hidden strokeWidth={1.75} /></button>}
        computer={{ id: "computer:primary", name: "Main computer", kind: "matrix", connection: "connected" }}
        agents={AGENTS} shellShortcut="Mod+T" onShell={noop} onStart={noop} onInstall={noop} onManage={noop} />
    </section>
  );
}
