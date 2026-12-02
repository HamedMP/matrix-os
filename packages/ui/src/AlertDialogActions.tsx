import { useEffect, useEffectEvent, useRef, type CSSProperties } from "react";
import { formatBinding, type ShortcutPlatform } from "@matrix-os/contracts/keyboard-shortcuts";
import { Button } from "./Button.js";

export interface AlertDialogActionsProps {
  confirmLabel: string;
  /** Replaces confirmLabel while busy. */
  busyLabel?: string;
  cancelLabel?: string;
  /** Coral for actions that delete, remove, stop or disconnect. */
  tone?: "default" | "destructive";
  /** Can't be undone: plain Return never confirms, and focus starts on Cancel. */
  permanent?: boolean;
  busy?: boolean;
  confirmDisabled?: boolean;
  platform?: ShortcutPlatform;
  onConfirm(): void;
  onCancel(): void;
}

const buttonStyle: CSSProperties = { height: 36, padding: "0 8px 0 14px", fontSize: 14, lineHeight: "20px" };

function currentPlatform(): ShortcutPlatform {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "mac" : "other";
}

function Keycaps({ keys }: { keys: readonly string[] }) {
  return <span className="matrix-keycaps" aria-hidden="true">{keys.map((key) => <kbd key={key}>{key}</kbd>)}</span>;
}

/**
 * The action row of every alert dialog: Cancel and one confirm, with their keys.
 * The surrounding dialog owns the overlay, focus trap and Esc; this row owns Return.
 */
export function AlertDialogActions({
  confirmLabel, busyLabel, cancelLabel = "Cancel", tone = "destructive", permanent = false,
  busy = false, confirmDisabled = false, platform = currentPlatform(), onConfirm, onCancel,
}: AlertDialogActionsProps) {
  const row = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.isComposing) return;
    // The held key that opened the dialog must not also answer it.
    if (event.repeat) { event.preventDefault(); return; }
    const target = event.target instanceof Element ? event.target : null;
    const onConfirmButton = Boolean(confirm.current && target && confirm.current.contains(target));
    const otherModifier = event.altKey || event.shiftKey || (platform === "mac" ? event.ctrlKey : event.metaKey);
    const modifier = platform === "mac" ? event.metaKey : event.ctrlKey;
    if (otherModifier || modifier !== permanent) {
      if (onConfirmButton) event.preventDefault();
      return;
    }
    if (!permanent && !onConfirmButton && target?.closest("button, a, textarea, select, [role='button']")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!busy && !confirmDisabled) onConfirm();
  });

  useEffect(() => {
    const dialog = row.current?.closest<HTMLElement>("[role='alertdialog'], [role='dialog'], dialog") ?? row.current;
    if (!dialog) return;
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    dialog.addEventListener("keydown", listener);
    return () => dialog.removeEventListener("keydown", listener);
  }, []);

  // After the dialog's own autofocus, so it still records where focus returns on close.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (document.activeElement instanceof HTMLInputElement) return;
      (permanent ? cancel : confirm).current?.focus({ preventScroll: true });
    }, 0);
    return () => clearTimeout(timer);
  }, [permanent]);

  const modifierName = platform === "mac" ? "Cmd" : "Ctrl";
  const binding = permanent ? `${modifierName}+Enter` : "Enter";
  const ariaKeys = permanent ? `${platform === "mac" ? "Meta" : "Control"}+Enter` : "Enter";
  return (
    <div ref={row} className="matrix-alert-actions">
      <Button ref={cancel} variant="secondary" style={buttonStyle} disabled={busy} aria-keyshortcuts="Escape" onClick={onCancel}>
        {cancelLabel}<Keycaps keys={["esc"]} />
      </Button>
      <Button ref={confirm} variant={tone === "destructive" ? "destructive" : "primary"} style={buttonStyle}
        disabled={busy || confirmDisabled} aria-keyshortcuts={ariaKeys} onClick={onConfirm}>
        {busy && busyLabel ? busyLabel : confirmLabel}<Keycaps keys={formatBinding(binding, platform)} />
      </Button>
    </div>
  );
}
