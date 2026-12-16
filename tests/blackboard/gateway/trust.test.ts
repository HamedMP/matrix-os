// Spec 2797 → Protected core (trust prompts); Security → Scopes. The gateway
// half of a trust prompt: a view action that needs a risky scope sends
// `trust.request` to the owner's shells, and only the owner's answer on their
// own socket grants it. Faults caught: a risky action running before the
// owner approves; an approval not stored, or stored for another view; the
// waiting action lost after approval; a deny that grants; another owner, a
// stale or repeated answer, or the view itself answering; a malformed frame
// accepted; host ops or ad-hoc operations run through the action route; and
// prompts that never expire.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseFrame } from "../../../shell/src/blackboard/compose/frames";
import { createActionRoutes } from "../../../packages/gateway/src/blackboard/action-routes.js";
import { createBlackboardOps } from "../../../packages/gateway/src/blackboard/ops/index.js";
import { BlackboardSubscriptionHub } from "../../../packages/gateway/src/blackboard/subscriptions.js";
import { TrustBroker } from "../../../packages/gateway/src/blackboard/trust.js";
import { harness, OTHER, OWNER, viewUsing, type Harness } from "../app-os/setup.js";

const APPROVE = { chatId: "chat_one", runId: "run_1", approvalId: "ap_1", decision: "approve" } as const;

