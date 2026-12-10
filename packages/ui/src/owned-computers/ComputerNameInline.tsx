"use client";

import { useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { computerNameSuggestions } from "@matrix-os/contracts/studio";
import { setComputerName, useComputerIdentityDetails, useComputerNameTheme, validateComputerName } from "../studio/computers/computer-identity-store.js";

/**
 * A computer's name in Settings › Computers, renamable in place (Hamed 15:3x; fid-harness's identity store). The
 * default label ('Main computer', 'This computer') is only the default: saving it, or the same text, clears the
 * owner's name. On the local computer a renamed name keeps 'This computer' as a quiet badge.
 */
export function ComputerNameInline({ computerId, defaultLabel, local = false, taken = [] }: {
  computerId: string; defaultLabel: string; local?: boolean;
  /** The other computers' display names, so suggestions stay unique (fid-harness computerNameSuggestions). */
  taken?: readonly string[];
}) {
  const details = useComputerIdentityDetails(computerId, defaultLabel);
  const { theme } = useComputerNameTheme();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (draft === null) return;
    const checked = validateComputerName(draft);
    if (!checked.ok) { setError(checked.error); return; }
    setBusy(true);
    setError(null);
    const result = await setComputerName(computerId, checked.value === defaultLabel ? null : checked.value);
    setBusy(false);
    if (result.ok) { setDraft(null); return; }
    setError(result.reason === "conflict" ? "Changed elsewhere. Try again." : result.reason === "invalid" ? "That name can't be used." : "Couldn't rename. Try again.");
  }

  if (draft !== null) {
    // Hamed 16:2x: places first, then words from the owner's name theme; picking one fills the field.
    const suggestions = computerNameSuggestions({ theme, taken, seed: computerId });
    return (
      <form className="mx-computer-name" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <Input aria-label="Computer name" value={draft} maxLength={64} autoFocus disabled={busy} onChange={(event) => setDraft(event.target.value)} />
        <Button tone="studio" size="sm" variant="primary" type="submit" disabled={busy}>Save</Button>
        <Button tone="studio" size="sm" variant="ghost" type="button" onClick={() => { setDraft(null); setError(null); }}>Cancel</Button>
        {error ? <span role="alert" className="mx-computer-name__error">{error}</span> : null}
        <span role="group" aria-label="Name suggestions" className="mx-computer-name__chips">
          {[...suggestions.places, ...suggestions.theme].map((word) => (
            <button key={word} type="button" className="mx-computer-name__chip" onClick={() => { setDraft(word); setError(null); }}>{word}</button>
          ))}
        </span>
      </form>
    );
  }
  return (
    <span className="mx-computer-name">
      <span className="truncate text-sm font-medium">{details.name}</span>
      {local && details.customName ? <span className="mx-computer-name__badge">{defaultLabel}</span> : null}
      <IconButton icon={Pencil} label={`Rename ${details.name}`} disabled={!details.renamable} onClick={() => setDraft(details.name)} />
    </span>
  );
}
