import { z } from "zod/v4";
import { canonicalSafeLabel } from "#canonical-chat-primitives";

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
export const RABBIT_EMPLOYEE_REQUIREMENTS = [["role"], ["email", "slack"]] as const;

export function isRabbitEmployee(profile: {
  role: string | null;
  workIdentity: RabbitWorkIdentity | null;
  home?: { dedicated: boolean; computerId: string | null };
}): boolean {
  const identity = normalizeRabbitWorkIdentity(profile.workIdentity);
  const fields = {
    role: profile.role, email: identity?.email, slack: identity?.slack,
  };
  return RABBIT_EMPLOYEE_REQUIREMENTS.every((group) => group.some((field) => Boolean(fields[field])));
}

const WorkTime = (pattern: RegExp) => z.string().regex(pattern);
/** An IANA zone name ("Europe/Stockholm") or UTC. Offsets and abbreviations are refused: they read differently in SQL. */
const RabbitTimeZoneSchema = z.string().max(64).regex(/^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2})$/).refine((zone) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch (error: unknown) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}, { message: "Unknown time zone" });

/**
 * Hatch step 4 "Works": the hours a rabbit's routines may start in, on the listed weekdays (Sunday is 0) in `tz`.
 * A routine due outside them waits and runs once at the next opening. Chats the owner starts are never limited.
 * One span inside a day: `end` is after `start`, and "24:00" ends the day. null on a profile means no limit.
 */
export const RabbitWorkHoursSchema = z.object({
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7)
    .refine((days) => new Set(days).size === days.length, { message: "Days must be unique" })
    .transform((days) => [...days].sort((left, right) => left - right)),
  start: WorkTime(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  end: WorkTime(/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/),
  tz: RabbitTimeZoneSchema,
}).strict().refine((hours) => hours.end > hours.start, { message: "Working hours end after they start" });
export type RabbitWorkHours = z.infer<typeof RabbitWorkHoursSchema>;
