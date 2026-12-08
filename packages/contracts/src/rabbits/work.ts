import { z } from "zod/v4";
import { canonicalSafeLabel } from "#canonical-chat-primitives";

export const RabbitRoleSchema = z.string().trim()
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u)
  .pipe(canonicalSafeLabel(60, 240));

export const RabbitWorkIdentitySchema = z.object({
  email: z.email().max(254).optional(),
  slack: z.string().max(80).regex(/^(?:@[A-Za-z0-9._-]+|[UW][A-Z0-9]+)$/).optional(),
}).strict();
export type RabbitWorkIdentity = z.infer<typeof RabbitWorkIdentitySchema>;

/** Every group needs a value. The gateway applies the same requirements before paging in SQL. */
export const RABBIT_EMPLOYEE_REQUIREMENTS = [["role"], ["email", "slack"]] as const;

export function isRabbitEmployee(profile: { role: string | null; workIdentity: RabbitWorkIdentity | null }): boolean {
  const fields = { role: profile.role, email: profile.workIdentity?.email, slack: profile.workIdentity?.slack };
  return RABBIT_EMPLOYEE_REQUIREMENTS.every((group) => group.some((field) => Boolean(fields[field])));
}
