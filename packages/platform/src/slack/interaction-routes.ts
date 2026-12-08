import { randomBytes, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely } from "kysely";
import { z } from "zod/v4";
import { SLACK_ACTION_ID, SLACK_PROMPT_COPY } from "@matrix-os/contracts";
import { authorizeSlackDestination } from "./destination-authority.js";
import { decryptSlackToken, verifySlackSignature } from "./security.js";
import { SlackAppIdSchema, SlackChannelIdSchema, SlackTeamIdSchema, SlackUserIdSchema, type SlackReplyDestination } from "./types.js";
import type { SlackAppRouteOptions } from "./routes.js";
import { SLACK_ROUTES_FLAG, type MessagingFeatureGate } from "../messaging-rabbit/feature-gate.js";
import { hashSlackActionToken, promptBlocks, type SlackProgressDatabase } from "./progress-routes.js";

export type SlackDecision = "approve" | "decline" | "opt_in" | "skip";
export interface SlackDecisionRelay {
  /** Deliver one decision to the owner computer's canonical approval writer; "already_decided" when another surface won (R-X3). */
  (input: { appId: string; teamId: string; eventId: string; ownerId: string; chatId: string; runId: string; approvalId: string;
    decision: SlackDecision; destination: SlackReplyDestination; signal: AbortSignal }): Promise<"applied" | "already_decided">;
}

const PayloadSchema = z.object({
  type: z.literal("block_actions"),
  api_app_id: SlackAppIdSchema,
  team: z.object({ id: SlackTeamIdSchema }).passthrough(),
  user: z.object({ id: SlackUserIdSchema }).passthrough(),
  channel: z.object({ id: SlackChannelIdSchema }).passthrough().optional(),
  actions: z.array(z.object({ action_id: z.string().max(120) }).passthrough()).min(1).max(5),
}).passthrough();
const LEASE_MS = 30_000;
/** Shorter than the lease, so a relay normally ends before another attempt may claim the prompt. */
const RELAY_TIMEOUT_MS = 20_000;
const RECOVERY_BATCH = 25;
type Prompt = SlackProgressDatabase["slack_interaction_prompts"];

/** Slack notices and edits waiting to be sent. Past the cap a notice is skipped; a decision never is. */
export const SLACK_INTERACTION_FOLLOW_UPS = 256;
/** Relays started straight from a click. Past the cap the claimed decision waits for `recoverInteractions()`. */
export const SLACK_INTERACTION_RELAYS = 64;

/**
 * Spec 2795 B2 (R-S5, R-X3): `POST /webhooks/slack/interactions`. Verifies the raw-body signature and app,
 * counts a click only from the requester's own Slack user, and records the decision exactly once before
 * answering 200 inside Slack's 3 s budget.
 *
 * The claimed row (`deciding`, with its decision, claim token and lease) is the durable work record. A relay
 * runs right after the click when a slot is free; `recoverInteractions()` relays every claim whose lease
 * ran out (restart, crash, no free slot). Each relay re-checks the requester's live link and destination
 * immediately before it calls the owner computer, and each settlement names its claim token.
 */
