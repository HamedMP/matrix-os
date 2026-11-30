"use client";

import { useRef, useState } from "react";
import { ImageUp, Pencil, Trash2 } from "lucide-react";
import { SignatureStyleSchema, type FactoryEmployee, type SignatureStyle } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { controlTowerErrorText, type ControlTowerClient } from "./client.js";
import {
  AVATAR_ACCEPT, AVATAR_PROBLEM_COPY, IDENTITY_LIMITS, SIGNATURE_STYLE_LABEL, avatarFileProblem, identityDraft, identityPatch, type IdentityDraft,
} from "./identity-model.js";
import { ActionButton, EmployeeFace } from "./primitives.js";
import { SignaturePreview } from "./SignaturePreview.js";

/**
 * The employee's identity in the profile panel: photo, title, bio and Linear
 * signature, with a preview of how replies look in Slack and Linear. The owner
 * edits; members read.
 */
export function IdentitySection({ client, employee, owner }: { client: ControlTowerClient; employee: FactoryEmployee; owner: boolean }) {
  // The employee as it was when editing began: the save diffs against it and sends its revision, so a
  // change another session made meanwhile is refused as a conflict instead of being silently undone.
  const [editing, setEditing] = useState<{ base: FactoryEmployee; draft: IdentityDraft } | null>(null);
  const draft = editing?.draft ?? null;
  const current = draft ?? identityDraft(employee);
  return <div className="ct-section" aria-label="Identity">
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <h3 className="ct-section__label">Identity</h3>
      {owner && !editing ? <ActionButton onClick={() => setEditing({ base: employee, draft: identityDraft(employee) })} label="Edit identity"><Pencil size={13} aria-hidden />Edit</ActionButton> : null}
    </div>
    <AvatarRow client={client} employee={employee} owner={owner} />
    {editing ? <IdentityForm client={client} base={editing.base} draft={editing.draft}
      onDraft={(next) => setEditing((value) => value ? { ...value, draft: next } : value)} onDone={() => setEditing(null)} />
      : <IdentityDetails employee={employee} />}
    <SignaturePreview client={client} employee={employee} draft={current} />
  </div>;
}

function IdentityDetails({ employee }: { employee: FactoryEmployee }) {
  return <dl className="ct-identity">
    <div className="ct-identity__row"><dt>Title</dt><dd data-empty={employee.title ? undefined : ""}>{employee.title ?? "No title"}</dd></div>
    <div className="ct-identity__row"><dt>Bio</dt><dd data-empty={employee.bio ? undefined : ""}>{employee.bio ?? "No bio yet"}</dd></div>
    <div className="ct-identity__row"><dt>Linear signature</dt><dd>{SIGNATURE_STYLE_LABEL[employee.signatureStyle]}</dd></div>
  </dl>;
}

function AvatarRow({ client, employee, owner }: { client: ControlTowerClient; employee: FactoryEmployee; owner: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const uploaded = employee.avatar.kind === "uploaded";

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure: unknown) {
      setError(controlTowerErrorText(failure));
    } finally {
      setBusy(false);
    }
  };
  const pick = (file: File | undefined) => {
    if (!file) return;
    const problem = avatarFileProblem(file);
    if (problem) {
      setError(AVATAR_PROBLEM_COPY[problem]);
      return;
    }
    void run(() => client.uploadEmployeeAvatar(employee.id, file));
  };

  return <div className="ct-identity__photo">
    <EmployeeFace client={client} employee={employee} size={56} />
    <span className="ct-section" style={{ gap: 2, minWidth: 0, flex: 1 }}>
      <span style={{ fontSize: 13, fontWeight: 500 }}>{uploaded ? "Uploaded photo" : "Generated from the name"}</span>
      <span className="ct-muted" style={{ fontSize: 12 }}>{avatarNote(employee)}</span>
      {owner ? <AvatarActions uploaded={uploaded} busy={busy} onPick={pick} onRemove={() => void run(() => client.removeEmployeeAvatar(employee.id))} /> : null}
      {error ? <span className="ct-error" role="alert">{error}</span> : null}
    </span>
  </div>;
}

