"use client";

import { useMemo, useState } from "react";
import type { AccessSource, FactoryFileSummary } from "@matrix-os/contracts/factory/client";
import { LinearIdentifierSchema } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { DialogFooter } from "../DialogFooter.js";
import { DialogTitle } from "../DialogTitle.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import type { CreateFactoryTaskInput, HireEmployeeInput } from "./client.js";
import { dialogStyle, fieldClass, tone } from "./style.js";

export function HireDialog({ open, roles, localMode, onClose, onHire }: {
  open: boolean;
  roles: readonly FactoryFileSummary[];
  /** Development only: offer a local employee on this computer instead of a factory computer. */
  localMode: boolean;
  onClose(): void;
  onHire(input: HireEmployeeInput): Promise<boolean>;
}) {
  return <Dialog open={open} onClose={onClose} aria-label="Hire an employee" style={dialogStyle}>
    {open ? <HireForm roles={roles} localMode={localMode} onClose={onClose} onHire={onHire} /> : null}
  </Dialog>;
}

function HireForm({ roles, localMode, onClose, onHire }: {
  roles: readonly FactoryFileSummary[]; localMode: boolean; onClose(): void; onHire(input: HireEmployeeInput): Promise<boolean>;
}) {
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [access, setAccess] = useState<AccessSource>("own_login");
  const [local, setLocal] = useState(localMode);
  const [busy, setBusy] = useState(false);
  const usable = roles.filter((role) => role.version !== null);
  const chosenSet = useMemo(() => new Set(chosen), [chosen]);
  const ready = name.trim().length > 0 && chosen.length > 0 && !busy;

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    let hired = false;
    try {
      hired = await onHire({ name: name.trim(), local, accessSource: access, roles: chosen.map((roleId) => ({ roleId })) });
    } finally {
      setBusy(false);
    }
    if (hired) onClose();
  };

  return <form onSubmit={(event) => { event.preventDefault(); void submit(); }} className="flex flex-col gap-3">
    <DialogTitle style={{ fontSize: 16 }}>Hire an employee</DialogTitle>
    <p className="text-[12.5px]" style={tone.secondary}>
      {local ? "A local employee runs on this computer, for development." : "The employee gets its own isolated factory computer. After it starts, log it into its harness from Open computer."}
    </p>
    <label className="flex flex-col gap-1 text-[12.5px]" style={tone.secondary}>
      Name
      <input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} className={fieldClass} style={tone.border} />
    </label>
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-[12.5px]" style={tone.secondary}>Roles</legend>
      {usable.length === 0 ? <p className="text-[12.5px]" style={tone.muted}>No valid roles yet. Describe one in Chat first.</p> : null}
      {usable.map((role) => <label key={role.id} className="flex items-center gap-2 text-[13px]" style={tone.primary}>
        <input type="checkbox" checked={chosenSet.has(role.id)}
          onChange={(event) => setChosen((current) => event.target.checked ? [...current, role.id] : current.filter((id) => id !== role.id))} />
        {role.name} <span style={tone.muted}>v{role.version}</span>
      </label>)}
    </fieldset>
    <div className="flex flex-col gap-1 text-[12.5px]" style={tone.secondary}>
      <span id="hire-access-label">Access source</span>
      <Select value={access} onValueChange={(value) => setAccess(value as AccessSource)}>
        <SelectTrigger size="sm" aria-labelledby="hire-access-label"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="own_login">Own Claude or Codex login on that computer</SelectItem>
          <SelectItem value="matrix_ai">Matrix AI credits</SelectItem>
        </SelectContent>
      </Select>
    </div>
    {localMode ? <label className="flex items-center gap-2 text-[13px]" style={tone.primary}>
      <input type="checkbox" checked={local} onChange={(event) => setLocal(event.target.checked)} />
      Local employee on this computer (development)
    </label> : null}
    <DialogFooter style={{ marginTop: 8 }}>
      <Button variant="secondary" size="sm" onClick={onClose}>Cancel</Button>
      <Button type="submit" size="sm" disabled={!ready}>Hire</Button>
    </DialogFooter>
  </form>;
}

export function NewFactoryTaskDialog({ open, factoryId, onClose, onCreate }: {
  open: boolean; factoryId: string | null; onClose(): void; onCreate(input: CreateFactoryTaskInput): Promise<boolean>;
}) {
  return <Dialog open={open} onClose={onClose} aria-label="New factory task" style={dialogStyle}>
    {open && factoryId ? <NewTaskForm factoryId={factoryId} onClose={onClose} onCreate={onCreate} /> : null}
  </Dialog>;
}

function NewTaskForm({ factoryId, onClose, onCreate }: { factoryId: string; onClose(): void; onCreate(input: CreateFactoryTaskInput): Promise<boolean> }) {
  const [title, setTitle] = useState("");
  const [linear, setLinear] = useState("");
  const [busy, setBusy] = useState(false);
  const linearValid = linear === "" || LinearIdentifierSchema.safeParse(linear.trim().toUpperCase()).success;
  const ready = (title.trim() !== "" || linear.trim() !== "") && linearValid && !busy;
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    let created = false;
    try {
      created = await onCreate({
        factoryId, ...(title.trim() ? { title: title.trim() } : {}), ...(linear.trim() ? { linearIdentifier: linear.trim().toUpperCase() } : {}),
      });
    } finally {
      setBusy(false);
    }
    if (created) onClose();
  };
  return <form onSubmit={(event) => { event.preventDefault(); void submit(); }} className="flex flex-col gap-3">
    <DialogTitle style={{ fontSize: 16 }}>New factory task</DialogTitle>
    <p className="text-[12.5px]" style={tone.secondary}>Creates a card on the factory's board, assigned to the factory.</p>
    <label className="flex flex-col gap-1 text-[12.5px]" style={tone.secondary}>
      Title
      <input value={title} maxLength={160} onChange={(event) => setTitle(event.target.value)} className={fieldClass} style={tone.border} />
    </label>
    <label className="flex flex-col gap-1 text-[12.5px]" style={tone.secondary}>
      Or a Linear issue (for example ENG-600)
      <input value={linear} maxLength={18} onChange={(event) => setLinear(event.target.value)} className={fieldClass} style={tone.border} aria-invalid={!linearValid} />
    </label>
    <DialogFooter style={{ marginTop: 8 }}>
      <Button variant="secondary" size="sm" onClick={onClose}>Cancel</Button>
      <Button type="submit" size="sm" disabled={!ready}>Create</Button>
    </DialogFooter>
  </form>;
}
