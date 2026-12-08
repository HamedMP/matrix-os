import { z } from "zod/v4";

/**
 * 81.15 first inbox summary (spec 2793 R-GM-5): a bounded tool result shown
 * as a card in Chat. Three groups of at most 10 items each and a newsletter
 * count. It stays on the owner's computer: never sent to the platform or
 * analytics.
 */
export const INBOX_SUMMARY_GROUP_MAX = 10;

const InboxItemSchema = z.strictObject({
  /** Opaque thread reference on the owner's computer (not a Gmail id shown to anyone else). */
  threadRef: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  from: z.string().min(1).max(120),
  subject: z.string().max(200),
  snippet: z.string().max(200).optional(),
});
export type InboxItem = z.infer<typeof InboxItemSchema>;

const Group = z.array(InboxItemSchema).max(INBOX_SUMMARY_GROUP_MAX);

export const InboxSummarySchema = z.strictObject({
  groups: z.strictObject({ needsReply: Group, waitingOnOthers: Group, fyi: Group }),
  newsletterCount: z.number().int().min(0).max(100_000),
  generatedAt: z.iso.datetime(),
});
export type InboxSummary = z.infer<typeof InboxSummarySchema>;
