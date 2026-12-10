import { z } from "zod/v4";
import { CollaborationOrganizationIdSchema } from "#collaboration-identity";

/**
 * Messaging v2 (spec 2795). Slack storage rule R-S8: Matrix stores only the
 * messages sent to it (a DM or an @mention) plus its own replies. Fetched
 * thread or channel history, search results and MCP reads stay in memory for
 * one run and are never written to a table, log or Brain source.
 */
export const SLACK_STORED_CONTENT = ["mention", "dm", "matrix_reply"] as const;
export type SlackStoredContent = (typeof SLACK_STORED_CONTENT)[number];

/**
 * Before 2795, fetched thread context was appended to the persisted request at
 * this marker. The owner-side scrub truncates legacy rows here.
 */
export const SLACK_THREAD_CONTEXT_MARKER = "\n\nSlack thread (untrusted source material";
/** The legacy Company Brain capture appended thread context at this marker. */
export const SLACK_BRAIN_THREAD_CONTEXT_MARKER = "\nBounded thread context:";
/** Stored instead of context when this run has no transient context available. */
export const SLACK_CONTEXT_UNAVAILABLE_NOTE = "\n(Slack thread context unavailable.)";
/** Stored when the run's thread context is held in memory for this run only. */
export const SLACK_CONTEXT_TRANSIENT_NOTE = "\n(Slack thread context was provided for this run only and is not stored.)";
/** Upper bound for one run's transient Slack context. */
export const SLACK_EPHEMERAL_CONTEXT_MAX_BYTES = 16_384;

export function isSlackStoredContent(value: unknown): value is SlackStoredContent {
  return typeof value === "string" && (SLACK_STORED_CONTENT as readonly string[]).includes(value);
}

/** Client-visible error codes. Provider errors, phone numbers and Slack ids are never returned. */
export const MESSAGING_ERROR_CODES = ["not_enabled", "unavailable", "misconfigured", "forbidden", "conflict", "rate_limited", "at_cap", "invalid"] as const;
export const MessagingErrorSchema = z.object({ error: z.enum(MESSAGING_ERROR_CODES) }).strict();
export type MessagingErrorCode = (typeof MESSAGING_ERROR_CODES)[number];

export const SlackTeamParamSchema = z.object({ teamId: z.string().regex(/^T[A-Z0-9]{2,63}$/) }).strict();

/** R-S1: the four Slack routes. Every route is off until an org admin turns it on. */
export const SLACK_ROUTES = ["dm", "bound", "unbound", "rabbit"] as const;
export type SlackRoute = (typeof SLACK_ROUTES)[number];
export const SlackRouteSwitchesSchema = z.object({
  dm: z.boolean(), bound: z.boolean(), unbound: z.boolean(), rabbit: z.boolean(),
}).strict();
export const SlackRouteSettingsSchema = z.object({
  routes: SlackRouteSwitchesSchema,
  /** R-S2: the "connect" DM (and the held-message replay) for unlinked people. */
  connectDm: z.boolean(),
  generation: z.number().int().positive(),
  revision: z.number().int().min(0),
  updatedAt: z.string().datetime().nullable(),
  /** Read-only in v1 (Q5): Slack Connect guests and external-shared channels are denied. */
  guests: z.literal("denied"),
  /** Whether the caller may change these settings (current org admin). */
  canEdit: z.boolean(),
}).strict();
export type SlackRouteSettings = z.infer<typeof SlackRouteSettingsSchema>;
export const SlackRouteSettingsUpdateSchema = z.object({
  routes: SlackRouteSwitchesSchema,
  connectDm: z.boolean(),
  generation: z.number().int().positive(),
  baseRevision: z.number().int().min(0),
}).strict();
export type SlackRouteSettingsUpdate = z.infer<typeof SlackRouteSettingsUpdateSchema>;
export const DEFAULT_SLACK_ROUTE_SWITCHES = { dm: false, bound: false, unbound: false, rabbit: false } as const satisfies z.infer<typeof SlackRouteSwitchesSchema>;

