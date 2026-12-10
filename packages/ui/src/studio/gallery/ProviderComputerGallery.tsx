import { useState } from "react";
import { ComputerLoginCard, ComputerSwitcher, type SettingsComputerChoice } from "../../agents-providers/StudioComputerContext.js";
import { StudioRoutesTable } from "../../agents-providers/StudioRoutesTable.js";

const COMPUTERS: SettingsComputerChoice[] = [
  { id: "mac", label: "This computer", kind: "local" }, { id: "main", label: "Main computer", kind: "matrix" }, { id: "build", label: "build-server", kind: "server" },
];

/** Figma 93.6 `3511:248548` fixture: the switcher, the per-computer table and This computer's own settings. */
export function ProviderComputerGallery() {
  const [selected, setSelected] = useState("mac");
  const [home, setHome] = useState(true);
  const [reach, setReach] = useState(true);
  const label = COMPUTERS.find((computer) => computer.id === selected)?.label ?? "This computer";
  return (
    <section aria-label="93.6 Agents & providers per computer" className="mx-settings-main" style={{ maxWidth: 1132 }}>
      <div className="mx-settings-scroll"><div className="mx-settings-column matrix-agents-providers">
        <ComputerSwitcher computers={COMPUTERS} selectedId={selected} onSelect={setSelected} />
        <StudioRoutesTable rows={[
          { id: "claude", harness: "claude", name: "Claude", status: "Ready", loginHere: "Signed in here · Max", model: "Opus 5", modelProvider: "High", accent: "none", expanded: false },
          { id: "codex", harness: "codex", name: "Codex", status: "Ready", loginHere: "Signed in here", model: "GPT-5.5", modelProvider: "OpenAI", accent: "none", expanded: false },
          { id: "pi", harness: "pi", name: "Pi", status: "Ready", loginHere: "Token shared", model: "DeepSeek V4.1 Flash", modelProvider: "Matrix AI", accent: "none", expanded: false },
          { id: "opencode", harness: "opencode", name: "OpenCode", status: "Not connected", loginHere: "Not signed in", signIn: true, onToggle: () => {}, accent: "none", expanded: false },
        ]} />
        <ComputerLoginCard computerLabel={label} homeFolder={{ checked: home, onCheckedChange: setHome }} reach={{ checked: reach, onCheckedChange: setReach }} />
      </div></div>
    </section>
  );
}
