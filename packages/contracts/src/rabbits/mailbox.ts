import { CollaborationOrganizationIdSchema } from "#collaboration-identity";
import { z } from "zod/v4";

export const MailboxScope = z.strictObject({ organizationId: CollaborationOrganizationIdSchema.optional() });
export const MailService = z.enum(["gmail", "microsoft_outlook"]);
export const MailAddress = z.email().max(254).regex(/^[A-Za-z0-9._+%-]+@[A-Za-z0-9.-]+$/);
const accountKey = z.string().regex(/^[0-9a-f]{32}$/);
export const MailboxChoice = z.strictObject({ key: accountKey, service: MailService, label: z.string().min(1).max(120) });
export const MailboxSelection = z.strictObject({ key: accountKey, service: MailService, address: MailAddress, send: z.boolean() });
export const EmployeeMailboxState = z.strictObject({
  revision: z.number().int().nonnegative(), binding: MailboxSelection.nullable(),
});
export const MailboxUpdate = z.strictObject({ baseRevision: z.number().int().nonnegative(), selection: MailboxSelection.nullable() });
export const MailIdentities = z.strictObject({ key: accountKey });
export const MailboxMessage = z.strictObject({ id: z.string().min(1).max(512), sent: z.boolean().optional(), from: z.string().max(512),
  subject: z.string().max(500), text: z.string().max(6000) });
export const MailboxInbox = z.strictObject({ messages: z.array(MailboxMessage).max(10) });
export type EmployeeMailboxState = z.infer<typeof EmployeeMailboxState>;
export type MailboxSelection = z.infer<typeof MailboxSelection>;
export type MailboxChoice = z.infer<typeof MailboxChoice>;
export type MailboxMessage = z.infer<typeof MailboxMessage>;