describe("trust prompts for risky view actions", () => {
  let h: Harness;
  let submitApproval: ReturnType<typeof vi.fn>;
  let hub: BlackboardSubscriptionHub;
  let broker: TrustBroker;
  let now: number;
  let owner: Array<Record<string, any>>;
  let other: Array<Record<string, any>>;
  let app: ReturnType<typeof createActionRoutes>;

  beforeEach(async () => {
    h = await harness();
    now = 1_000;
    submitApproval = vi.fn(async () => ({ approvalId: "ap_1", decision: "approve", submission: "accepted" }));
    hub = new BlackboardSubscriptionHub();
    owner = [];
    other = [];
    hub.connect({ connectionId: "shell", ownerId: OWNER, send: (message) => owner.push(JSON.parse(message)) });
    hub.connect({ connectionId: "intruder", ownerId: OTHER, send: (message) => other.push(JSON.parse(message)) });
    broker = new TrustBroker({ permissions: h.permissions, broadcast: (ownerId, frame) => hub.broadcastOwner(ownerId, frame), log: { warn: vi.fn() }, now: () => now });
    hub.listenTrustAnswers(({ ownerId, id, answer }) => void broker.answer(ownerId, id, answer));
    const ops = createBlackboardOps({ permissions: h.permissions, chats: { submitApproval } as never, log: { warn: vi.fn() } });
    app = createActionRoutes({
      service: h.repository, ops, trust: broker, gate: { isEnabled: async () => true },
      getUserId: () => OWNER, getPrincipal: () => ({ userId: OWNER, source: "jwt" }) as never,
    });
  });
  afterEach(async () => {
    broker.close();
    await h.destroy();
  });

  const approveView = () => viewUsing(h.repository, { actions: { press: { op: "chats.approve", input: { ...APPROVE } } } });
  const act = (viewId: string, body: unknown = { nodeId: "n_root", event: "press" }) => app.request(`/views/${viewId}/actions`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const requests = () => owner.filter((frame) => frame.type === "trust.request");
  const answer = (id: string, decision: "approve" | "deny", connection = "shell") => {
    hub.receive(connection, JSON.stringify({ type: "trust.answer", id, answer: { kind: "permission", decision } }));
  };
  const settled = () => vi.waitFor(() => expect(broker.size).toBe(0));

  it("holds the action and asks the owner's shells with a frame only the host can draw", async () => {
    const view = await approveView();
    const response = await act(view);
    expect(response.status).toBe(202);
    const reply = await response.json() as { ok: boolean; code: string; trustId: string };
    expect(reply).toEqual({ ok: false, code: "approval_required", trustId: expect.stringMatching(/^tr_[a-f0-9]{16}$/) });
    expect(submitApproval).not.toHaveBeenCalled();
    expect(requests()).toEqual([{ type: "trust.request", request: { kind: "permission", id: reply.trustId, view: "Ops", scope: "chats.approve" } }]);
    expect(other).toEqual([]);
    // The shell accepts exactly this frame.
    expect(parseFrame(JSON.stringify(requests()[0]))).toEqual(requests()[0]);
  });

  it("on approve stores the grant for this view, runs the waiting action once, and asks no more", async () => {
    const view = await approveView();
    const { trustId } = await (await act(view)).json() as { trustId: string };
    answer(trustId, "approve");
    await vi.waitFor(() => expect(submitApproval).toHaveBeenCalledTimes(1));
    expect(await h.grants.list(OWNER, view)).toEqual(["chats.approve"]);
    expect(owner).toContainEqual({ type: "trust.resolved", id: trustId, outcome: "approved" });

    answer(trustId, "approve");
    await settled();
    expect(submitApproval).toHaveBeenCalledTimes(1);

    const again = await act(view);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, result: { ok: true } });
    expect(requests()).toHaveLength(1);
  });

  it("on deny grants nothing and asks again on the next try", async () => {
    const view = await approveView();
    const { trustId } = await (await act(view)).json() as { trustId: string };
    answer(trustId, "deny");
    await vi.waitFor(() => expect(owner).toContainEqual({ type: "trust.resolved", id: trustId, outcome: "denied" }));
    expect(await h.grants.list(OWNER, view)).toEqual([]);
    expect(submitApproval).not.toHaveBeenCalled();
    expect((await act(view)).status).toBe(202);
    expect(requests()).toHaveLength(2);
  });

  it("ignores answers from another owner, unknown prompts and malformed frames", async () => {
    const view = await approveView();
    const { trustId } = await (await act(view)).json() as { trustId: string };
    answer(trustId, "approve", "intruder");
    answer("tr_0000000000000000", "approve");
    hub.receive("shell", JSON.stringify({ type: "trust.answer", id: trustId, answer: { kind: "permission", decision: "always" } }));
    hub.receive("shell", JSON.stringify({ type: "trust.answer", id: "../etc", answer: { kind: "permission", decision: "approve" } }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(owner.filter((frame) => frame.type === "error")).toHaveLength(2);
    expect(broker.size).toBe(1);
    expect(await h.grants.list(OWNER, view)).toEqual([]);
    expect(submitApproval).not.toHaveBeenCalled();
  });

  it("cannot be answered by the view: its own permissions.request action grants nothing", async () => {
    const view = await viewUsing(h.repository, {
      actions: { press: { op: "chats.approve", input: { ...APPROVE } }, ask: { op: "permissions.request", input: { scope: "chats.approve" } } },
    });
    const reply = await act(view, { nodeId: "n_root", event: "ask" });
    expect(reply.status).toBe(202);
    expect(await h.grants.list(OWNER, view)).toEqual([]);
    expect((await act(view)).status).toBe(202);
  });

  it("expires an unanswered prompt, after which the answer does nothing", async () => {
    const view = await approveView();
    const { trustId } = await (await act(view)).json() as { trustId: string };
    now += 10 * 60_000 + 1;
    broker.sweep();
    expect(owner).toContainEqual({ type: "trust.resolved", id: trustId, outcome: "expired" });
    answer(trustId, "approve");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await h.grants.list(OWNER, view)).toEqual([]);
  });

  it("keeps one prompt per view and scope, and replays open prompts to a shell that connects later", async () => {
    const view = await approveView();
    const first = await (await act(view)).json() as { trustId: string };
    const second = await (await act(view)).json() as { trustId: string };
    expect(second.trustId).toBe(first.trustId);
    expect(broker.size).toBe(1);
    expect(broker.frames(OWNER).map((frame) => JSON.parse(frame))).toEqual([expect.objectContaining({ type: "trust.request" })]);
    expect(broker.frames(OTHER)).toEqual([]);
  });

  it("refuses host ops, unknown nodes or events, and oversized bodies without running anything", async () => {
    const view = await viewUsing(h.repository, { actions: { open: { op: "view.open", input: { view: "view_01JF9M4TAAAAAAAA" } } } });
    expect((await act(view, { nodeId: "n_root", event: "open" })).status).toBe(400);
    expect((await act(view, { nodeId: "n_missing", event: "open" })).status).toBe(400);
    expect((await act(view, { nodeId: "n_root", event: "open", op: "chats.approve" })).status).toBe(400);
    expect((await act(view, { nodeId: "n_root", event: "open", row: { blob: "x".repeat(9_000) } })).status).toBe(413);
    expect(requests()).toEqual([]);
  });
});
