import { useState } from "react";
import { Button } from "../../Button.js";
import { NewProjectDialog, type NewProjectComputer } from "../shell/NewProjectDialog.js";

/** Fixture only: nothing is cloned or created; submitting reports a sample failure. */
const fixtureResult = async () => ({ ok: false as const, message: "Gallery fixture: nothing was created." });

/** The Figma L5.1 chip row: Main computer, This Mac, build-server (SSH); This Mac and SSH say why they can't take one yet. */
const FIXTURE_COMPUTERS: NewProjectComputer[] = [
  { id: "computer:primary", name: "Main computer", kind: "matrix", connection: "connected" },
  { id: "local", name: "This Mac", kind: "local", connection: "connected", unavailable: "New projects go on a Matrix computer for now." },
  { id: "ssh:build-server", name: "build-server", kind: "ssh", connection: "connected", unavailable: "New projects go on a Matrix computer for now." },
];

/** Figma L5.1 New project · from a repo (3184:122504) and L5.2 · from scratch (3184:123223). */
export function NewProjectGallery() {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="L5 New project" className="st-gallery-board">
      <h3>L5.1/L5.2 New project</h3>
      <div className="st-gallery-row"><Button tone="studio" variant="outline" size="sm" onClick={() => setOpen(true)}>Open New project</Button></div>
      {open ? <NewProjectDialog computers={FIXTURE_COMPUTERS} computerId="computer:primary" onClone={fixtureResult} onCreate={fixtureResult} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}
