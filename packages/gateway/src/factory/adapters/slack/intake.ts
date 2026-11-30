/**
 * `slack.event` intake on the coordinator (spec 2730 "Tasks, intake" and
 * "Talking to employees"). In a factory channel:
 * 1. a reply (or mention) inside a run or employee thread → a thread message
 * 2. `@Matrix <employee name> …` → a direct message to that employee
 * 3. any other mention by a project member → a new card assigned to the
 *    factory, with the message and bounded thread context
 * Non-members' text is delivered as information only (the thread service
 * labels it and never runs its commands); non-members cannot start work.
 * Every step is idempotent on the Slack message, so redeliveries are safe.
 */
import { FactoryRelayMessageSchema, factoryErrorBody, type FactoryRelayMessageOf } from "@matrix-os/contracts/factory";
import type { FactoryDeliverHandler } from "../../relay/types.js";
import type { FactoryRepository } from "../../store/repository.js";
import type { FactoryThreads } from "../../threads/thread-service.js";
import type { FactorySlackClient } from "./client.js";
import { FACTORY_SLACK_EVENT_KINDS, FactorySlackEventPayloadSchema, slackTextToPlain, type FactorySlackEventPayload } from "./payload.js";
import { truncateBytes } from "./format.js";
import type { SlackThreadAdapter } from "./adapter.js";

export type SlackEventMessage = FactoryRelayMessageOf<"slack.event">;

/** The slice of the thread service (`FactoryThreads`) the intake uses. */
export type SlackIntakeThreads = Pick<FactoryThreads, "receiveMessage" | "openEmployeeThread">;

export interface SlackIntakeOptions {
  store: Pick<FactoryRepository, "findThreadBySlack" | "listEmployees" | "updateThreadLinks" | "threadForRun" | "markTriggerSeen" | "findMessageBySource" | "activeStageRunForEmployee">;
  threads: SlackIntakeThreads;
  /**
   * Project membership (spec 2689) for the factory's project, or the thread's run. Null actor = not a member.
   * For a direct employee mention it is also asked with the run thread of the employee's current stage.
   */
  isMember(input: { actorId: string | null; factoryId: string; threadId?: string }): Promise<boolean>;
  /**
   * Create (idempotently, on `retryKey`) a card assigned to the factory and try to claim it. `onCreated` must be
   * called with the card id after the create and before the claim, so the run's Slack thread is known when it starts.
   */
  createCard(input: {
    factoryId: string; title: string; description: string; retryKey: string; createdBy: string; source: "slack";
    onCreated?: (taskId: string) => void;
  }): Promise<{ taskId: string; runId: string | null }>;
  client?: Pick<FactorySlackClient, "react">;
  adapter?: Pick<SlackThreadAdapter, "rememberOrigin">;
  log?: (message: string) => void;
}

export const SLACK_ACK_EMOJI = "eyes";
const TITLE_MAX = 120;
const DESCRIPTION_MAX_BYTES = 26 * 1024;

export type SlackIntakeAction = "thread_message" | "employee_message" | "card_created" | "ignored" | "dropped";

