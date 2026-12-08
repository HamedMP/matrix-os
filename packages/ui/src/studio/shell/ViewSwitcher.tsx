import { CLIENT_VIEW_MODE_LABELS, CLIENT_VIEW_MODE_SHORTCUTS, CLIENT_VIEW_MODES, type ClientViewMode } from "@matrix-os/contracts/studio";
import { formatShortcut } from "../primitives/primitive-model.js";

export interface ViewSwitcherProps {
  value: ClientViewMode;
  onChange: (mode: ClientViewMode) => void;
  /** Hide a mode the host cannot show (Studio while its flags are off). */
  available?: (mode: ClientViewMode) => boolean;
}

/** Figma 8.4 View switcher `3064:19635`: Desktop, Canvas, Studio; ⌃⌘1–3 switch directly (R14). */
export function ViewSwitcher({ value, onChange, available = () => true }: ViewSwitcherProps) {
  const modes = CLIENT_VIEW_MODES.filter(available);
  return (
    <div className="st-view-switcher" role="radiogroup" aria-label="View">
      {modes.map((mode) => (
        <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={mode === value}
          className="st-view-switcher-item"
          title={`${CLIENT_VIEW_MODE_LABELS[mode]} (${formatShortcut(CLIENT_VIEW_MODE_SHORTCUTS[mode])})`}
          onClick={() => onChange(mode)}
        >
          {CLIENT_VIEW_MODE_LABELS[mode]}
        </button>
      ))}
    </div>
  );
}