function avatarNote(employee: FactoryEmployee): string {
  return employee.avatar.kind === "uploaded" && !employee.avatar.slackReady ? "Slack shows the app icon until this photo syncs." : "Shown in Control Tower and Slack.";
}

function AvatarActions({ uploaded, busy, onPick, onRemove }: { uploaded: boolean; busy: boolean; onPick(file: File | undefined): void; onRemove(): void }) {
  const input = useRef<HTMLInputElement>(null);
  return <span style={{ display: "flex", flexWrap: "wrap", gap: 2, marginLeft: -10 }}>
    <input ref={input} type="file" accept={AVATAR_ACCEPT} hidden aria-label="Choose a photo" onChange={(event) => {
      onPick(event.target.files?.[0]);
      event.target.value = "";
    }} />
    <ActionButton onClick={busy ? undefined : () => input.current?.click()}><ImageUp size={13} aria-hidden />{busy ? "Saving…" : uploaded ? "Change photo" : "Upload photo"}</ActionButton>
    {uploaded ? <ActionButton onClick={busy ? undefined : onRemove}><Trash2 size={13} aria-hidden />Remove</ActionButton> : null}
  </span>;
}

function IdentityForm({ client, base: employee, draft, onDraft, onDone }: {
  client: ControlTowerClient; base: FactoryEmployee; draft: IdentityDraft; onDraft(draft: IdentityDraft): void; onDone(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const patch = identityPatch(employee, draft);
  const nameMissing = draft.name.trim() === "";
  const set = (change: Partial<IdentityDraft>) => onDraft({ ...draft, ...change });
  const save = async () => {
    if (!patch || busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.updateEmployeeIdentity(employee.id, employee.revision, patch);
      onDone();
    } catch (failure: unknown) {
      setError(controlTowerErrorText(failure));
    } finally {
      setBusy(false);
    }
  };
  return <form className="ct-section ct-identity__form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <label htmlFor={`ct-identity-name-${employee.id}`}>Name
      <input id={`ct-identity-name-${employee.id}`} className="ct-field" value={draft.name} maxLength={IDENTITY_LIMITS.name} autoComplete="off"
        aria-invalid={nameMissing} onChange={(event) => set({ name: event.target.value })} />
    </label>
    <label htmlFor={`ct-identity-title-${employee.id}`}>Title
      <input id={`ct-identity-title-${employee.id}`} className="ct-field" value={draft.title} maxLength={IDENTITY_LIMITS.title} autoComplete="off"
        placeholder="For example Senior engineer" onChange={(event) => set({ title: event.target.value })} />
    </label>
    <span className="ct-identity__select">
      <label htmlFor={`ct-identity-bio-${employee.id}`}>Bio</label>
      <textarea id={`ct-identity-bio-${employee.id}`} className="ct-field" rows={3} value={draft.bio} maxLength={IDENTITY_LIMITS.bio}
        placeholder="What they are good at and how they work" onChange={(event) => set({ bio: event.target.value })} />
      <span className="ct-muted" style={{ fontSize: 12, alignSelf: "flex-end" }} aria-live="polite">{draft.bio.length}/{IDENTITY_LIMITS.bio}</span>
    </span>
    <span className="ct-identity__select">Linear signature
      <Select value={draft.signatureStyle} onValueChange={(value) => set({ signatureStyle: SignatureStyleSchema.parse(value) as SignatureStyle })}>
        <SelectTrigger size="sm" aria-label="Linear signature"><SelectValue /></SelectTrigger>
        <SelectContent>
          {SignatureStyleSchema.options.map((style) => <SelectItem key={style} value={style}>{SIGNATURE_STYLE_LABEL[style]}</SelectItem>)}
        </SelectContent>
      </Select>
    </span>
    {error ? <p className="ct-error" role="alert">{error}</p> : null}
    <span style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
      <Button variant="ghost" onClick={onDone}>Cancel</Button>
      <Button type="submit" disabled={!patch || busy}>{busy ? "Saving…" : "Save"}</Button>
    </span>
  </form>;
}
