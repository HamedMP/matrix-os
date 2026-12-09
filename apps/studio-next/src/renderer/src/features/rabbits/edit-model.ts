import { RabbitPatchRequestSchema, type RabbitProfile } from "@matrix-os/contracts/rabbits";

export interface EditForm { career: string; pronouns: string; purpose: string; role: string; email: string }

type Patch = Record<string, unknown>;

/**
 * Only the fields that changed, in the shape `PATCH /api/rabbits/:id` takes. Cleared optional fields
 * send null; the Matrix rabbit may change pronouns only (the gateway refuses the rest).
 * Validated with the shared contract so the dialog says what is wrong before it saves.
 */
export function editPatch(profile: RabbitProfile, form: EditForm): { ok: true; value: Patch } | { ok: false; error: string } {
  const patch: Patch = {};
  const text = (value: string) => value.trim();
  const orNull = (value: string) => (text(value) ? text(value) : null);

  if (orNull(form.pronouns) !== (profile.pronouns ?? null)) patch.pronouns = orNull(form.pronouns);
  if (!profile.isMatrixRabbit) {
    if (text(form.career) && text(form.career) !== profile.career) patch.career = text(form.career);
    if (!text(form.career)) return { ok: false, error: "Give it a career." };
    if (orNull(form.purpose) !== (profile.purpose ?? null)) patch.purpose = orNull(form.purpose);
    if (orNull(form.role) !== (profile.role ?? null)) patch.role = orNull(form.role);
    const email = orNull(form.email);
    if (email !== (profile.workIdentity?.email ?? null)) {
      const slack = profile.workIdentity?.slack;
      patch.workIdentity = email || slack ? { ...(email ? { email } : {}), ...(slack ? { slack } : {}) } : null;
    }
  }
  if (Object.keys(patch).length === 0) return { ok: true, value: patch };
  const checked = RabbitPatchRequestSchema.safeParse({ ...patch, baseRevision: profile.revision });
  if (!checked.success) {
    const field = String(checked.error.issues[0]?.path[0] ?? "");
    const label = field === "workIdentity" ? "That work email doesn’t look right." : field === "pronouns" ? "Pronouns can use letters, spaces and /." : "Check the values and try again.";
    return { ok: false, error: label };
  }
  return { ok: true, value: patch };
}
