import { useState } from "react";
import { Dialog } from "../../Dialog.js";
import { ComputerIdentityPicker, type ComputerIdentityPickerChoice } from "./ComputerIdentityPicker.js";
import { computerIdentityStore, useComputerIdentityState } from "./computer-identity-store.js";
/**
 * The open Icon and color picker (section 89), for whichever computer `computerIdentityStore.open` named. Mounted once
 * at each host's Studio root (so Settings and the computer page reach it too); it names and resolves the computer from
 * the store, as every mark does. It closes only after the platform committed the change; a conflict reloads and keeps
 * it open, with the owner's draft, and a short note.
 */
export function ComputerIdentityEditor() {
  const snapshot = useComputerIdentityState();
  const { editing } = snapshot;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!editing) return null;
  const identity = computerIdentityStore.resolve([editing.computerId], snapshot).get(editing.computerId);
  if (!identity) return null;
  const label = snapshot.known.get(editing.computerId) ?? editing.computerId;
  const shownName = computerIdentityStore.nameOf(editing.computerId, label, snapshot);
  // The name it would show without the owner's: typing it back clears the stored name.
  const defaultLabel = computerIdentityStore.defaultNameOf(editing.computerId, label, snapshot);
  const close = () => { setError(null); computerIdentityStore.close(); };
  const done = async (choice: ComputerIdentityPickerChoice | null, draftName: string) => {
    setBusy(true);
    setError(null);
    try {
      // The name changes only when the owner edited it: back to the default label restores the default (null).
      const trimmed = draftName.trim();
      const name = snapshot.namesSupported === false || trimmed === shownName ? undefined : trimmed === defaultLabel ? null : trimmed;
      const result = await computerIdentityStore.save(editing.computerId, { identity: choice, ...(name !== undefined ? { name } : {}) });
      if (result.ok) computerIdentityStore.close();
      // Another account took over meanwhile: leave whatever picker is open now as it is.
      else if (result.reason === "stale") return;
      else setError(result.reason === "conflict" ? "Changed on another device. Shown as it is now; try again." : "Couldn't save. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={close} tone="studio" aria-label="Icon and color" className="st-identity-dialog">
      {/* Keyed by computer only: a conflict reload must not replace the owner's draft (t22n). */}
      <ComputerIdentityPicker key={editing.computerId} hosted
        name={shownName} nameEditable={snapshot.namesSupported !== false} identity={identity} busy={busy} error={error} onDone={(choice, name) => { void done(choice, name); }} onClose={close} />
    </Dialog>
  );
}
