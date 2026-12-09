import { useState } from "react";
import { Button } from "../../Button.js";
import { NewProjectDialog } from "../shell/NewProjectDialog.js";

/** Fixture only: nothing is cloned or created; submitting reports a sample failure. */
const fixtureResult = async () => ({ ok: false as const, message: "Gallery fixture: nothing was created." });

/** Figma L5.1 New project · from a repo (3184:122504) and L5.2 · from scratch (3184:123223). */
export function NewProjectGallery() {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="L5 New project" className="st-gallery-board">
      <h3>L5.1/L5.2 New project</h3>
      <div className="st-gallery-row"><Button tone="studio" variant="outline" size="sm" onClick={() => setOpen(true)}>Open New project</Button></div>
      {open ? <NewProjectDialog computer={{ name: "Main computer", kind: "matrix" }} onClone={fixtureResult} onCreate={fixtureResult} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}