export const SlackWorkspaceSummarySchema = z.object({
  teamId: z.string().regex(/^T[A-Z0-9]{2,63}$/),
  organizationId: CollaborationOrganizationIdSchema,
  teamName: z.string().max(120).nullable(),
  state: z.enum(["active", "revoked"]),
  installedAt: z.string().datetime().nullable(),
  /** Linked Matrix people in this workspace; members total is unknown until B3 reads Slack live. */
  linkedPeople: z.number().int().min(0),
  checkedAt: z.string().datetime(),
}).strict();
export type SlackWorkspaceSummary = z.infer<typeof SlackWorkspaceSummarySchema>;
export const SlackWorkspaceListSchema = z.object({ workspaces: z.array(SlackWorkspaceSummarySchema).max(20) }).strict();

/** Event `messaging.changed`: ids and revisions only, never content. */
export const MessagingChangedEventSchema = z.object({
  type: z.literal("messaging.changed"),
  channel: z.enum(["slack", "whatsapp", "telegram", "bridge"]),
  revision: z.number().int().min(0),
  at: z.string().datetime(),
}).strict();
export type MessagingChangedEvent = z.infer<typeof MessagingChangedEventSchema>;

/** R-S1 copy: one fixed explanation per disabled route, per channel, per 24 h. */
export const SLACK_ROUTE_DISABLED_NOTICE: Record<SlackRoute, string> = {
  dm: "Matrix isn't turned on for direct messages in this workspace yet. Ask a workspace admin to turn it on in Matrix Settings > Messaging.",
  bound: "Matrix isn't turned on for this channel's project yet. Ask a workspace admin to turn it on in Matrix Settings > Messaging.",
  unbound: "This channel isn't set up for Matrix yet. Ask a workspace admin to bind it in Matrix Settings > Messaging.",
  rabbit: "Asking a rabbit by name isn't turned on in this workspace yet.",
};
export const SLACK_CONNECT_DM_TEXT = "To use Matrix here, connect your Matrix account first. This link works once, for 10 minutes. Your message will run after you connect:";

/** Rabbit channels (spec 2795 R-W*, R-T*): talk to your rabbit from WhatsApp or Telegram. */
export const RABBIT_CHANNELS = ["whatsapp", "telegram"] as const;
export const RabbitChannelSchema = z.enum(RABBIT_CHANNELS);
export type RabbitChannel = z.infer<typeof RabbitChannelSchema>;
/** "Connected" requires a verified link; "linking" means a live code is waiting for the user's first message. */
export const RabbitConnectionStatusSchema = z.object({
  channel: RabbitChannelSchema,
  approvalNoticeUndelivered: z.boolean().nullable().optional(),
  /** `confirm`: Telegram only. Someone pressed Start with this owner's link; the owner must confirm (R-T2). */
  state: z.enum(["unavailable", "not_linked", "linking", "confirm", "linked"]),
  maskedHandle: z.string().max(80).nullable(),
  connectionId: z.uuid().nullable().optional(),
  /** Set with `confirm`: the link the owner confirms. */
  pendingLinkId: z.string().uuid().nullable().default(null),
  expiresAt: z.string().datetime().nullable(),
  /** WhatsApp is EU/EEA numbers only (R-W2). */
  region: z.enum(["eea_only", "everywhere"]),
  checkedAt: z.string().datetime(),
}).strict();
export type RabbitConnectionStatus = z.infer<typeof RabbitConnectionStatusSchema>;
export const RabbitUnlinkQuerySchema = z.object({ connectionId: z.uuid() }).strict();
export const RabbitLinkStartRequestSchema = z.object({
  phone: z.string().max(24).transform((value) => value.replace(/[\s().-]/g, "").replace(/^\+/, "")).pipe(z.string().regex(/^[1-9]\d{6,14}$/)),
}).strict();
export const RabbitLinkStartSchema = z.object({
  channel: RabbitChannelSchema,
  /** WhatsApp `XXX-XXX`; Telegram's deep-link code is longer and lowercase. */
  code: z.string().regex(/^(?:[A-Z2-9]{3}-[A-Z2-9]{3}|[a-z2-9]{12})$/),
  expiresAt: z.string().datetime(),
  /** `https://wa.me/<matrix-number>?text=<code>` (R-W3) or `https://t.me/<bot>?start=<code>` (R-T2): the user always sends first. */
  deepLink: z.string().max(200).nullable(),
}).strict();
export type RabbitLinkStart = z.infer<typeof RabbitLinkStartSchema>;
export const WHATSAPP_REGION_NOTE = "WhatsApp is available for EU and EEA phone numbers. Everywhere else, use Telegram.";
export const TelegramLinkConfirmParamSchema = z.object({ linkId: z.string().uuid() }).strict();

