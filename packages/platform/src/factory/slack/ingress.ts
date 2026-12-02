/**
 * Factory channel ingress on `POST /webhooks/slack/events` (spec 2730 "Slack
 * factory path"). Mounted before the company Slack routes: an event in an
 * enabled factory channel is forwarded to the owner's main computer as a
 * `slack.event` relay message; every other event (including any request this
 * module cannot authenticate) falls through unchanged to today's handling.
 *
 * Forwarded: `app_mention`, and `message` with no subtype, not from a bot and
 * not mentioning the bot (its `app_mention` twin carries it). 2xx goes back to
 * Slack only after the relay accepted, so Slack redelivers otherwise; the
 * coordinator dedupes on the message ts.
 */
import { Hono, type Context, type Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { FACTORY_LIMITS, FactoryRelayMessageSchema } from "@matrix-os/contracts/factory";
import { decryptSlackToken, verifySlackSignature } from "../../slack/security.js";
import { SlackAppIdSchema, SlackChannelIdSchema, SlackTeamIdSchema, SlackTimestampSchema, SlackUserIdSchema, type SlackInstallation } from "../../slack/types.js";
import type { FactorySlackRepository } from "./repository.js";
import type { FactorySlackEventMessage, FactorySlackEventPayload, PlatformFactorySlackDeps } from "./types.js";

export const SLACK_EVENTS_PATH = "/webhooks/slack/events";
const MAX_BODY_BYTES = 256 * 1024;
const MAX_ACTIVE = 256;
/** Slack expects an answer within 3 s; past this Slack redelivers and the coordinator dedupes. */
const INGRESS_DEADLINE_MS = 2_500;
const CONTEXT_MESSAGES = 20;
const CONTEXT_BYTES = 16 * 1024;

const EventSchema = z.object({
  type: z.string().max(80), user: SlackUserIdSchema.optional(), channel: SlackChannelIdSchema.optional(),
  text: z.string().max(40_000).optional(), ts: SlackTimestampSchema.optional(), thread_ts: SlackTimestampSchema.optional(),
  is_ext_shared: z.boolean().optional(), user_team: SlackTeamIdSchema.optional(), bot_id: z.string().max(128).optional(),
  subtype: z.string().max(80).optional(),
}).passthrough();
const EnvelopeSchema = z.object({
  type: z.literal("event_callback"), api_app_id: SlackAppIdSchema, team_id: SlackTeamIdSchema,
  event_id: z.string().regex(/^Ev[A-Za-z0-9]{1,126}$/), is_ext_shared_channel: z.boolean().optional(), event: EventSchema,
}).passthrough();

export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return { text, truncated: false };
  let cut = Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
  // A cut inside a multi-byte character decodes to U+FFFD; drop it.
  if (cut.endsWith("�")) cut = cut.slice(0, -1);
  return { text: cut, truncated: true };
}

export interface FactorySlackIngress {
  routes: Hono;
  close(): Promise<void>;
}