export function createSlackInteractionRoutes(options: SlackAppRouteOptions & { db: Kysely<SlackProgressDatabase>; relayDecision: SlackDecisionRelay; gate?: MessagingFeatureGate;
  relayCapacity?: number }) {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  const relayCapacity = options.relayCapacity ?? SLACK_INTERACTION_RELAYS;
  const inFlight = new Set<Promise<void>>();
  const relays = new Set<Promise<void>>();
  let recovering: Promise<void> | undefined;
  let closed = false;

  async function edit(input: { token: string; channelId: string; ts: string | null; text: string; blocks?: ReturnType<typeof promptBlocks> }) {
    if (!input.ts || !options.api.updateMessage) return;
    try { await options.api.updateMessage({ token: input.token, channelId: input.channelId, ts: input.ts, text: input.text, ...(input.blocks ? { blocks: input.blocks } : {}) }); }
    catch (error: unknown) { console.warn("[slack] prompt edit failed", error instanceof Error ? error.name : "UnknownError"); }
  }
  async function ephemeral(token: string, channelId: string, userId: string, text: string) {
    if (!options.api.postEphemeral) return;
    try { await options.api.postEphemeral({ token, channelId, userId, text }); }
    catch (error: unknown) { console.warn("[slack] ephemeral notice failed", error instanceof Error ? error.name : "UnknownError"); }
  }
  /** Bounded, and only for notices to someone whose click decided nothing. */
  function later(work: () => Promise<void>) {
    if (inFlight.size >= SLACK_INTERACTION_FOLLOW_UPS) { console.warn("[slack] interaction follow-ups at capacity"); return; }
    const task = work().catch((error: unknown) => { console.warn("[slack] interaction follow-up failed", error instanceof Error ? error.name : "UnknownError"); });
    inFlight.add(task);
    void task.finally(() => inFlight.delete(task));
  }

  /** Settle one claim. The claim token is in the write, so an attempt whose lease was taken over changes nothing. */
  async function settle(prompt: Prompt, claimToken: string, values: Partial<Pick<Prompt, "token_hash" | "state" | "decision">>): Promise<boolean> {
    const settled = await options.db.updateTable("slack_interaction_prompts").set({ ...values, lease_until: null, claim_token: null })
      .where("token_hash", "=", prompt.token_hash).where("state", "=", "deciding").where("claim_token", "=", claimToken)
      .returning("token_hash").executeTakeFirst();
    return Boolean(settled);
  }

  /**
   * Relay one claimed decision. `actionToken` is the clicked button's token; recovery has only its hash,
   * so buttons it restores carry a new token.
   */
  async function relayClaim(prompt: Prompt, claimToken: string, decision: SlackDecision, actionToken: string | null): Promise<void> {
    const key = { appId: prompt.app_id, teamId: prompt.team_id, eventId: prompt.event_id };
    let token: string | null = null;
    let outcome: "applied" | "already_decided" | "failed" | "denied";
    try {
      // Live fence, immediately before the relay: active installation of the same generation, the requester's
      // current link to the same Matrix account and organization, current membership, and (for a channel)
      // the same approved binding. An unlink or uninstall after the prompt was posted ends here.
      const live = await authorizeSlackDestination(options, key, prompt.owner_id);
      const installed = live?.installed ?? await options.repository.getInstallation(key.appId, key.teamId);
      if (installed?.state === "active") token = decryptSlackToken(installed.encryptedBotToken, options.config.tokenEncryptionKey, `${key.appId}:${key.teamId}`);
      if (!live || live.destination.slackUserId !== prompt.requester_slack_user) outcome = "denied";
      else {
        if (token) await edit({ token, channelId: prompt.channel_id, ts: prompt.message_ts, text: SLACK_PROMPT_COPY.working });
        outcome = await options.relayDecision({ destination: live.destination, ...key, ownerId: prompt.owner_id, chatId: prompt.chat_id, runId: prompt.run_id,
          approvalId: prompt.approval_id, decision, signal: AbortSignal.timeout(RELAY_TIMEOUT_MS) });
      }
    } catch (error: unknown) {
      console.warn("[slack] decision relay failed", error instanceof Error ? error.name : "UnknownError");
      outcome = "failed";
    }
    if (outcome === "applied" || outcome === "already_decided") {
      if (!await settle(prompt, claimToken, { state: "decided" }) || !token) return;
      const label = outcome === "already_decided" ? SLACK_PROMPT_COPY.alreadyDecided
        : { approve: SLACK_PROMPT_COPY.approved, decline: SLACK_PROMPT_COPY.declined, opt_in: SLACK_PROMPT_COPY.optedIn, skip: SLACK_PROMPT_COPY.skipped }[decision];
      await edit({ token, channelId: prompt.channel_id, ts: prompt.message_ts, text: label });
      return;
    }
    // Nothing was decided: the prompt is answerable again.
    const restoreToken = actionToken ?? randomBytes(32).toString("base64url");
    if (!await settle(prompt, claimToken, { state: "pending", decision: null, ...(actionToken ? {} : { token_hash: hashSlackActionToken(restoreToken) }) }) || !token) return;
    const copy = outcome === "denied" ? SLACK_PROMPT_COPY.denied : SLACK_PROMPT_COPY.relayFailed;
    if (outcome === "denied") await ephemeral(token, prompt.channel_id, prompt.requester_slack_user, copy);
    // A click denied before the relay left the posted buttons as they were.
    if (outcome === "failed" || !actionToken) {
      await edit({ token, channelId: prompt.channel_id, ts: prompt.message_ts, text: copy, blocks: promptBlocks(copy, prompt.kind, restoreToken) });
    }
  }

  /**
   * Relay claimed decisions whose lease ran out: the process restarted, the relay never settled, or no relay
   * slot was free at the click. Call it from the periodic Slack sweep. Safe to run on several instances:
   * taking a claim over is one conditional write, so each expired claim goes to one of them.
   */
  function recoverInteractions(): Promise<void> {
    if (closed) return Promise.resolve();
    recovering ??= (async () => {
      const at = now();
      const due = await options.db.selectFrom("slack_interaction_prompts").selectAll().where("state", "=", "deciding").where("lease_until", "<", at)
        .orderBy("lease_until").limit(RECOVERY_BATCH).execute();
      for (const prompt of due) {
        if (closed) return;
        if (!prompt.decision) continue;
        const claimToken = randomUUID();
        const taken = await options.db.updateTable("slack_interaction_prompts").set({ claim_token: claimToken, lease_until: new Date(now().getTime() + LEASE_MS) })
          .where("token_hash", "=", prompt.token_hash).where("state", "=", "deciding").where("lease_until", "<", at).returning("token_hash").executeTakeFirst();
        if (!taken) continue;
        try { await relayClaim(prompt, claimToken, prompt.decision, null); }
        catch (error: unknown) { console.warn("[slack] decision recovery failed", error instanceof Error ? error.name : "UnknownError"); }
      }
    })().finally(() => { recovering = undefined; });
    return recovering;
  }

  app.post("/webhooks/slack/interactions", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "invalid" }, 413) }), async (c) => {
    if (closed) return c.json({ error: "unavailable" }, 503);
    const raw = await c.req.text();
    if (!verifySlackSignature({ secret: options.config.signingSecret, body: raw, timestamp: c.req.header("x-slack-request-timestamp"),
      signature: c.req.header("x-slack-signature"), now: now() })) return c.json({ error: "forbidden" }, 401);
    let json: unknown;
    try { json = JSON.parse(new URLSearchParams(raw).get("payload") ?? ""); } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      return c.json({ error: "invalid" }, 422);
    }
    const payload = PayloadSchema.safeParse(json);
    if (!payload.success) return c.json({ error: "invalid" }, 422);
    if (payload.data.api_app_id !== options.config.appId) return c.json({ error: "forbidden" }, 403);
    const action = SLACK_ACTION_ID.exec(payload.data.actions[0]!.action_id);
    if (!action) return c.body(null, 200);
    const decision = action[1] as SlackDecision;
    const actionToken = action[2]!;
    const prompt = await options.db.selectFrom("slack_interaction_prompts").selectAll().where("token_hash", "=", hashSlackActionToken(actionToken)).executeTakeFirst();
    const installed = await options.repository.getInstallation(options.config.appId, payload.data.team.id);
    if (!prompt || !installed || installed.state !== "active" || prompt.team_id !== payload.data.team.id || new Date(prompt.expires_at) <= now()) return c.body(null, 200);
    if (options.gate && !await options.gate.isEnabled(SLACK_ROUTES_FLAG, installed.organizationId)) return c.body(null, 200);
    const token = decryptSlackToken(installed.encryptedBotToken, options.config.tokenEncryptionKey, `${prompt.app_id}:${prompt.team_id}`);
    if (payload.data.user.id !== prompt.requester_slack_user) {
      later(() => ephemeral(token, prompt.channel_id, payload.data.user.id, SLACK_PROMPT_COPY.denied));
      return c.body(null, 200);
    }
    if ((prompt.kind === "approval") !== (decision === "approve" || decision === "decline")) return c.body(null, 200);
    // Exactly once: the first click (or a click after an expired relay lease) moves pending to deciding.
    // This write is the durable work record; nothing after it can lose the decision.
    const at = now();
    const claimToken = randomUUID();
    const claimed = await options.db.updateTable("slack_interaction_prompts").set({ state: "deciding", decision, claim_token: claimToken, lease_until: new Date(at.getTime() + LEASE_MS) })
      .where("token_hash", "=", prompt.token_hash)
      .where((eb) => eb.or([eb("state", "=", "pending"), eb.and([eb("state", "=", "deciding"), eb("lease_until", "<", at)])]))
      .returning("token_hash").executeTakeFirst();
    if (!claimed) {
      later(() => ephemeral(token, prompt.channel_id, payload.data.user.id, SLACK_PROMPT_COPY.alreadyDecided));
      return c.body(null, 200);
    }
    if (relays.size >= relayCapacity) {
      console.warn("[slack] decision relays at capacity; the claim waits for recovery");
      return c.body(null, 200);
    }
    const relay = relayClaim(prompt, claimToken, decision, actionToken)
      .catch((error: unknown) => { console.warn("[slack] decision relay failed", error instanceof Error ? error.name : "UnknownError"); });
    relays.add(relay);
    void relay.finally(() => relays.delete(relay));
    return c.body(null, 200);
  });
  return Object.assign(app, {
    recoverInteractions,
    async shutdown() { closed = true; await Promise.allSettled([...inFlight, ...relays, recovering]); },
  });
}
