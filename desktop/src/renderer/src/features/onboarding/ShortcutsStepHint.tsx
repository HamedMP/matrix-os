import type { CSSProperties } from "react";
import type { GettingStartedColors } from "@matrix-os/ui";
import { SHORTCUT_ACTIONS } from "@matrix-os/contracts/keyboard-shortcuts";
import { KeyChip, spokenBinding } from "@matrix-os/ui/shortcuts";
import "@matrix-os/ui/shortcuts.css";
import { useShortcuts } from "../../stores/shortcuts";
import { SHORTCUTS_STEP_ACTIONS } from "./shortcuts-step";

/** The keyboard shortcuts step's help: a few shortcuts by their current keys, and where to change them. */
export function ShortcutsStepHint({ colors }: { colors: GettingStartedColors }) {
  const snapshot = useShortcuts((state) => state.snapshot);
  const shown = snapshot
    ? SHORTCUTS_STEP_ACTIONS.flatMap((id) => {
      const binding = snapshot.effective[id]?.[0];
      const label = SHORTCUT_ACTIONS.find((action) => action.id === id)?.label;
      return binding && label ? [{ id, binding, label }] : [];
    })
    : [];
  return (
    <span className="mt-1 flex flex-col gap-1" style={{
      "--mxs-sunken": colors.surface, "--mxs-border-strong": colors.border, "--mxs-text": colors.text,
    } as CSSProperties}>
      {snapshot && shown.map(({ id, binding, label }) => (
        <span key={id} className="flex min-w-0 items-center gap-1.5">
          <KeyChip compact binding={binding} platform={snapshot.platform} label={spokenBinding(binding, snapshot.platform)} />
          <span className="truncate" style={{ color: colors.subtleText, fontSize: 10 }}>{label}</span>
        </span>
      ))}
      <span className="block truncate" style={{ color: colors.subtleText, fontSize: 10 }}>Change them in Settings</span>
    </span>
  );
}