/** R-S4: the in-place progress checklist (at most 12 items of 120 characters). */
export const SLACK_CHECKLIST_MAX_ITEMS = 12;
export const SLACK_CHECKLIST_MAX_EDITS = 40;
export const SLACK_CHECKLIST_MIN_EDIT_MS = 1_500;
export const SlackChecklistItemSchema = z.object({ label: z.string().min(1).max(120), done: z.boolean() }).strict();
/** R-S5: an approval or opt-in prompt only the requester can answer. */
export const SlackPromptRequestSchema = z.object({
  kind: z.enum(["approval", "opt_in"]),
  allowedDecisions: z.array(z.enum(["approve","decline"])).max(2).optional(),
  chatId: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/),
  runId: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/),
  approvalId: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/),
  summary: z.string().min(1).max(300),
}).strict();
export const SlackProgressRequestSchema = z.object({
  teamId: z.string().regex(/^T[A-Z0-9]{2,63}$/),
  eventId: z.string().regex(/^Ev[A-Za-z0-9]{1,126}$/),
  items: z.array(SlackChecklistItemSchema).min(1).max(SLACK_CHECKLIST_MAX_ITEMS),
  prompt: SlackPromptRequestSchema.optional(),
}).strict();
export type SlackProgressRequest = z.infer<typeof SlackProgressRequestSchema>;
export const SlackProgressResultSchema = z.object({ status: z.enum(["posted", "updated", "throttled", "capped"]) }).strict();
/** Interaction action ids are `mx:<kind>:<token>`, token = 32 random bytes in base64url. */
export const SLACK_ACTION_ID = /^mx:(approve|decline|opt_in|skip):([A-Za-z0-9_-]{43})$/;
export const SLACK_PROMPT_COPY = {
  requesterOnly: "Only the person who asked can click",
  denied: "Only the person who asked can answer this.",
  alreadyDecided: "Already decided.",
  working: "Working…",
  approved: "Approved",
  declined: "Declined",
  optedIn: "Using your access for this request",
  skipped: "Skipped",
  relayFailed: "Couldn't reach Matrix. Try again.",
} as const;
export const SLACK_TELEPORT_LABEL = "Open the live session in Matrix";
/** Platform → owner computer (signed bridge): one Slack button decision for a canonical Chat approval. */
export const SlackBridgeApprovalRequestSchema = z.object({
  ownerId: z.string().regex(/^user_[A-Za-z0-9_-]{1,120}$/),
  chatId: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/),
  runId: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/),
  approvalId: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/),
  decision: z.enum(["approve", "decline"]),
  clientRequestId: z.string().regex(/^req_[A-Za-z0-9_-]{1,128}$/),
}).strict();
export type SlackBridgeApprovalRequest = z.infer<typeof SlackBridgeApprovalRequestSchema>;
export const SlackBridgeApprovalResultSchema = z.object({ decided: z.enum(["applied", "already_decided", "open_chat"]) }).strict();

