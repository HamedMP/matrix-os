"use client";

import { useState } from "react";
import { COMPUTER_NAME_THEMES, type ComputerNameTheme } from "@matrix-os/contracts/studio";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { setComputerNameTheme, useComputerNameTheme } from "../studio/computers/computer-identity-store.js";

const THEMES = Object.entries(COMPUTER_NAME_THEMES) as Array<[ComputerNameTheme, { label: string }]>;

/** Settings › Computers 'Names' card: the theme default names follow (Hamed 16:2x). */
export function ComputerNamesCard() {
  return (
    <section aria-labelledby="computer-names-title" className="mx-computer-names">
      <h3 id="computer-names-title" className="mx-pool__section-title">Names</h3>
      <div className="mx-settings-card mx-pool__behavior-card"><ComputerNameThemeRow /></div>
    </section>
  );
}

/**
 * Hamed 16:2x (fid-harness 81d600e804): the theme default computer names follow, owner-wide. A computer the owner
 * renamed keeps its name; the others follow the theme.
 */
export function ComputerNameThemeRow() {
  const { theme } = useComputerNameTheme();
  const [failed, setFailed] = useState(false);
  async function change(next: ComputerNameTheme) {
    setFailed(false);
    const result = await setComputerNameTheme(next);
    if (!result.ok) setFailed(true);
  }
  return (
    <div className="mx-pool__toggle mx-computer-name-theme">
      <div>
        <span>Name new computers after</span>
        <small>Computers you haven't renamed take a name from this set.</small>
        {failed ? <small role="alert" className="mx-this-computer__error">Couldn't save. Try again.</small> : null}
      </div>
      <Select value={theme} onValueChange={(next) => { void change(next as ComputerNameTheme); }}>
        <SelectTrigger tone="studio" aria-label="Name new computers after" className="mx-appearance__select"><SelectValue /></SelectTrigger>
        <SelectContent>{THEMES.map(([id, { label }]) => <SelectItem key={id} value={id}>{label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}
