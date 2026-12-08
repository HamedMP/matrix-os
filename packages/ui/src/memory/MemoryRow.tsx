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
      <div className="min-w-0 flex-1">
        {editing ? (
          <div className="flex flex-col gap-2">
            <textarea aria-label="Edit memory" value={draft} onChange={(event) => setDraft(event.target.value)} rows={2} maxLength={4096}
              className="w-full rounded-md border bg-transparent px-2 py-1 text-sm" style={{ borderColor: "var(--border-default)" }}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); save(); } if (event.key === "Escape") setDraft(null); }} />
            <p className="text-xs" style={{ color: "var(--text-tertiary)" }}>{MEMORY_COPY.editNote}</p>
            <div className="flex gap-2">
              <Button onClick={save}>Save</Button>
              <Button variant="secondary" onClick={() => setDraft(null)}>Cancel</Button>
            </div>
          </div>
        ) : (
          <p className="text-sm" style={{ color: "var(--text-primary)" }}>{conflictMine ?? item.content}</p>
        )}
        {conflictMine !== undefined ? (
          <div role="alert" className="mt-1 flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--warning, var(--text-secondary))" }}>
            <span>{MEMORY_COPY.conflict}</span>
            <button type="button" className="underline" onClick={() => onResolveConflict("mine")}>Keep mine</button>
            <button type="button" className="underline" onClick={() => onResolveConflict("theirs")}>Use theirs</button>
          </div>
        ) : null}
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
          <span>{memorySourceLine(item)}</span>
          <span className="rounded-full border px-2 py-0.5" style={{ borderColor: "var(--border-default)" }}>{memoryScopeLabel(item)}</span>
        </div>
      </div>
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