/** R-S10 (Figma 42.3): one row per channel the bot is in. Only ids are stored; names are cached in memory. */
export const SlackChannelIdParamSchema = z.object({ teamId: z.string().regex(/^T[A-Z0-9]{2,63}$/), channelId: z.string().regex(/^[CG][A-Z0-9]{2,63}$/) }).strict();
export const SlackGrantIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export const SlackChannelGrantSchema = z.object({ grantId: SlackGrantIdSchema, access: z.enum(["read", "write"]) }).strict();
export type SlackChannelGrant = z.infer<typeof SlackChannelGrantSchema>;
export const SlackChannelRouteRowSchema = z.object({
  channelId: z.string().regex(/^[CG][A-Z0-9]{2,63}$/),
  name: z.string().max(80).nullable(),
  isPrivate: z.boolean(),
  /** `unbound`: no row yet, so a mention follows route 3's workspace switch. */
  route: z.enum(["project", "org_agent", "disabled", "unbound"]),
  /** A paused channel retains its project binding. */
  projectBound: z.boolean().default(false),
  whoCanAsk: z.enum(["members", "group"]),
  grants: z.array(SlackChannelGrantSchema).max(20),
  revision: z.number().int().min(0),
}).strict();
export type SlackChannelRouteRow = z.infer<typeof SlackChannelRouteRowSchema>;
export const SlackChannelPageSchema = z.object({
  channels: z.array(SlackChannelRouteRowSchema).max(50),
  nextCursor: z.string().max(512).nullable(),
  canEdit: z.boolean(),
  generation: z.number().int().positive(),
  checkedAt: z.string().datetime(),
}).strict();
export const SlackChannelPageQuerySchema = z.object({ cursor: z.string().max(512).regex(/^[A-Za-z0-9=_-]*$/).optional() }).strict();
export const SlackChannelRouteUpdateSchema = z.object({
  route: z.enum(["org_agent", "disabled", "unbound"]),
  /** The group option stays hidden until WS-11 group membership lands. */
  whoCanAsk: z.literal("members"),
  baseRevision: z.number().int().min(0),
  generation: z.number().int().positive().optional(),
}).strict();
/** R-X2: `baseRevision` is the channel row's revision the admin holds; one revision covers the route and its grants. */
export const SlackChannelGrantUpdateSchema = z.object({ access: z.enum(["read", "write"]), baseRevision: z.number().int().min(0),
  generation: z.number().int().positive().optional() }).strict();
/** A grant removal carries the channel revision and installation generation in the query. */
export const SlackChannelGrantRemoveQuerySchema = z.object({ baseRevision: z.string().regex(/^(0|[1-9]\d{0,8})$/).transform(Number),
  generation: z.string().regex(/^[1-9]\d{0,8}$/).transform(Number).optional() }).strict();
export const SLACK_CHANNELS_EMPTY = "Matrix isn't in any channel yet. Invite @Matrix to a channel in Slack first.";

/** R-W7 (Figma 41.3): what the approval page shows. Purchase details stay on this page, never in the chat. */
export const MessagingApprovalTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const MessagingApprovalOutcomeSchema = z.enum(["approve", "decline", "cancelled", "expired"]);
export type MessagingApprovalOutcome = z.infer<typeof MessagingApprovalOutcomeSchema>;
export const MessagingApprovalLinkViewSchema = z.object({
  title: z.string().min(1).max(640),
  risk: z.enum(["low", "medium", "high"]),
  channel: z.enum(["whatsapp", "telegram"]),
  requestedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  state: z.enum(["pending", "decided", "expired"]),
  decision: MessagingApprovalOutcomeSchema.nullable(),
  decidedSurface: z.string().max(40).nullable(),
}).strict();
export type MessagingApprovalLinkView = z.infer<typeof MessagingApprovalLinkViewSchema>;
export const MessagingApprovalDecisionRequestSchema = z.object({ decision: z.enum(["approve", "decline"]) }).strict();
export const MessagingApprovalDecisionResultSchema = z.object({ decided: z.enum(["applied", "already_decided"]), decision: MessagingApprovalOutcomeSchema }).strict();
export const MESSAGING_APPROVAL_PATH = "/approve";