export function createSlackIntakeHandler(options: SlackIntakeOptions): FactoryDeliverHandler<SlackEventMessage> {
  const log = options.log ?? ((message: string) => console.warn(`[factory-slack] ${message}`));

  async function ack(channel: string, ts: string) {
    if (options.client && !await options.client.react({ channel, ts, emoji: SLACK_ACK_EMOJI })) log("acknowledgement reaction was not added");
  }

  const ok = (action: SlackIntakeAction, extra: Record<string, unknown> = {}) => ({ status: 200, body: { ok: true, action, ...extra } });
  // A busy thread did not store the message: a non-2xx answer makes Slack redeliver it (receiveMessage dedupes on the ts).
  const refused = (code: string) => code === "rate_limited" ? { status: 503, body: factoryErrorBody("rate_limited") } : ok("dropped", { code });

  return async (incoming) => {
    const message = FactoryRelayMessageSchema.safeParse(incoming);
    const parsed = FactorySlackEventPayloadSchema.safeParse(incoming.payload);
    if (!message.success || !parsed.success) return { status: 400, body: factoryErrorBody("invalid_request") };
    const payload = parsed.data;
    if (!(FACTORY_SLACK_EVENT_KINDS as readonly string[]).includes(incoming.kind) || payload.user === payload.botUserId) return ok("ignored");
    const body = slackTextToPlain(payload.text, payload.botUserId);
    if (!body) return ok("ignored");
    const author = payload.actorId ? `user:${payload.actorId}` : `external:slack:${payload.user}`;
    const sourceId = `${incoming.channel}:${payload.ts}`;

    if (payload.threadTs) {
      const thread = await options.store.findThreadBySlack(incoming.channel, payload.threadTs);
      if (thread) {
        const member = await options.isMember({ actorId: payload.actorId, factoryId: payload.factoryId, threadId: thread.id });
        const received = await options.threads.receiveMessage({ threadId: thread.id, channel: "slack", sourceId, author, member, body });
        if (!received.ok) return refused(received.code);
        await ack(incoming.channel, payload.ts);
        return ok("thread_message", { threadId: thread.id });
      }
    }
    if (incoming.kind !== "app_mention") return ok("ignored");

    const direct = await matchEmployee(body);
    if (direct) {
      const { threadId } = await options.threads.openEmployeeThread({ id: direct.employeeId });
      // The employee thread carries no project: its messages reach whatever run the employee is
      // on now, so a member must also have access to that run, not only to this channel's factory.
      const member = await options.isMember({ actorId: payload.actorId, factoryId: payload.factoryId, threadId })
        && await mayReachBusyRun(direct.employeeId, payload.actorId, payload.factoryId);
      // The employee thread is shared: only a project member may move where its replies go, and only with a new
      // message. A redelivered older mention must not pull replies back to its thread after a later mention moved them.
      if (member && !await options.store.findMessageBySource("slack", sourceId)) {
        await options.store.updateThreadLinks(threadId, { slackChannel: incoming.channel, slackThreadTs: payload.threadTs ?? payload.ts });
      }
      const received = await options.threads.receiveMessage({ threadId, employeeId: direct.employeeId, channel: "slack", sourceId, author, member, body: direct.rest });
      if (!received.ok) return refused(received.code);
      await ack(incoming.channel, payload.ts);
      return ok("employee_message", { threadId, employeeId: direct.employeeId });
    }

    // Starting work is for project members only.
    if (!payload.actorId || !await options.isMember({ actorId: payload.actorId, factoryId: payload.factoryId })) return ok("ignored");
    const origin = { channel: incoming.channel, ts: payload.threadTs ?? payload.ts };
    const card = await options.createCard({
      factoryId: payload.factoryId, title: cardTitle(body), description: cardDescription(body, payload), source: "slack",
      retryKey: `slack:${incoming.teamId}:${incoming.channel}:${payload.ts}`, createdBy: `user:${payload.actorId}`,
      // Before the claim: the run's first post must already find the mention as its Slack thread.
      onCreated: (taskId) => options.adapter?.rememberOrigin(taskId, origin),
    });
    const runThread = card.runId ? await options.store.threadForRun(card.runId) : undefined;
    if (runThread && !runThread.slack_thread_ts) await options.store.updateThreadLinks(runThread.id, { slackChannel: origin.channel, slackThreadTs: origin.ts });
    else if (!runThread) options.adapter?.rememberOrigin(card.taskId, origin);
    await options.store.markTriggerSeen("slack", incoming.eventId);
    await ack(incoming.channel, payload.ts);
    return ok("card_created", { taskId: card.taskId, runId: card.runId });
  };

  /** Whether the author is a member of the run the employee is working on now (true when it is on none). */
  async function mayReachBusyRun(employeeId: string, actorId: string | null, factoryId: string): Promise<boolean> {
    const busy = await options.store.activeStageRunForEmployee(employeeId);
    if (!busy?.run_id) return true;
    const runThread = await options.store.threadForRun(busy.run_id);
    // No thread to scope the check by: never grant instruction rights on an unknown run.
    if (!runThread) return false;
    return options.isMember({ actorId, factoryId, threadId: runThread.id });
  }

  /** `Ada please check …` → Ada, longest name first, case-insensitive. */
  async function matchEmployee(body: string): Promise<{ employeeId: string; rest: string } | null> {
    const employees = await options.store.listEmployees();
    const lower = body.toLowerCase();
    const sorted = [...employees].sort((a, b) => b.name.length - a.name.length);
    for (const employee of sorted) {
      const name = employee.name.trim().toLowerCase();
      if (!name || !lower.startsWith(name)) continue;
      const after = body.slice(name.length);
      if (after && !/^[\s,:]/.test(after)) continue;
      const rest = after.replace(/^[\s,:]+/, "").trim();
      if (rest) return { employeeId: employee.id, rest };
    }
    return null;
  }
}

function cardTitle(body: string): string {
  const line = body.split("\n").find((value) => value.trim())?.trim() ?? "Slack request";
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}

function cardDescription(body: string, payload: FactorySlackEventPayload): string {
  const parts = [body];
  if (payload.truncated) parts.push("(The Slack message was cut at 8 KiB.)");
  if (payload.context?.length) {
    parts.push("", "Slack thread context:");
    for (const item of payload.context) parts.push(`- ${item.user ? `@${item.user}` : "someone"}: ${slackTextToPlain(item.text, payload.botUserId)}`);
  }
  return truncateBytes(parts.join("\n"), DESCRIPTION_MAX_BYTES);
}