export function createFactorySlackIngress(deps: PlatformFactorySlackDeps & { repository: FactorySlackRepository }): FactorySlackIngress {
  const routes = new Hono();
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((message: string) => console.warn(`[factory-slack] ${message}`));
  const active = new Set<Promise<unknown>>();
  let closed = false;

  routes.post(SLACK_EVENTS_PATH,
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "Request too large" }, 413) }),
    async (c, next) => {
      const body = await c.req.text();
      // Hand the downstream Slack routes a fresh, unread request with the same bytes.
      c.req.raw = new Request(c.req.raw.url, { method: c.req.raw.method, headers: c.req.raw.headers, body });
      const decision = await classify(c, body);
      if (decision.kind === "pass") return passThrough(next);
      if (decision.kind === "drop") return c.json({ received: true });
      if (closed || active.size >= MAX_ACTIVE) return unavailable(c);
      const controller = new AbortController();
      const operation = forward(decision, controller.signal);
      active.add(operation);
      void operation.then(() => active.delete(operation), () => active.delete(operation));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), INGRESS_DEADLINE_MS); });
      try {
        const outcome = await Promise.race([operation, deadline]);
        if (outcome === "timeout") { controller.abort(); log("forward deadline passed"); return unavailable(c); }
        return outcome ? c.json({ received: true }) : unavailable(c);
      } finally { if (timer) clearTimeout(timer); }
    });

  async function passThrough(next: Next): Promise<void> { await next(); }

  type Decision =
    | { kind: "pass" }
    | { kind: "drop" }
    | { kind: "forward"; ownerId: string; installation: SlackInstallation; message: Omit<FactorySlackEventMessage, "payload">; payload: FactorySlackEventPayload };

  async function classify(c: Context, body: string): Promise<Decision> {
    if (!verifySlackSignature({ secret: deps.config.signingSecret, body, timestamp: c.req.header("x-slack-request-timestamp"),
      signature: c.req.header("x-slack-signature"), now: now() })) return { kind: "pass" };
    let payload: unknown;
    try { payload = JSON.parse(body); } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) log("event parse failed");
      return { kind: "pass" };
    }
    const envelope = EnvelopeSchema.safeParse(payload);
    if (!envelope.success || envelope.data.api_app_id !== deps.config.appId || !envelope.data.event.channel) return { kind: "pass" };
    const { api_app_id: appId, team_id: teamId, event_id: eventId, event } = envelope.data;
    const channel = await deps.repository.findEnabledChannel(appId, teamId, event.channel!);
    if (!channel) return { kind: "pass" };
    const installation = await deps.slackRepository.getInstallation(appId, teamId);
    if (!installation || installation.state !== "active" || installation.organizationId !== channel.organizationId) return { kind: "pass" };
    // A binding outlives its owner's membership: never relay channel traffic to a former member's computer.
    if (!await deps.isCurrentMember({ actorId: channel.ownerId, organizationId: channel.organizationId })) return { kind: "drop" };
    if (envelope.data.is_ext_shared_channel || event.is_ext_shared || (event.user_team && event.user_team !== teamId)) return { kind: "drop" };
    const relevant = event.type === "app_mention" || (event.type === "message" && !event.subtype);
    if (!relevant || event.bot_id || event.subtype || !event.user || event.user === installation.botUserId || !event.ts || !event.text?.trim()) return { kind: "drop" };
    if (event.type === "message" && event.text.includes(`<@${installation.botUserId}>`)) return { kind: "drop" };
    const actorId = await resolveSender(appId, teamId, event.user, installation.organizationId);
    const text = truncateUtf8(event.text, FACTORY_LIMITS.messageBytes);
    return {
      kind: "forward", ownerId: channel.ownerId, installation,
      message: { type: "slack.event", eventId, kind: event.type, teamId, channel: channel.channelId, receivedAt: now().toISOString() },
      payload: {
        user: event.user, text: text.text, ts: event.ts, ...(event.thread_ts && event.thread_ts !== event.ts ? { threadTs: event.thread_ts } : {}),
        actorId, factoryId: channel.factoryId, organizationId: channel.organizationId, botUserId: installation.botUserId, truncated: text.truncated,
      },
    };
  }

  /** The Matrix member a Slack sender acts as: a linked account in this organization that is still a member, else null. */
  async function resolveSender(appId: string, teamId: string, slackUserId: string, organizationId: string): Promise<string | null> {
    const link = await deps.slackRepository.getLink(appId, teamId, slackUserId);
    if (!link || link.organizationId !== organizationId) return null;
    return await deps.isCurrentMember({ actorId: link.actorId, organizationId }) ? link.actorId : null;
  }

  async function forward(decision: Extract<Decision, { kind: "forward" }>, signal: AbortSignal): Promise<boolean> {
    try {
      const payload = { ...decision.payload };
      if (decision.message.kind === "app_mention" && payload.threadTs) {
        const context = await threadContext(decision.installation, decision.message.channel, payload.threadTs, payload.ts, signal);
        if (context.length > 0) payload.context = context;
        // Fetching context waited on Slack: an admin may have disabled or reassigned the channel, the app may have been
        // revoked, the owner may have left, or the sender may have disconnected Slack or left the organization meanwhile.
        // Refuse (Slack redelivers and the event is classified afresh).
        if (!await stillAuthorized(decision)) { log("factory channel changed while fetching context"); return false; }
      }
      const parsed = FactoryRelayMessageSchema.safeParse({ ...decision.message, payload });
      if (!parsed.success || parsed.data.type !== "slack.event") { log("event does not fit the relay contract"); return true; }
      signal.throwIfAborted();
      const result = await deps.forwardToOwner({ ownerId: decision.ownerId, message: parsed.data, signal });
      if (result.status >= 200 && result.status < 300) return true;
      log(`main computer refused the event (status ${result.status})`);
      return false;
    } catch (error: unknown) {
      log(`forward failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      return false;
    }
  }

  /** The binding, installation, owner membership and sender identity `classify` relied on are all still current. */
  async function stillAuthorized(decision: Extract<Decision, { kind: "forward" }>): Promise<boolean> {
    const { installation, message, payload } = decision;
    const channel = await deps.repository.findEnabledChannel(installation.appId, message.teamId, message.channel);
    if (!channel || channel.ownerId !== decision.ownerId || channel.factoryId !== payload.factoryId || channel.organizationId !== payload.organizationId) return false;
    const current = await deps.slackRepository.getInstallation(installation.appId, message.teamId);
    if (!current || current.state !== "active" || current.generation !== installation.generation || current.organizationId !== channel.organizationId) return false;
    if (!await deps.isCurrentMember({ actorId: channel.ownerId, organizationId: channel.organizationId })) return false;
    // The gateway grants member rights from `actorId`; a sender who unlinked or left must not keep them.
    return await resolveSender(installation.appId, message.teamId, payload.user, current.organizationId) === payload.actorId;
  }

  async function threadContext(installation: SlackInstallation, channelId: string, threadTs: string, ts: string, signal: AbortSignal) {
    const messages: Array<{ user?: string; text: string; ts: string }> = [];
    try {
      const token = decryptSlackToken(installation.encryptedBotToken, deps.config.tokenEncryptionKey, `${installation.appId}:${installation.teamId}`);
      let cursor: string | undefined;
      for (let page = 0; page < 2; page += 1) {
        const result = await deps.api.replies({ token, channelId, ts: threadTs, ...(cursor ? { cursor } : {}), signal });
        for (const item of result.messages) {
          if (item.ts === ts || !item.text) continue;
          messages.push({ ...(item.user ? { user: item.user } : {}), text: truncateUtf8(item.text, 2_048).text, ts: item.ts });
        }
        if (!result.hasMore || !result.nextCursor) break;
        cursor = result.nextCursor;
      }
    } catch (error: unknown) {
      if (signal.aborted) throw error;
      log(`thread context unavailable: ${error instanceof Error ? error.name : "UnknownError"}`);
      return [];
    }
    const recent = messages.slice(-CONTEXT_MESSAGES);
    while (recent.length > 0 && Buffer.byteLength(JSON.stringify(recent), "utf8") > CONTEXT_BYTES) recent.shift();
    return recent;
  }

  function unavailable(c: Context) {
    c.header("Cache-Control", "no-store");
    return c.json({ error: "Slack unavailable" }, 503);
  }

  return {
    routes,
    async close() { closed = true; await Promise.allSettled([...active]); },
  };
}
