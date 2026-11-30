import { describe, expect, it } from "vitest";
import {
  PendingLinearLinks, createLinearActivityClient, createLinearThreadAdapter,
  type LinearActivityRequest, type LinearActivityResult,
} from "../../../../../packages/gateway/src/factory/adapters/linear/index.js";
import { KeyedSerializer, KeyedSerializerSaturatedError } from "../../../../../packages/gateway/src/factory/adapters/linear/links.js";
import type { MessageRow, ThreadRow } from "../../../../../packages/gateway/src/factory/store/repository.js";
import { endlessResponse } from "../stream-fixture.js";

const ORG = "org-uuid-1";

function thread(overrides: Partial<ThreadRow> = {}): ThreadRow {
  return {
    id: "thr_aaaaaaaa", kind: "run", run_id: "run_aaaaaaaa", employee_id: null, chat_id: null,
    linear_organization_id: ORG, linear_session_id: "sess-1", linear_issue_id: "ENG-600",
    slack_channel: null, slack_thread_ts: null, next_seq: 1, created_at: new Date(), ...overrides,
  } as ThreadRow;
}

function setup(
  row: ThreadRow,
  result: LinearActivityResult | ((request: LinearActivityRequest) => LinearActivityResult) = { ok: true, sessionId: "sess-1", activityId: "a1" },
  identity?: Parameters<typeof createLinearThreadAdapter>[0]["identity"],
) {
  const posts: LinearActivityRequest[] = [];
  const updates: unknown[] = [];
  let current = row;
  const adapter = createLinearThreadAdapter({
    store: {
      getThread: async () => current,
      getRun: async () => undefined,
      updateThreadLinks: async (_id: string, patch: Record<string, unknown>) => {
        updates.push(patch);
        current = { ...current, linear_session_id: (patch.linearSessionId as string) ?? current.linear_session_id };
        return current;
      },
    } as never,
    activities: { post: async (request) => { posts.push(request); return typeof result === "function" ? result(request) : result; } },
    pending: new PendingLinearLinks(),
    ...(identity ? { identity } : {}),
  });
  return { adapter, posts, updates, row };
}

const msg = (overrides: Partial<MessageRow>): MessageRow => ({
  id: "msg_bbbbbbbbbbbb", thread_id: "thr_aaaaaaaa", seq: 1, author: "employee:emp_adaaaaaa", author_name: "Ada", member: false,
  channel: "control_tower", source_id: "factory:msg_bbbbbbbbbbbb", body: "Switching to SettingsToggle.", command: null, question_id: null,
  agent_delivery: null, deliveries: {}, created_at: new Date(), ...overrides,
} as MessageRow);
const ctx = { replyTo: null };

describe("Linear employee signature", () => {
  // Fault detected: employee replies in Linear did not say which employee wrote them, or factory notes were signed.
  it("signs employee replies with the employee's signature and links the session to the run", async () => {
    const identity = {
      signature: async (employeeId: string) => (employeeId === "emp_adaaaaaa" ? "Ada · Engineer" : null),
      runUrl: (runId: string) => `https://app.example.com/control-tower/runs/${runId}`,
    };
    const { adapter, posts, row } = setup(thread(), undefined, identity);
    await adapter.deliver(msg({}), row, ctx);
    await adapter.deliver(msg({ id: "msg_dddddddddddd", author: "factory:matrix-os", author_name: null, body: "Review round 1: 3 findings." }), row, ctx);
    expect(posts[0]).toMatchObject({
      kind: "response", body: "Switching to SettingsToggle.\n\n— Ada · Engineer", externalUrl: "https://app.example.com/control-tower/runs/run_aaaaaaaa",
    });
    expect(posts[1]!.body).toBe("Review round 1: 3 findings.");
  });

  it("falls back to the author's name when the signature lookup fails and skips a non-https run link", async () => {
    const identity = { signature: async () => { throw new Error("StoreDown"); }, runUrl: () => "http://insecure.example/run" };
    const { adapter, posts, row } = setup(thread(), undefined, identity);
    expect(await adapter.deliver(msg({}), row, ctx)).toEqual({ state: "delivered", externalId: "a1" });
    expect(posts[0]!.body).toBe("Ada: Switching to SettingsToggle.");
    expect(posts[0]).not.toHaveProperty("externalUrl");
  });

  // Fault detected: the signature was added before the 8 KiB cut, so a long reply lost its author entirely.
  it("keeps the full signature and author name on a reply cut to Linear's 8 KiB limit", async () => {
    const signed = setup(thread(), undefined, { signature: async () => "Ada · Engineer" });
    await signed.adapter.deliver(msg({ body: "é".repeat(8000) }), signed.row, ctx);
    expect(Buffer.byteLength(signed.posts[0]!.body, "utf8")).toBeLessThanOrEqual(8 * 1024);
    expect(signed.posts[0]!.body.endsWith("...\n\n— Ada · Engineer")).toBe(true);
    const named = setup(thread());
    await named.adapter.deliver(msg({ body: "é".repeat(8000) }), named.row, ctx);
    expect(named.posts[0]!.body.startsWith("Ada: é")).toBe(true);
  });
});

