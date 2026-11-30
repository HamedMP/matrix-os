/**
 * The `slack.event` payload the platform forwards from a factory channel
 * (`packages/platform/src/factory/slack/ingress.ts` builds it). All text is
 * untrusted Slack content: it reaches agents only as thread messages or card
 * text, never as commands unless the author is a project member.
 */
import { z } from "zod/v4";
import { FACTORY_LIMITS, FactorySlugSchema, SlackTsSchema, SlackUserIdSchema } from "@matrix-os/contracts/factory";

const utf8Bytes = (value: string) => Buffer.byteLength(value, "utf8");

export const FactorySlackEventPayloadSchema = z.strictObject({
  user: SlackUserIdSchema,
  text: z.string().min(1).refine((value) => utf8Bytes(value) <= FACTORY_LIMITS.messageBytes, "Text is over 8 KiB"),
  ts: SlackTsSchema,
  threadTs: SlackTsSchema.optional(),
  actorId: z.string().regex(/^user_[A-Za-z0-9_-]{1,123}$/).nullable(),
  factoryId: FactorySlugSchema,
  organizationId: z.string().regex(/^org_[A-Za-z0-9_-]{1,124}$/),
  botUserId: SlackUserIdSchema,
  truncated: z.boolean(),
  context: z.array(z.strictObject({ user: SlackUserIdSchema.optional(), text: z.string().max(2_048), ts: SlackTsSchema })).max(20).optional(),
});
export type FactorySlackEventPayload = z.infer<typeof FactorySlackEventPayloadSchema>;

export const FACTORY_SLACK_EVENT_KINDS = ["app_mention", "message"] as const;
export type FactorySlackEventKind = (typeof FACTORY_SLACK_EVENT_KINDS)[number];

/** Slack's message markup to plain text: entities decoded once, the leading bot mention removed. */
export function slackTextToPlain(text: string, botUserId: string): string {
  const withoutMention = text.replace(new RegExp(`^\\s*<@${botUserId}(\\|[^>]*)?>[\\s,:]*`), "");
  return withoutMention
    .replace(/<@([UW][A-Z0-9]+)(\|[^>]*)?>/g, "@$1")
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")
    .trim();
}
