import { useState } from "react";
import { Dialog } from "../../Dialog.js";
import { ComputerIdentityPicker, type ComputerIdentityPickerChoice } from "./ComputerIdentityPicker.js";
import { computerIdentityStore, useComputerIdentityState } from "./computer-identity-store.js";
import type { ComputerIdentity } from "./computer-identity.js";

/**
 * The open Icon and color picker (section 89), for whichever computer `computerIdentityStore.open` named. Mounted
 * once with the sidebar; `current` gives each computer's identity as shown (stored or default). It closes only after
 * the platform committed the change; a conflict reloads and keeps it open with a short note.
 */
export function ComputerIdentityEditor({ current, nameOf }: {
  current: (computerId: string) => ComputerIdentity | undefined;
  nameOf: (computerId: string) => string;
}) {
  const { editing } = useComputerIdentityState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!editing) return null;
  const identity = current(editing.computerId);
  if (!identity) return null;
  const close = () => { setError(null); computerIdentityStore.close(); };
  const done = async (choice: ComputerIdentityPickerChoice | null) => {
    setBusy(true);
    setError(null);
    try {
      const result = await computerIdentityStore.save(editing.computerId, choice);
      if (result.ok) computerIdentityStore.close();
      else setError(result.reason === "conflict" ? "Changed on another device. Shown as it is now; try again." : "Couldn't save. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={close} tone="studio" aria-label="Icon and color" className="st-identity-dialog">
      {/* Keyed by computer only: a conflict reload must not replace the owner's draft (t22n). */}
      <ComputerIdentityPicker key={editing.computerId} hosted
        name={nameOf(editing.computerId)} identity={identity} busy={busy} error={error} onDone={(choice) => { void done(choice); }} onClose={close} />
    </Dialog>
  );
}
