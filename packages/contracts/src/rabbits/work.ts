import { z } from "zod/v4";
import { canonicalSafeLabel } from "#canonical-chat-primitives";
import { RabbitComputerIdSchema } from "#rabbits/ids";

export const RabbitRoleSchema = z.string().trim()
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u)
  .pipe(canonicalSafeLabel(60, 240));

export const RABBIT_WORK_IDENTITY_FIELDS = {
  email: { max: 254, pattern: z.regexes.email },
  slack: { max: 80, pattern: /^(?:@[A-Za-z0-9._-]+|[UW][A-Z0-9]+)$/ },
} as const;
const Email = z.email({ pattern: RABBIT_WORK_IDENTITY_FIELDS.email.pattern }).max(RABBIT_WORK_IDENTITY_FIELDS.email.max);
const Slack = z.string().max(RABBIT_WORK_IDENTITY_FIELDS.slack.max).regex(RABBIT_WORK_IDENTITY_FIELDS.slack.pattern);

export const RabbitWorkIdentitySchema = z.object({
  email: Email.optional(),
  slack: Slack.optional(),
}).strict();
export type RabbitWorkIdentity = z.infer<typeof RabbitWorkIdentitySchema>;

/** Only valid identifiers reach the wire, even if a stored value predates validation. */
export function normalizeRabbitWorkIdentity(identity: RabbitWorkIdentity | null): RabbitWorkIdentity | null {
  if (!identity) return null;
  const email = Email.safeParse(identity.email);
  const slack = Slack.safeParse(identity.slack);
  return { ...(email.success ? { email: email.data } : {}), ...(slack.success ? { slack: slack.data } : {}) };
}

/** Every group needs a value. The gateway applies the same requirements before paging in SQL. */
export const RABBIT_EMPLOYEE_REQUIREMENTS = [["role"], ["email", "slack"], ["dedicatedComputer"]] as const;

export function isRabbitEmployee(profile: {
  role: string | null;
  workIdentity: RabbitWorkIdentity | null;
  home: { dedicated: boolean; computerId: string | null };
}): boolean {
  const identity = normalizeRabbitWorkIdentity(profile.workIdentity);
  const fields = {
    role: profile.role, email: identity?.email, slack: identity?.slack,
    dedicatedComputer: profile.home.dedicated && RabbitComputerIdSchema.safeParse(profile.home.computerId).success,
  };
  return RABBIT_EMPLOYEE_REQUIREMENTS.every((group) => group.some((field) => Boolean(fields[field])));
}
