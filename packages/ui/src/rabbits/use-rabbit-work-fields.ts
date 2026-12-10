import { useCallback, useState } from "react";
import { RabbitRoleSchema, RabbitWorkIdentitySchema, type RabbitPatchRequest } from "@matrix-os/contracts/rabbits";

type WorkPatch = Pick<RabbitPatchRequest, "role" | "workIdentity">;

export const RABBIT_WORK_INPUTS = [
  { field: "role", label: "Role", maxLength: 60, message: "Enter a role up to 60 characters." },
  { field: "email", label: "Work email", maxLength: 254, message: "Enter a valid email address." },
  { field: "slack", label: "Slack", maxLength: 80, placeholder: "@handle or member ID", message: "Enter a Slack @handle or member ID." },
] as const;

type WorkField = (typeof RABBIT_WORK_INPUTS)[number]["field"];
const schemas = { role: RabbitRoleSchema.optional(), ...RabbitWorkIdentitySchema.shape };

function parse(field: WorkField, value: string) {
  return schemas[field].safeParse(value.trim() || undefined);
}

/** Keep in-progress text visible. Only validated values enter draft or profile autosave. */
export function useRabbitWorkFields(fields: WorkPatch, edit: (fields: WorkPatch) => void) {
  const [raw, setRaw] = useState<Partial<Record<WorkField, string>>>({});
  const stored = { role: fields.role ?? "", email: fields.workIdentity?.email ?? "", slack: fields.workIdentity?.slack ?? "" };
  const value = (field: WorkField) => raw[field] ?? stored[field];
  const error = (field: WorkField) => !parse(field, value(field)).success;

  function change(field: WorkField, text: string) {
    const parsed = parse(field, text);
    const normalized = parsed.success ? parsed.data ?? "" : undefined;
    setRaw((current) => ({ ...current, [field]: text === normalized ? undefined : text }));
    if (normalized === undefined || normalized === stored[field]) return;
    if (field === "role") {
      edit({ role: normalized || null });
      return;
    }
    // The API replaces the identity as a whole. Carry forward the other validated address.
    const email = field === "email" ? normalized : stored.email;
    const slack = field === "slack" ? normalized : stored.slack;
    edit({ workIdentity: email || slack ? { ...(email ? { email } : {}), ...(slack ? { slack } : {}) } : null });
  }

  function blur(field: WorkField) {
    if (raw[field] !== undefined && !error(field)) setRaw((current) => ({ ...current, [field]: undefined }));
  }

  const reset = useCallback(() => setRaw({}), []);
  return { value, error, change, blur, reset, invalid: RABBIT_WORK_INPUTS.some(({ field }) => error(field)) };
}

export type RabbitWorkEditor = ReturnType<typeof useRabbitWorkFields>;
