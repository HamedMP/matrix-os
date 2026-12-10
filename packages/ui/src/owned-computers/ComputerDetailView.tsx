"use client";
import { OwnedMachineNameSchema } from "@matrix-os/contracts";
import { Server } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { DialogFooter } from "../DialogFooter";
import { DialogTitle } from "../DialogTitle";
import { Input } from "../Input";
import { ComputerStatusPill, type ComputerStatus } from "./ComputerStatusPill";

export interface ComputerFact { label: string; value: ReactNode }

export interface ComputerDetailViewProps {
  name: string;
  /** Defaults to a server mark. */
  mark?: ReactNode;
  status?: ComputerStatus;
  /** Replaces the status pill, for states the pill has no tone for (a node that needs you). */
  statusSlot?: ReactNode;
  facts: readonly ComputerFact[];
  /** Computer-specific content (readiness, host role) between the facts and the actions. */
  children?: ReactNode;
  onBack: () => void;
  rename?: { onSave: (name: string) => Promise<boolean>; busy?: boolean };
  /** Shown instead of a working Rename when this kind of computer cannot be renamed yet. */
  renameUnavailable?: string;
  /** The owner renders the confirmation (RemoveComputerDialog) so it can track pending removals. */
  remove?: { onRequest: () => void; busy?: boolean };
  failure?: string | null;
}

/**
 * Figma 3g.8 `3049:12637` row chevron: one computer's view inside Settings › Computers, replacing the list.
 * Back returns to the list; Rename and Remove live here, not on the rows.
 */
export function ComputerDetailView({ name, mark, status, statusSlot, facts, children, onBack, rename, renameUnavailable, remove, failure }: ComputerDetailViewProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftValid = draft !== null && OwnedMachineNameSchema.safeParse(draft).success;
  const busy = rename?.busy === true;

  async function save() {
    if (!rename || draft === null || !draftValid) return;
    const next = OwnedMachineNameSchema.parse(draft);
    if (next === name) { setDraft(null); return; }
    if (await rename.onSave(next)) setDraft(null);
  }

  return (
    <section aria-label={name} className="mx-computer-detail">
      <button type="button" className="mx-computer-detail__back" onClick={onBack}>← Computers</button>
      <div className="mx-computer-detail__head">
        <span className="mx-computers__mark" aria-hidden="true">{mark ?? <Server size={16} strokeWidth={1.75} />}</span>
        {draft === null ? (
          <h3 className="min-w-0 flex-1 truncate">{name}</h3>
        ) : (
          <form className="flex min-w-0 flex-1 items-center gap-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <Input className="min-w-0 flex-1" aria-label="Computer name" value={draft} maxLength={64} autoFocus onChange={(event) => setDraft(event.target.value)} />
            <Button type="submit" tone="studio" variant="primary" size="sm" disabled={!draftValid || busy}>Save</Button>
            <Button type="button" tone="studio" variant="outline" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
          </form>
        )}
        {draft === null ? <span className="mx-computer-detail__status">{statusSlot ?? (status ? <ComputerStatusPill status={status} /> : null)}</span> : null}
      </div>
      {facts.length > 0 ? (
        <dl className="mx-settings-card mx-computer-detail__facts">
          {facts.map((fact) => (
            <div key={fact.label} className="mx-computer-detail__fact"><dt>{fact.label}</dt><dd>{fact.value}</dd></div>
          ))}
        </dl>
      ) : null}
      {children}
      {failure ? <p role="alert" className="mx-computers__failure mx-computer-detail__failure">{failure}</p> : null}
      {(rename || renameUnavailable || remove) && draft === null ? (
        <div className="mx-computer-detail__actions">
          {rename || renameUnavailable ? (
            <Button tone="studio" variant="outline" size="sm" aria-label={`Rename ${name}`} disabled={!rename || busy}
              onClick={() => setDraft(name)}>Rename</Button>
          ) : null}
          {remove ? (
            <Button tone="studio" variant="outline" size="sm" className="mx-computer-detail__remove" aria-label={`Remove ${name}`}
              disabled={remove.busy === true} onClick={remove.onRequest}>Remove computer</Button>
          ) : null}
        </div>
      ) : null}
      {renameUnavailable && !rename ? <p className="mx-computers__note">{renameUnavailable}</p> : null}
    </section>
  );
}

/**
 * The removal confirmation for any computer. Escape belongs to it while it is open: a capture listener on window
 * keeps it from reaching hosts (such as Settings) that close on Escape; the native dialog still gets its cancel.
 */
export function RemoveComputerDialog({ open, name, description, confirmByTypingName = false, busy = false, onCancel, onConfirm }: {
  open: boolean;
  name: string;
  description: ReactNode;
  confirmByTypingName?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [typed, setTyped] = useState("");
  useEffect(() => {
    if (!open) return;
    const swallowEscape = (event: KeyboardEvent) => { if (event.key === "Escape") event.stopPropagation(); };
    window.addEventListener("keydown", swallowEscape, true);
    return () => window.removeEventListener("keydown", swallowEscape, true);
  }, [open]);
  const confirmed = !confirmByTypingName || typed.trim() === name;
  return (
    <Dialog open={open} onClose={() => { setTyped(""); onCancel(); }} aria-label="Remove computer">
      <DialogTitle>Remove {name}?</DialogTitle>
      <p className="text-sm">{description}</p>
      {confirmByTypingName ? (
        <Input className="mt-2" aria-label={`Type ${name} to confirm`} placeholder={name} value={typed} onChange={(event) => setTyped(event.target.value)} />
      ) : null}
      <DialogFooter>
        <Button variant="secondary" size="sm" onClick={() => { setTyped(""); onCancel(); }}>Cancel</Button>
        <Button variant="destructive" size="sm" disabled={busy || !confirmed} onClick={onConfirm}>Remove</Button>
      </DialogFooter>
    </Dialog>
  );
}