describe("Linear thread adapter", () => {
  it("mirrors agent replies as responses, questions as elicitations and factory progress as thoughts", async () => {
    const { adapter, posts, row } = setup(thread());
    expect(await adapter.deliver(msg({}), row, ctx)).toEqual({ state: "delivered", externalId: "a1" });
    await adapter.deliver(msg({ id: "msg_cccccccccccc", author: "factory:matrix-os", author_name: null, body: "Ready to merge?", question_id: "q_aaaaaaaa" }), row, ctx);
    await adapter.deliver(msg({ id: "msg_dddddddddddd", author: "factory:matrix-os", body: "Review round 1: 3 findings." }), row, ctx);
    await adapter.deliver(msg({ id: "msg_eeeeeeeeeeee", author: "factory:matrix-os", body: "The run passed its budget and was stopped." }), row, ctx);
    expect(posts.map((post) => [post.kind, post.body, post.clientMessageId])).toEqual([
      ["response", "Ada: Switching to SettingsToggle.", "msg_bbbbbbbbbbbb:linear"],
      ["elicitation", "Ready to merge?", "msg_cccccccccccc:linear"],
      ["thought", "Review round 1: 3 findings.", "msg_dddddddddddd:linear"],
      ["error", "The run passed its budget and was stopped.", "msg_eeeeeeeeeeee:linear"],
    ]);
    expect(posts[0]).toMatchObject({ organizationId: ORG, sessionId: "sess-1" });
  });

  it("never echoes Linear's own messages or mirrors people's messages from other channels", async () => {
    const { adapter, posts, row } = setup(thread());
    expect(await adapter.appliesTo!(msg({ channel: "linear" }), row, ctx)).toBe(false);
    expect(await adapter.appliesTo!(msg({ author: "user:user_hamed", channel: "slack" }), row, ctx)).toBe(false);
    expect(await adapter.appliesTo!(msg({}), row, ctx)).toBe(true);
    expect(await adapter.deliver(msg({ channel: "linear" }), row, ctx)).toBe("skipped");
    expect(await adapter.deliver(msg({ author: "external:slack:U0123456789", channel: "slack" }), row, ctx)).toBe("skipped");
    expect(posts).toEqual([]);
  });

  it("opens a session on the linked issue when the run came from another source and keeps its id", async () => {
    const { adapter, posts, updates, row } = setup(thread({ linear_session_id: null }), (request) => ({ ok: true, sessionId: "sess-new", activityId: request.clientMessageId }));
    expect(await adapter.deliver(msg({}), row, ctx)).toMatchObject({ state: "delivered" });
    expect(posts[0]).toMatchObject({ issueIdentifier: "ENG-600" });
    expect(posts[0]!.sessionId).toBeUndefined();
    expect(updates).toEqual([{ linearSessionId: "sess-new" }]);
  });

  it("skips threads with no Linear link and reports transient and permanent failures differently", async () => {
    const unlinked = setup(thread({ linear_organization_id: null, run_id: null }));
    expect(await unlinked.adapter.appliesTo!(msg({}), unlinked.row, ctx)).toBe(false);
    expect(await unlinked.adapter.deliver(msg({}), unlinked.row, ctx)).toBe("skipped");
    const flaky = setup(thread(), { ok: false, transient: true });
    expect(await flaky.adapter.deliver(msg({}), flaky.row, ctx)).toEqual({ state: "pending", code: "linear_unavailable", retryAfterMs: 30_000 });
    const refused = setup(thread(), { ok: false, transient: false });
    expect(await refused.adapter.deliver(msg({}), refused.row, ctx)).toEqual({ state: "failed", code: "linear_unavailable" });
  });

  // Fault detected: two messages delivered at once each opened their own Linear session.
  it("opens one session when two messages for an unbound thread are delivered at once", async () => {
    let opened = 0;
    const { adapter, posts, row } = setup(thread({ linear_session_id: null }), (request) => {
      if (!request.sessionId) opened += 1;
      return { ok: true, sessionId: request.sessionId ?? `sess-${opened}`, activityId: request.clientMessageId };
    });
    await Promise.all([adapter.deliver(msg({}), row, ctx), adapter.deliver(msg({ id: "msg_cccccccccccc" }), row, ctx)]);
    expect(opened).toBe(1);
    expect(posts[1]).toMatchObject({ sessionId: "sess-1" });
  });

  // Fault detected: a failed link write dropped the only copy of a queued card's Linear session.
  it("keeps a pending Linear link until the thread saves it", async () => {
    const pending = new PendingLinearLinks();
    pending.set("task_1", { organizationId: ORG, sessionId: "sess-9", issueIdentifier: "ENG-600" });
    let failWrite = true;
    let current = thread({ linear_organization_id: null, linear_session_id: null, linear_issue_id: null });
    const adapter = createLinearThreadAdapter({
      store: {
        getThread: async () => current,
        getRun: async () => ({ task_id: "task_1" }),
        updateThreadLinks: async (_id: string, patch: Record<string, unknown>) => {
          if (failWrite) throw new Error("connection lost");
          current = {
            ...current, linear_organization_id: patch.linearOrganizationId as string,
            linear_session_id: patch.linearSessionId as string, linear_issue_id: patch.linearIssueId as string,
          };
          return current;
        },
      } as never,
      activities: { post: async (request) => ({ ok: true, sessionId: request.sessionId ?? "sess-x", activityId: "a1" }) },
      pending,
    });
    await expect(adapter.deliver(msg({}), current, ctx)).rejects.toThrow("connection lost");
    failWrite = false;
    expect(await adapter.deliver(msg({}), current, ctx)).toEqual({ state: "delivered", externalId: "a1" });
    expect(current.linear_session_id).toBe("sess-9");
    expect(pending.size).toBe(0);
  });

  // Fault detected: a prompt queued by intake while the adapter replayed the earlier ones was deleted with the pending link.
  it("hands the run messages queued while it replays the earlier ones, and saves the link first", async () => {
    const pending = new PendingLinearLinks();
    pending.set("task_1", { organizationId: ORG, sessionId: "sess-9", issueIdentifier: "ENG-600" });
    const queued = (sourceId: string) => ({ channel: "linear" as const, sourceId, author: "user:user_nima", authorName: "Nima", member: true, body: sourceId });
    pending.queue("task_1", queued("activity:act-1"));
    let current = thread({ linear_organization_id: null, linear_session_id: null, linear_issue_id: null });
    const received: Array<{ sourceId: string; linked: boolean }> = [];
    const adapter = createLinearThreadAdapter({
      store: {
        getThread: async () => current,
        getRun: async () => ({ task_id: "task_1" }),
        updateThreadLinks: async (_id: string, patch: Record<string, unknown>) => {
          current = { ...current, linear_organization_id: patch.linearOrganizationId as string, linear_session_id: patch.linearSessionId as string, linear_issue_id: patch.linearIssueId as string };
          return current;
        },
      } as never,
      activities: { post: async (request) => ({ ok: true, sessionId: request.sessionId ?? "sess-x", activityId: "a1" }) },
      pending,
      receive: async (input) => {
        received.push({ sourceId: input.sourceId, linked: Boolean(current.linear_organization_id) });
        // Intake queues a stop for the waiting card while the first replay is in flight.
        if (input.sourceId === "activity:act-1") expect(pending.queue("task_1", queued("stop:act-2"))).toBe(true);
        return { ok: true };
      },
    });
    expect(await adapter.deliver(msg({}), current, ctx)).toEqual({ state: "delivered", externalId: "a1" });
    expect(received).toEqual([{ sourceId: "activity:act-1", linked: true }, { sourceId: "stop:act-2", linked: true }]);
    expect(pending.size).toBe(0);
  });

  // Fault detected: queued Linear prompts refused by a busy thread (rate_limited) were dropped with the pending link.
  it("keeps queued Linear messages a busy thread refused and drains them on the next delivery", async () => {
    const pending = new PendingLinearLinks();
    pending.set("task_1", { organizationId: ORG, sessionId: "sess-9", issueIdentifier: "ENG-600" });
    pending.queue("task_1", { channel: "linear", sourceId: "activity:a", author: "external:linear:u1", body: "first" } as never);
    pending.queue("task_1", { channel: "linear", sourceId: "stop:s", author: "external:linear:u1", body: "stop" } as never);
    let busy = true;
    const stored = new Set<string>();
    let current = thread({ linear_organization_id: null, linear_session_id: null, linear_issue_id: null });
    const adapter = createLinearThreadAdapter({
      store: {
        getThread: async () => current,
        getRun: async () => ({ task_id: "task_1" }),
        updateThreadLinks: async (_id: string, patch: Record<string, unknown>) => {
          current = {
            ...current, linear_organization_id: patch.linearOrganizationId as string,
            linear_session_id: patch.linearSessionId as string, linear_issue_id: patch.linearIssueId as string,
          };
          return current;
        },
      } as never,
      activities: { post: async (request) => ({ ok: true, sessionId: request.sessionId ?? "sess-x", activityId: "a1" }) },
      pending,
      receive: async (input) => {
        if (busy && input.sourceId === "stop:s") return { ok: false, code: "rate_limited" };
        // The thread service stores each message once per source id.
        stored.add(input.sourceId!);
        return { ok: true };
      },
    });
    await adapter.deliver(msg({}), current, ctx);
    expect([...stored]).toEqual(["activity:a"]);
    // The queue is left as it was, so nothing intake appended during the drain is overwritten.
    expect(pending.peek("task_1")?.queued?.map((queued) => queued.sourceId)).toEqual(["activity:a", "stop:s"]);
    busy = false;
    await adapter.deliver(msg({ id: "msg_cccccccccccc" }), current, ctx);
    expect([...stored]).toEqual(["activity:a", "stop:s"]);
    expect(pending.size).toBe(0);
  });

  it("cuts a long reply to Linear's 8 KiB activity limit", async () => {
    const { adapter, posts, row } = setup(thread());
    await adapter.deliver(msg({ body: "é".repeat(8000) }), row, ctx);
    expect(Buffer.byteLength(posts[0]!.body, "utf8")).toBeLessThanOrEqual(8 * 1024);
    expect(posts[0]!.body.endsWith("...")).toBe(true);
  });
});

