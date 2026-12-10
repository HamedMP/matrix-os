import { useState } from "react";
import { X } from "lucide-react";
import type { BrainNotedChip } from "@matrix-os/contracts/brain";

/** "Noted" chips (C2): tap a chip to correct it, × removes it. Each change is one revision-checked write. */
export function NotedChips({ noted, disabled, review, onChange }: { noted: readonly BrainNotedChip[]; disabled: boolean; review?: boolean; onChange(next: BrainNotedChip[]): void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  if (noted.length === 0) return null;
  const save = (chip: BrainNotedChip) => {
    const label = draft.trim().slice(0, 80);
    setEditing(null);
    if (!label || label === chip.label) return;
    onChange(noted.map((entry) => (entry.id === chip.id ? { ...entry, label } : entry)));
  };
  return (
    <div className={review ? "her-noted her-noted--review" : "her-noted"} aria-label="Noted">
      {!review && <span className="her-noted__label">Noted:</span>}
      {noted.map((chip) => (
        <span key={chip.id} className="her-chip">
          {editing === chip.id ? (
            <input
              className="her-chip__input" value={draft} autoFocus aria-label={`Correct ${chip.label}`}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => save(chip)}
              onKeyDown={(event) => { if (event.key === "Enter") save(chip); if (event.key === "Escape") setEditing(null); }}
            />
          ) : (
            <button type="button" className="her-chip__text" disabled={disabled} onClick={() => { setEditing(chip.id); setDraft(chip.label); }}>
              {chip.label}{chip.detail ? <span className="her-chip__detail"> {chip.detail}</span> : null}
            </button>
          )}
          <button type="button" className="her-chip__remove" aria-label={`Remove ${chip.label}`} disabled={disabled}
            onClick={() => onChange(noted.filter((entry) => entry.id !== chip.id))}>
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      ))}
    </div>
  );
}
