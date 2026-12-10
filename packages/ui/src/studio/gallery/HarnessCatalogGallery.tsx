import { HarnessCatalogTable, type HarnessCatalogRow } from "../../agents-providers/HarnessCatalogTable.js";

/** Figma 93.7 `3512:248904` fixture: the live page waits on WS-15's per-computer installation projection. */
const ROWS: HarnessCatalogRow[] = [
  { id: "claude", name: "Claude", mark: { harness: "claude" }, discovery: { state: "found", version: "2.1.4", pathLabel: "~/.local/bin" }, models: { state: "live", count: 6 }, status: "Ready" },
  { id: "codex", name: "Codex", mark: { harness: "codex" }, discovery: { state: "found", version: "0.68", pathLabel: "/opt/homebrew/bin" }, models: { state: "live", count: 9 }, status: "Ready" },
  { id: "opencode", name: "OpenCode", mark: { harness: "opencode" }, discovery: { state: "found", version: "1.0.2", pathLabel: "~/.opencode/bin" }, models: { state: "live", count: 41 }, status: "Ready" },
  { id: "pi", name: "Pi", mark: { harness: "pi" }, discovery: { state: "found", version: "0.9.1", pathLabel: "npm global" }, models: { state: "live", count: 23 }, status: "Ready" },
  { id: "antigravity", name: "Antigravity", mark: { agent: "antigravity" }, discovery: { state: "found", version: "1.11", pathLabel: "/usr/local/bin" }, models: { state: "live", count: 5 }, status: "Ready" },
  { id: "cursor", name: "Cursor", mark: { letter: "C" }, discovery: { state: "found", version: "1.7", pathLabel: "/usr/local/bin" }, models: { state: "live", count: 12 }, status: "Sign in" },
  { id: "kiro", name: "Kiro", mark: { letter: "K" }, discovery: { state: "not_found_on_path" }, models: { state: "unknown" }, status: "Not found" },
  { id: "fx", name: "Fx", mark: { letter: "F" }, discovery: { state: "found", version: "0.4", pathLabel: "~/bin" }, models: { state: "discovering" }, status: "Discovering" },
  { id: "muse", name: "Muse", mark: { letter: "M" }, discovery: { state: "not_found_on_path" }, models: { state: "unknown" }, status: "Not found" },
  { id: "acp", name: "ACP agents", mark: { letter: "A" }, discovery: { state: "found", version: "2 found", pathLabel: "gemini, goose" }, models: { state: "live", count: 7 }, status: "Ready" },
];

export function HarnessCatalogGallery() {
  return (
    <section aria-label="93.7 Harnesses catalog" className="mx-settings-main" style={{ maxWidth: 1132 }}>
      <div className="mx-settings-scroll">
        <div className="mx-settings-column">
          <HarnessCatalogTable rows={ROWS} onSetPath={() => {}} onRefresh={() => {}} />
        </div>
      </div>
    </section>
  );
}