describe("KeyedSerializer", () => {
  // Fault detected: calls for one busy key piled up without limit; only the number of keys was capped.
  it("caps the work waiting behind one key and accepts new work once it drains", async () => {
    const serializer = new KeyedSerializer(4, 3);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const order: number[] = [];
    const accepted = [0, 1, 2].map((n) => serializer.run("issue", async () => { if (n === 0) await gate; order.push(n); }));
    await expect(serializer.run("issue", async () => undefined)).rejects.toBeInstanceOf(KeyedSerializerSaturatedError);
    // Other keys are not affected by one busy key.
    await expect(serializer.run("other", async () => "done")).resolves.toBe("done");
    release();
    await Promise.all(accepted);
    expect(order).toEqual([0, 1, 2]);
    await expect(serializer.run("issue", async () => "again")).resolves.toBe("again");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(serializer.size).toBe(0);
  });
});

describe("Linear activity client", () => {
  it("posts to the platform proxy with runtime headers and a 10 s timeout, mapping failures to coarse results", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    let respond: () => Response = () => Response.json({ sessionId: "sess-1", activityId: "act-1" });
    const client = createLinearActivityClient({
      platformUrl: "https://api.matrix-os.com", runtimeToken: "rt", machineId: "m1", slot: "primary",
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => { seen.push({ url: String(url), init: init ?? {} }); return respond(); }) as typeof fetch,
    });
    const request = { clientMessageId: "msg_bbbbbbbbbbbb:linear", organizationId: ORG, sessionId: "sess-1", kind: "response" as const, body: "Done" };
    expect(await client.post(request)).toEqual({ ok: true, sessionId: "sess-1", activityId: "act-1" });
    expect(seen[0]!.url).toBe("https://api.matrix-os.com/internal/factory/linear/activity");
    expect(seen[0]!.init.headers).toMatchObject({ authorization: "Bearer rt", "x-matrix-machine-id": "m1", "x-matrix-runtime-slot": "primary" });
    expect(seen[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(seen[0]!.init.redirect).toBe("error");
    respond = () => new Response("{}", { status: 503 });
    expect(await client.post(request)).toEqual({ ok: false, transient: true });
    respond = () => new Response("{}", { status: 404 });
    expect(await client.post(request)).toEqual({ ok: false, transient: false });
    respond = () => { throw new TypeError("fetch failed"); };
    expect(await client.post(request)).toEqual({ ok: false, transient: true });
    // Fault detected: an oversized answer was buffered whole before the 16 KiB cap applied.
    const endless = endlessResponse();
    respond = () => endless.response;
    expect(await client.post(request)).toEqual({ ok: false, transient: false });
    expect(endless.stats.cancelled).toBe(true);
    expect(endless.stats.pulledBytes).toBeLessThanOrEqual(64 * 1024);
  });
});
