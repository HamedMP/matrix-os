import { useCallback, useEffect, useState } from "react";
import type { ImportedTheme } from "@matrix-os/terminal-themes";
import { FirstRunTerminalLook } from "@matrix-os/ui/terminal-appearance";
import "@matrix-os/ui/terminal-appearance.css";
import { invoke } from "../../lib/operator";
import type { useFirstTerminalLook } from "./use-first-terminal-look";

export function FirstTerminalLookStep({ look, onSkip }: { look: ReturnType<typeof useFirstTerminalLook>; onSkip(): void }) {
  const [detected, setDetected] = useState<ImportedTheme[]>([]);
  useEffect(() => {
    let active = true;
    void invoke("terminal-look:detect-ghostty", {}).then(({ themes }) => {
      if (active) setDetected(themes);
    }, (error: unknown) => {
      console.warn("[first-run] Ghostty themes unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { active = false; };
  }, []);
  const focusLook = useCallback((element: HTMLDivElement | null) => {
    element?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus();
  }, []);
  return (
    <div ref={focusLook} className="absolute inset-x-4 bottom-4 z-10 max-h-full overflow-auto"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onSkip();
      }}>
      <FirstRunTerminalLook initialThemeId="matrix-night" initialFollowAppTheme
        detected={detected.length ? [{ app: "ghostty", label: "Ghostty", count: detected.length }] : []}
        importedThemes={look.importedThemes} importedCount={look.importedThemes.length}
        onImport={() => { void look.importGhostty(detected).then((saved) => { if (saved) setDetected([]); }); }}
        onContinue={(selection) => { void look.save(selection); }}
        onSkip={onSkip} />
      {look.savingError && <p className="st-notice" role="alert">Couldn't save the terminal look. Try again.</p>}
    </div>
  );
}
