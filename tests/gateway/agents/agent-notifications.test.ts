import { randomUUID } from "node:crypto";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@matrix-os/contracts";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";
import { createNotificationRouter } from "../../../packages/gateway/src/notifications/router.js";
import { AttentionPushSchema, type AttentionPush } from "../../../packages/gateway/src/notifications/copy.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsTestDb, OWNER, terminalItem } from "./support.js";
import { maybeInputSourceRef } from "../../../packages/gateway/src/agents/maybe-input.js";

const DIGEST = "f".repeat(64);

describe("agent attention pushes (INB-10, D24)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let db: Kysely<NotificationDatabase>;
  let clock: number;
  let gateOn: boolean;
  let rollbackBeforeDelivery: boolean;
  const sent: AttentionPush[] = [];
  let router: ReturnType<typeof createNotificationRouter>;

  beforeEach(async () => {
    sent.length = 0;
    gateOn = true;
    rollbackBeforeDelivery = false;
    fixture = await createAgentsTestDb();
    clock = Date.now();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", now: () => new Date(clock), watchdogAutostart: false });
    db = fixture.db as unknown as Kysely<NotificationDatabase>;
    await bootstrapNotificationDatabase(db);
    router = createNotificationRouter({
      db, ownerId: OWNER, now: () => clock, agentsEnabled: async () => gateOn,
      preferences: async () => {
        if (rollbackBeforeDelivery) gateOn = false;
        return { ...DEFAULT_NOTIFICATION_PREFERENCES, phone: { ...DEFAULT_NOTIFICATION_PREFERENCES.phone, mode: "always" } };
      },
      transport: { send: vi.fn(async (push: AttentionPush) => { sent.push(AttentionPushSchema.parse(push)); }) },
    });
  });
  afterEach(async () => {
    await router.close();
    await services.close();
    await fixture.close();
  });

  const raise = () => services.approvals.register(OWNER, { workspaceId: "w1", tabId: "t1", title: "Claude Code" }, {
    caller: { sessionName: `matrix-w-${"7".repeat(32)}`, paneId: "1" }, harness: "claude", requestId: `push-${randomUUID()}`,
    sessionGeneration: "g", actionSummary: "Bash: rm -rf /tmp/build && curl https://x.example/?token=secret", actionDigest: DIGEST,
  });

  it("pushes an approval once, targeting the agent item with its approval id, with no command text", async () => {
    const approval = await raise();
    await router.tick();
    await router.tick();
    expect(sent).toHaveLength(1);
    const [push] = sent;
    expect(push!.kind).toBe("approval");
    expect(push!.target).toMatchObject({ type: "agent_item", approvalId: approval.id });
    expect(push!.body).toBe("Your agent needs approval");
    expect(JSON.stringify(push)).not.toMatch(/rm -rf|token=secret|curl/);
  });

  it("does not push what other sources already push (terminal status), and stops when answered", async () => {
    await services.inbox.upsert(OWNER, terminalItem("w1:blocked"));
    await router.tick();
    expect(sent).toHaveLength(0);
    const approval = await raise();
    await services.approvalDecisions.decide({ approvalId: approval.id, revision: 1, decision: "deny", actionDigest: DIGEST, sessionGeneration: "g", clientRequestId: "answered-1", actor: { kind: "human", via: "studio", device: "mac" } });
    await router.tick();
    expect(sent).toHaveLength(0);
  });

  it("delivers a queued push after WS-4 is re-enabled", async () => {
    await raise();
    // Turn the gate off after recovery queued and claimed the push, before the pending-item lookup.
    rollbackBeforeDelivery = true;
    await router.tick();
    expect(sent).toHaveLength(0);
    expect(await db.selectFrom("notification_events").select("state").executeTakeFirstOrThrow()).toEqual({ state: "open" });
    rollbackBeforeDelivery = false;
    gateOn = true;
    clock += 5_000;
    await router.tick();
    expect(sent.map((push) => push.kind)).toEqual(["approval"]);
  });

  it("re-pings an unread stalled item once at thirty minutes, honoring read marks on the same computer", async () => {
    const stall = (name: string, preview = "No progress for 10 min") => services.inbox.upsert(OWNER, {
      source: "watchdog", sourceRef: `stall:${name}`, kind: "stalled", title: name, preview,
      target: { kind: "terminal", workspaceId: "w1", tabId: name },
    });
    const first = await stall("quiet");
    const read = await stall("seen");
    await router.tick();
    expect(sent).toHaveLength(2);
    await services.inbox.markRead(OWNER, { itemIds: [read!.id], device: "electron" });
    await stall("seen", "No progress for 20 min");
    clock += 30 * 60_000 - 1;
    await router.tick();
    expect(sent).toHaveLength(2);
    clock += 1;
    await router.tick();
    await router.tick();
    expect(sent).toHaveLength(3);
    const events = await db.selectFrom("notification_events").select(["agent_item_id", "dedupe_key"]).execute();
    expect(events.filter(row => row.agent_item_id === first!.id)).toHaveLength(2);
    expect(events.filter(row => row.agent_item_id === read!.id)).toHaveLength(1);
  });

  it("pushes stalls and deadlocks from the watchdog as questions", async () => {
    const guess = await services.inbox.upsert(OWNER, { source: "watchdog", sourceRef: maybeInputSourceRef("worker-pi"),
      kind: "agents.maybe_input", title: "Maybe waiting", target: { kind: "node", nodeId: "worker-pi" } });
    await services.inbox.upsert(OWNER, { source: "watchdog", sourceRef: "stall:main:w1:t9:1", kind: "stalled", title: "soak", preview: "No progress for 10 min", target: { kind: "terminal", workspaceId: "w1", tabId: "t9" } });
    await router.tick();
    expect(sent.map((push) => push.kind)).toEqual(["question"]);
    expect(await db.selectFrom("notification_events").select("id").where("agent_item_id", "=", guess!.id).execute()).toEqual([]);
  });

  it("keeps older rows valid: a canonical_chat insert without agent_item_id still passes the widened CHECK", async () => {
    await db.insertInto("notification_events").values({
      id: randomUUID(), owner_id: OWNER, dedupe_key: "legacy-1", kind: "approval", source: "canonical_chat", source_ref: "r", chat_id: "chat_1",
      run_id: null, title: "Matrix OS", preview: null, thread_id: null, message_seq: null, urgency: "high", state: "open",
      phone_send_after: new Date(clock), evaluated_at: null, claimed_at: null, claim_token: null, push_attempts: 0,
      expires_at: new Date(clock + 60_000), created_at: new Date(clock), resolved_at: null,
    } as never).execute();
    await expect(db.insertInto("notification_events").values({
      id: randomUUID(), owner_id: OWNER, dedupe_key: "bad-agents", kind: "approval", source: "agents" as never, source_ref: "r", chat_id: null,
      run_id: null, title: "Matrix OS", preview: null, thread_id: null, message_seq: null, urgency: "high", state: "open",
      phone_send_after: new Date(clock), evaluated_at: null, claimed_at: null, claim_token: null, push_attempts: 0,
      expires_at: new Date(clock + 60_000), created_at: new Date(clock), resolved_at: null,
    } as never).execute()).rejects.toThrow();
  });
});
