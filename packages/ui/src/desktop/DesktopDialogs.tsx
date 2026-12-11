"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { DialogFooter } from "../DialogFooter";
import { DialogTitle } from "../DialogTitle";
import { Input } from "../Input";
import type { DesktopUndo } from "./use-desktop-preferences-menu";

export interface DesktopItemInfo {
  name: string;
  kind: string;
  computer: string;
  path: string;
  size?: string;
  addedAt?: string;
  openedAt?: string;
  /** WS-11 sharing summary; omitted until it exists. */
  sharing?: string;
}

function formatDate(value: string | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** D-11 Get info: kind, computer and path, size, the added and opened dates, and sharing. */
export function GetInfoDialog({ info, onClose }: { info: DesktopItemInfo | null; onClose: () => void }) {
  const rows: Array<[string, string]> = info ? [
    ["Kind", info.kind],
    ["Computer", info.computer],
    ["Path", info.path],
    ...(info.size ? [["Size", info.size] as [string, string]] : []),
    ["Added", formatDate(info.addedAt)],
    ["Opened", info.openedAt ? formatDate(info.openedAt) : "Never"],
    ...(info.sharing ? [["Sharing", info.sharing] as [string, string]] : []),
  ] : [];
  return (
    <Dialog open={info !== null} onClose={onClose} aria-label={info ? `${info.name} info` : "Info"}>
      {info ? (
        <div data-desktop-get-info>
          <DialogTitle>{info.name}</DialogTitle>
          <dl className="mt-3 grid grid-cols-[88px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
            {rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="opacity-60">{label}</dt>
                <dd className="min-w-0 break-all">{value}</dd>
              </div>
            ))}
          </dl>
          <DialogFooter>
            <Button variant="secondary" onClick={onClose}>Done</Button>
          </DialogFooter>
        </div>
      ) : null}
    </Dialog>
  );
}

const MAX_APP_NAME = 64;

/** Rename an app shown on the Desktop. The new name is saved only when the server confirms it. */
export function RenameDialog({
  currentName,
  open,
  onClose,
  onRename,
}: {
  currentName: string;
  open: boolean;
  onClose: () => void;
  onRename: (name: string) => Promise<boolean>;
}) {
  const [name, setName] = useState(currentName);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const inputId = useId();
  useEffect(() => {
    if (!open) return;
    setName(currentName);
    setFailed(false);
  }, [currentName, open]);
  const trimmed = name.trim();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || trimmed === currentName || saving) return;
    setSaving(true);
    setFailed(false);
    const saved = await onRename(trimmed);
    setSaving(false);
    if (saved) onClose();
    else setFailed(true);
  };
  return (
    <Dialog open={open} onClose={onClose} aria-label={`Rename ${currentName}`}>
      <form onSubmit={(event) => void submit(event)} data-desktop-rename>
        <DialogTitle>Rename {currentName}</DialogTitle>
        <Input
          id={inputId}
          className="mt-3"
          value={name}
          maxLength={MAX_APP_NAME}
          aria-label="New name"
          onChange={(event) => setName(event.target.value)}
          error={failed ? "The app couldn't be renamed. Try again." : undefined}
        />
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!trimmed || trimmed === currentName || saving}>{saving ? "Renaming…" : "Rename"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

// swarm-stub: Toast with Undo from WS-3 (packages/ui/src/studio). Same contract: message + Undo for 5 s.
/** Each toast slot sits this far above the previous one, so two Undo toasts never cover each other. */
const TOAST_SLOT_PX = 52;

export function DesktopUndoToast({ pending, onDismiss, zIndex = 1000, slot = 0 }: { pending: DesktopUndo | null; onDismiss: () => void; zIndex?: number; slot?: number }) {
  if (!pending) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-desktop-undo-toast
      data-toast-slot={slot}
      className="pointer-events-auto fixed left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-lg border px-3 py-2 text-[13px] shadow-lg"
      style={{
        bottom: 96 + slot * TOAST_SLOT_PX,
        zIndex,
        background: "var(--bg-overlay, var(--bg-surface, var(--popover)))",
        color: "var(--text-primary, var(--popover-foreground))",
        borderColor: "var(--border-default, var(--border-subtle, var(--border)))",
      }}
    >
      <span>{pending.message}</span>
      {pending.undo ? <button type="button" className="font-medium underline-offset-2 hover:underline" onClick={pending.undo}>Undo</button> : null}
      <button type="button" aria-label="Dismiss" className="opacity-60 hover:opacity-100" onClick={onDismiss}>×</button>
    </div>
  );
}

/** D-9: "Added to your desktop" with Undo, one slot above Sort's Undo so both stay usable. */
export function NewAppToast({ arrival, onUndo, onDismiss, zIndex }: {
  arrival: { path: string; message: string } | null;
  onUndo: () => void;
  onDismiss: () => void;
  zIndex?: number;
}) {
  return <DesktopUndoToast pending={arrival ? { id: 0, message: arrival.message, undo: onUndo } : null} onDismiss={onDismiss} zIndex={zIndex} slot={1} />;
}

/** The "New" badge on a just-created app's tile, cleared on first open. */
export function NewAppBadge() {
  return (
    <span
      data-new-app-badge
      className="pointer-events-none absolute -right-1 -top-1 rounded-full px-1.5 text-[10px] font-semibold leading-4 shadow"
      style={{
        background: "var(--accent, #2563eb)",
        color: "var(--text-on-accent, var(--accent-foreground, #fff))",
      }}
    >
      New
    </span>
  );
}