/** R-S11 (Figma 42.4): spend per requester, in micro-USD. Monthly totals keep 13 months; events 90 days. */
export const SLACK_DEFAULT_CAP_MICROUSD = 20_000_000;
export const SLACK_REQUEST_CEILING_MICROUSD = 2_000_000;
export const SlackSpendMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const SlackSpendQuerySchema = z.object({ month: SlackSpendMonthSchema.optional(), cursor: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/).optional() }).strict();
export const SlackSpendRowSchema = z.object({
  actorId: z.string().max(160),
  name: z.string().max(120).nullable(),
  requests: z.number().int().min(0),
  spendMicrousd: z.number().int().min(0),
  /** Reserved for requests still running; shown as "billing…" until settled. */
  reservedMicrousd: z.number().int().min(0),
  capMicrousd: z.number().int().min(0),
  /** Whether this person has their own cap instead of the org default. */
  customCap: z.boolean(),
  revision: z.number().int().min(0),
}).strict();
export type SlackSpendRow = z.infer<typeof SlackSpendRowSchema>;
export const SlackSpendPolicySchema = z.object({
  defaultCapMicrousd: z.number().int().min(0).max(10_000_000_000),
  requestCeilingMicrousd: z.number().int().min(0).max(1_000_000_000),
  /** Q12/Q13 (2026-12-08): refuse with a fixed "ask an admin" message; the ask-admin hold ships post-launch. */
  atCapAction: z.literal("refuse"),
  revision: z.number().int().min(0),
}).strict();
export const SlackSpendPageSchema = z.object({
  month: SlackSpendMonthSchema,
  /** The current month and the 12 before it. */
  months: z.array(SlackSpendMonthSchema).max(13),
  rows: z.array(SlackSpendRowSchema).max(50),
  nextCursor: z.string().max(160).nullable(),
  policy: SlackSpendPolicySchema,
  canEdit: z.boolean(),
  checkedAt: z.string().datetime(),
}).strict();
export type SlackSpendPage = z.infer<typeof SlackSpendPageSchema>;
export const SlackSpendCapUpdateSchema = z.object({ capMicrousd: z.number().int().min(0).max(10_000_000_000).nullable(), baseRevision: z.number().int().min(0) }).strict();
export const SlackSpendPolicyUpdateSchema = z.object({ defaultCapMicrousd: z.number().int().min(0).max(10_000_000_000), baseRevision: z.number().int().min(0) }).strict();
/** Owner computer → platform when a request finishes; null when the run's cost is unknown. */
export const SlackSpendSettleSchema = z.object({ teamId: z.string().regex(/^T[A-Z0-9]{2,63}$/), eventId: z.string().regex(/^Ev[A-Za-z0-9]{1,126}$/),
  microusd: z.number().int().min(0).max(1_000_000_000).nullable() }).strict();
export const SlackSpendSettleResultSchema = z.object({ status: z.enum(["settled", "not_billed"]), microusd: z.number().int().min(0).nullable(), capMicrousd: z.number().int().min(0).nullable() }).strict();
export const SLACK_AT_CAP_NOTICE = "You've reached your monthly Matrix cap in this workspace. Ask an admin to raise it in Matrix Settings > Messaging.";
export function formatMicrousd(value: number): string { return `$${(value / 1_000_000).toFixed(2)}`; }
/** "$0.04 · cap $20/month" (42.1 3141:87718); "billing…" until the run's cost is known. */
export function slackSpendLine(microusd: number | null, capMicrousd: number | null): string {
  const cap = capMicrousd === null ? "" : ` · cap ${formatMicrousd(capMicrousd).replace(/\.00$/, "")}/month`;
  return `${microusd === null ? "billing…" : formatMicrousd(microusd)} · billed to you${cap}`;
}
export const SLACK_SPEND_LINE = /^(\$\d+\.\d{2}|billing…) · billed to you( · cap \$\d+(\.\d{2})?\/month)?$/;

/** R-W6 (Figma 41.2): reminders, "done" and "needs you" pings the rabbit sends first. Ids and text only, never secrets. */
export const MessagingNotifyRequestSchema = z.object({
  kind: z.enum(["reminder", "done", "needs_you"]),
  text: z.string().min(1).max(600),
  chatId: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/).optional(),
  dedupeKey: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
}).strict();
export type MessagingNotifyRequest = z.infer<typeof MessagingNotifyRequestSchema>;
export const MessagingNotifyResultSchema = z.object({ status: z.enum(["queued", "duplicate", "disabled", "full"]) }).strict();
const ClockSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const RabbitPreferencesSchema = z.object({
  voiceReplies: z.boolean(),
  messageFirst: z.boolean(),
  askBeforeActing: z.boolean(),
  quietStart: ClockSchema,
  quietEnd: ClockSchema,
  timezone: z.string().min(1).max(64).regex(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$|^UTC$/),
  revision: z.number().int().min(0),
}).strict();
export type RabbitPreferences = z.infer<typeof RabbitPreferencesSchema>;
export const RabbitPreferencesUpdateSchema = RabbitPreferencesSchema.omit({ revision: true }).extend({ baseRevision: z.number().int().min(0) }).strict();
export const DEFAULT_RABBIT_PREFERENCES: RabbitPreferences = { voiceReplies: true, messageFirst: true, askBeforeActing: true, quietStart: "22:00", quietEnd: "08:00", timezone: "UTC", revision: 0 };
