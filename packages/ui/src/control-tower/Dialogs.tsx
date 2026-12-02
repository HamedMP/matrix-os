"use client";

import { useState } from "react";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { Input } from "../Input.js";
import type { CreateFactoryTaskInput } from "./client.js";
import { PanelClose } from "./primitives.js";
import { dialogStyle } from "./style.js";

export function NewFactoryTaskDialog({ open, factoryId, onClose, onCreate }: {
  open: boolean; factoryId: string | null; onClose(): void; onCreate(input: CreateFactoryTaskInput): Promise<boolean>;
}) {
  return <Dialog open={open} onClose={onClose} aria-label="New factory task" style={dialogStyle}>
    {open && factoryId ? <NewTaskForm factoryId={factoryId} onClose={onClose} onCreate={onCreate} /> : null}
  </Dialog>;
}

function NewTaskForm({ factoryId, onClose, onCreate }: { factoryId: string; onClose(): void; onCreate(input: CreateFactoryTaskInput): Promise<boolean> }) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  // The task route needs a title; Linear issues reach the factory through Linear intake, not this form.
  const ready = title.trim() !== "" && !busy;
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    let created = false;
    try {
      created = await onCreate({ factoryId, title: title.trim() });
    } finally {
      setBusy(false);
    }
    if (created) onClose();
  };
  return <form onSubmit={(event) => { event.preventDefault(); void submit(); }} className="ct-hire" style={{ width: "min(480px, calc(100vw - 32px))" }}>
    <div className="ct-hire__head">
      <h2 className="ct-hire__q">New factory task</h2>
      <PanelClose label="Close" onClose={onClose} />
    </div>
    <p className="ct-quiet" style={{ fontSize: 13 }}>Creates a card on the factory's board, assigned to the factory. The next free employee picks it up.</p>
    <Input id="ct-task-title" label="Title" value={title} maxLength={160} autoComplete="off" onChange={(event) => setTitle(event.target.value)} />
    <div className="ct-hire__foot">
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button type="submit" disabled={!ready}>{busy ? "Creating…" : "Create task"}</Button>
    </div>
  </form>;
}
