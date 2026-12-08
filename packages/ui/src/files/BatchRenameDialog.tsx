"use client";

import { useId, useState, type FormEvent } from "react";
import { planBatchRename } from "@matrix-os/contracts";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { DialogFooter } from "../DialogFooter";
import { DialogTitle } from "../DialogTitle";
import { Input } from "../Input";

const PREVIEW_ROWS = 12;

/**
 * F-11 batch Rename for several selected files: find and replace, optional
 * numbering, and a live preview of the new names. Collisions are explained
 * and block Apply; nothing is renamed until the server confirms.
 */
export function BatchRenameDialog({ names, onApply, onClose }: {
  names: readonly string[] | null;
  onApply: (renames: Array<{ from: string; to: string }>) => Promise<boolean>;
  onClose: () => void;
}) {
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [number, setNumber] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const findId = useId();
  const replaceId = useId();
  const plan = planBatchRename(names ?? [], { find, replace, number });
  const blocked = plan.problem !== null || plan.renames.length === 0;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (blocked || saving) return;
    setSaving(true);
    setFailed(false);
    void onApply(plan.renames).then((done) => {
      setSaving(false);
      if (done) onClose();
      else setFailed(true);
    });
  };

  return (
    <Dialog open={names !== null} onClose={onClose} aria-label={`Rename ${names?.length ?? 0} items`}>
      <form onSubmit={submit}>
        <DialogTitle>Rename {names?.length ?? 0} items</DialogTitle>
        <div className="mt-3 grid gap-2">
          <Input id={findId} label="Find" value={find} maxLength={255} onChange={(event) => setFind(event.target.value)} />
          <Input id={replaceId} label="Replace with" value={replace} maxLength={255} onChange={(event) => setReplace(event.target.value)} />
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={number} onChange={(event) => setNumber(event.target.checked)} />
            Add numbers (1, 2, 3…)
          </label>
        </div>
        <ul aria-label="New names" className="mt-3 max-h-48 overflow-y-auto rounded-md border p-2 text-[12px]" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.1))" }}>
          {(names ?? []).slice(0, PREVIEW_ROWS).map((name) => {
            const next = plan.renames.find((entry) => entry.from === name)?.to ?? name;
            return <li key={name} className="truncate">{name === next ? name : `${name} → ${next}`}</li>;
          })}
          {(names?.length ?? 0) > PREVIEW_ROWS ? <li className="opacity-60">and {(names?.length ?? 0) - PREVIEW_ROWS} more</li> : null}
        </ul>
        {plan.problem ? <p role="alert" className="mt-2 text-[12px]" style={{ color: "var(--matrix-destructive, #dc2626)" }}>
          {plan.problem === "duplicate" ? "Two files would get the same name." : "A new name would contain a slash or be empty."}
        </p> : null}
        {failed ? <p role="alert" className="mt-2 text-[12px]" style={{ color: "var(--matrix-destructive, #dc2626)" }}>The files couldn't be renamed. Nothing changed.</p> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={blocked || saving}>{saving ? "Renaming…" : `Rename ${plan.renames.length}`}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
