import { useState } from "react";
import { Delete02Icon, PencilEdit01Icon, PinIcon, PinOffIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { memoryScopeLabel, memorySourceLine, type MemoryItem } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { MEMORY_COPY } from "./memory-copy.js";

/** Row action: the shared ghost icon Button, sized to the row (28 px). */
function IconButton({ label, icon, onClick }: { label: string; icon: typeof PinIcon; onClick(): void }) {
  return (
    <Button type="button" variant="ghost" size="icon" aria-label={label} title={label} onClick={onClick}
      style={{ width: 28, height: 28, padding: 0, color: "var(--text-secondary)" }}>
      <HugeiconsIcon icon={icon} size={15} strokeWidth={1.8} aria-hidden="true" />
    </Button>
  );
}

/** One L12.1 row: content, source and date, scope chip; Edit, Pin and Forget on hover or focus. */
export function MemoryRow({ item, conflictMine, retryDraft, retryAttempt, onEdit, onTogglePin, onForget, onResolveConflict }: {
  item: MemoryItem;
  conflictMine?: string;
  /** Text from a save that failed; the row opens in edit with it so the owner can retry. */
  retryDraft?: string;
  /** Counts failed saves, so each new failure reopens the editor even with the same text. */
  retryAttempt?: number;
  onEdit(item: MemoryItem, content: string): void;
  onTogglePin(item: MemoryItem): void;
  onForget(item: MemoryItem): void;
  onResolveConflict(choice: "mine" | "theirs"): void;
}) {
  const [draft, setDraft] = useState<string | null>(retryDraft ?? null);
  const [seenAttempt, setSeenAttempt] = useState(retryAttempt);
  if (retryAttempt !== seenAttempt) {
    // A save failed: reopen its text, unless the owner is already typing a newer edit in this row.
    setSeenAttempt(retryAttempt);
    if (retryDraft !== undefined && draft === null) setDraft(retryDraft);
  }
  const editing = draft !== null;
  const save = () => {
    const next = draft?.trim();
    setDraft(null);
    if (next && (next !== item.content || retryDraft !== undefined)) onEdit(item, next);
  };
  return (
    <li className="group/memrow flex gap-3 border-b px-3 py-3" style={{ borderColor: "var(--border-default)" }} data-testid="memory-row">
      {/* L12.1: pinned rows lead with a pin, the rest with a small dot. */}
      <span className="mt-1 flex w-4 shrink-0 justify-center" aria-hidden="true" style={{ color: "var(--text-tertiary)" }}>
        {item.pinned ? <HugeiconsIcon icon={PinIcon} size={14} strokeWidth={1.8} style={{ color: "var(--success, var(--text-secondary))" }} />
          : <span className="mt-1 size-1.5 rounded-full border" style={{ borderColor: "currentColor" }} />}
      </span>
      <div className="min-w-0 flex-1">
        {editing ? (
          <div className="flex flex-col gap-2">
            <textarea aria-label="Edit memory" value={draft} onChange={(event) => setDraft(event.target.value)} rows={1} maxLength={4096}
              className="field-sizing-content w-full rounded-md border bg-transparent px-2 py-1 text-sm" style={{ borderColor: "var(--border-default)" }}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); save(); } if (event.key === "Escape") setDraft(null); }} />
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={save}>Save</Button>
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
              <p className="ml-auto text-xs" style={{ color: "var(--text-tertiary)" }}>{MEMORY_COPY.editNote}</p>
            </div>
          </div>
        ) : (
          <p className="text-sm" style={{ color: "var(--text-primary)" }}>{conflictMine ?? item.content}</p>
        )}
        {conflictMine !== undefined ? (
          <div role="alert" className="mt-1 flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--studio-tint-text-needs-you, var(--warning-text, var(--text-secondary)))" }}>
            <span>{MEMORY_COPY.conflict}</span>
            <button type="button" className="underline" onClick={() => onResolveConflict("mine")}>Keep mine</button>
            <button type="button" className="underline" onClick={() => onResolveConflict("theirs")}>Use theirs</button>
          </div>
        ) : null}
        {editing ? null : <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>{memorySourceLine(item)}</p>}
      </div>
      <span className="mt-1 h-fit shrink-0 rounded px-1.5 py-0.5 text-xs" style={{ background: "var(--surface-hover, var(--bg-hover))", color: "var(--text-secondary)" }}>
        {memoryScopeLabel(item)}
      </span>
      {editing ? null : (
        <div className="flex items-start gap-0.5 opacity-0 transition-opacity group-hover/memrow:opacity-100 group-focus-within/memrow:opacity-100 motion-reduce:transition-none">
          <IconButton label="Edit" icon={PencilEdit01Icon} onClick={() => setDraft(item.content)} />
          <IconButton label={item.pinned ? "Unpin" : "Pin"} icon={item.pinned ? PinOffIcon : PinIcon} onClick={() => onTogglePin(item)} />
          <IconButton label="Forget" icon={Delete02Icon} onClick={() => onForget(item)} />
        </div>
      )}
    </li>
  );
}
