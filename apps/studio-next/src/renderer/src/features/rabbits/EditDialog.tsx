import { useEffect, useState } from "react";
import type { RabbitPatchRequest, RabbitProfile } from "@matrix-os/contracts/rabbits";
import { notify } from "@/platform/notifications";
import { Button, Dialog, Field, Input, Textarea } from "@matrix-os/studio-ui";
import { rabbitsApi, RabbitsApiError } from "./api";
import { editPatch, type EditForm } from "./edit-model";

/**
 * Edit a rabbit (R.2 "Edit"): career, pronouns, purpose, and the employee fields (role + work email,
 * which make it an AI employee with a mailbox in Team). The Matrix rabbit only takes pronouns.
 */
export function EditRabbitDialog({ open, profile, onClose, onSaved }: { open: boolean; profile: RabbitProfile; onClose(): void; onSaved(): void }) {
  const [form, setForm] = useState<EditForm>(() => formFor(profile));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setForm(formFor(profile)); setError(null); } }, [open, profile]);

  const patch = editPatch(profile, form);
  const save = async () => {
    if (!patch.ok) { setError(patch.error); return; }
    if (Object.keys(patch.value).length === 0) { onClose(); return; }
    setSaving(true);
    try {
      await rabbitsApi.patch(profile.rabbitId, patch.value as Omit<RabbitPatchRequest, "baseRevision">, profile.revision);
      notify({ id: "rabbit-edit", tone: "success", title: `${profile.name} saved` });
      onSaved();
      onClose();
    } catch (failure: unknown) {
      const status = failure instanceof RabbitsApiError ? failure.status : 0;
      setError(status === 409 ? "It changed elsewhere. Close and open it again." : status === 403 ? "A work email can only be set from your signed-in owner session." : "Couldn’t save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const set = (key: keyof EditForm) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const limited = profile.isMatrixRabbit;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Edit ${profile.name}`}
      width={440}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>Save</Button>
        </>
      )}
    >
      <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        {!limited ? <Field label="Career">{(id) => <Input id={id} value={form.career} onChange={set("career")} maxLength={40} data-autofocus />}</Field> : null}
        <Field label="Pronouns" hint="Optional, like they/them.">{(id) => <Input id={id} value={form.pronouns} onChange={set("pronouns")} maxLength={32} {...(limited ? { "data-autofocus": true } : {})} />}</Field>
        {!limited ? (
          <>
            <Field label="Purpose">{(id) => <Textarea id={id} value={form.purpose} onChange={set("purpose")} maxLength={1000} rows={3} />}</Field>
            <Field label="Role" hint="With a work email, it joins Team as an AI employee.">{(id) => <Input id={id} value={form.role} onChange={set("role")} maxLength={60} placeholder="Support lead" />}</Field>
            <Field label="Work email">{(id) => <Input id={id} type="email" value={form.email} onChange={set("email")} maxLength={254} placeholder="pixel@yourcompany.com" />}</Field>
          </>
        ) : null}
        {error ? <span role="alert" className="type-small text-tint-text-failed">{error}</span> : null}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function formFor(profile: RabbitProfile): EditForm {
  return {
    career: profile.career,
    pronouns: profile.pronouns ?? "",
    purpose: profile.purpose ?? "",
    role: profile.role ?? "",
    email: profile.workIdentity?.email ?? "",
  };
}
