// Spec 2797 → Security → Scopes: risky scopes ask the owner once per view
// through `permissions.request`. Faults caught: a view approving or starting
// agents with no grant, an approval for one view leaking to another, a grant
// for a scope the view never declared, a forged installation, a grant lost on
// restart (the owner asked again), and a scope list typed by hand instead of
// computed from the view.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBlackboardOps } from "../../../packages/gateway/src/blackboard/ops/index.js";
import { ViewPermissions } from "../../../packages/gateway/src/blackboard/ops/permissions.js";
import { requiredViewScopes } from "../../../packages/gateway/src/blackboard/ops/scopes.js";
import { ctx, harness, OTHER, OWNER, viewUsing, type Harness } from "./setup.js";

const APPROVE = { chatId: "chat_one", runId: "run_1", approvalId: "ap_1", decision: "approve" } as const;

describe("risky scopes ask once per view", () => {
  let h: Harness;
  let submitApproval: ReturnType<typeof vi.fn>;
  let startSession: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    h = await harness();
    submitApproval = vi.fn(async () => ({ approvalId: "ap_1", decision: "approve", submission: "accepted" }));
    startSession = vi.fn(async () => ({ ok: true, status: 201, session: { id: "sess_new", ownerId: OWNER } }));
  });
  afterEach(async () => {
    await h.destroy();
  });

  const ops = (permissions = h.permissions) => createBlackboardOps({
    permissions,
    chats: { submitApproval } as never,
    agents: { startSession } as never,
    log: { warn: vi.fn() },
  });
  const approveView = (owner = OWNER) => viewUsing(h.repository, { actions: { approve: { op: "chats.approve", input: { ...APPROVE } } } }, owner);

  it("refuses chats.approve until the owner approves the view, then asks no more", async () => {
    const view = await approveView();
    const installation = h.permissions.installation(OWNER, view);
    expect(installation).toMatch(/^[a-f0-9]{64}$/);

    const first = await ops().call("chats.approve", APPROVE, ctx(view));
    expect(first).toEqual({ ok: false, error: { code: "approval_required", message: expect.any(String), scope: "chats.approve", installation } });
    expect(submitApproval).not.toHaveBeenCalled();

    // The host asks through permissions.request, which answers with the same challenge.
    const asked = await ops().call("permissions.request", { scope: "chats.approve" }, ctx(view));
    expect(asked.ok ? null : asked.error).toEqual(expect.objectContaining({ code: "approval_required", scope: "chats.approve", installation }));

    // The owner approves in the host prompt; the host records it once.
    expect(await h.permissions.grant(OWNER, view, "chats.approve", installation)).toBe(true);
    expect(await ops().call("permissions.request", { scope: "chats.approve" }, ctx(view))).toEqual({ ok: true, result: { granted: true } });
    expect(await ops().call("chats.approve", APPROVE, ctx(view))).toEqual({ ok: true, result: { ok: true } });
    expect(await ops().call("chats.approve", APPROVE, ctx(view))).toEqual({ ok: true, result: { ok: true } });
    expect(submitApproval).toHaveBeenCalledTimes(2);
    expect(submitApproval.mock.calls[0]!.slice(0, 4)).toEqual([{ type: "personal", ownerId: OWNER }, "chat_one", "run_1", "ap_1"]);
  });

  it("keeps the approval to its own view", async () => {
    const first = await approveView();
    const second = await approveView();
    await h.permissions.grant(OWNER, first, "chats.approve", h.permissions.installation(OWNER, first));
    const reply = await ops().call("chats.approve", APPROVE, ctx(second));
    expect(reply.ok ? null : reply.error).toEqual(expect.objectContaining({
      code: "approval_required", installation: h.permissions.installation(OWNER, second),
    }));
    expect(h.permissions.installation(OWNER, first)).not.toBe(h.permissions.installation(OWNER, second));
    expect(h.permissions.installation(OTHER, first)).not.toBe(h.permissions.installation(OWNER, first));
  });

  it("refuses the call, the request and the grant when the view does not declare the scope", async () => {
    const view = await viewUsing(h.repository, { sources: { apps: { op: "apps.list" } } });
    const installation = h.permissions.installation(OWNER, view);
    const reply = await ops().call("chats.approve", APPROVE, ctx(view));
    expect(reply.ok ? null : reply.error).toEqual(expect.objectContaining({ code: "undeclared", scope: "chats.approve" }));
    const asked = await ops().call("permissions.request", { scope: "chats.approve" }, ctx(view));
    expect(asked.ok ? null : asked.error.code).toBe("undeclared");
    expect(await h.permissions.grant(OWNER, view, "chats.approve", installation)).toBe(false);
    expect(submitApproval).not.toHaveBeenCalled();
  });

  it("refuses a grant with a forged installation or for another owner", async () => {
    const view = await approveView();
    expect(await h.permissions.grant(OWNER, view, "chats.approve", "f".repeat(64))).toBe(false);
    expect(await h.permissions.grant(OTHER, view, "chats.approve", h.permissions.installation(OTHER, view))).toBe(false);
    const reply = await ops().call("chats.approve", APPROVE, ctx(view));
    expect(reply.ok ? null : reply.error.code).toBe("approval_required");
  });

  it("asks once per view for agents.start too", async () => {
    const view = await viewUsing(h.repository, { actions: { run: { op: "agents.start", input: { agent: "codex" } } } });
    const denied = await ops().call("agents.start", { agent: "codex", prompt: "Tidy the repo" }, ctx(view));
    expect(denied.ok ? null : denied.error).toEqual(expect.objectContaining({ code: "approval_required", scope: "agents.run" }));
    expect(startSession).not.toHaveBeenCalled();
    await h.permissions.grant(OWNER, view, "agents.run", h.permissions.installation(OWNER, view));
    expect(await ops().call("agents.start", { agent: "codex", prompt: "Tidy the repo" }, ctx(view))).toEqual({ ok: true, result: { id: "sess_new" } });
    expect(startSession.mock.calls[0]![0]).toEqual(expect.objectContaining({
      ownerScope: { type: "user", id: OWNER },
      request: { kind: "agent", agent: "codex", prompt: "Tidy the repo" },
    }));
  });

  it("keeps a grant across a restart", async () => {
    const view = await approveView();
    await h.permissions.grant(OWNER, view, "chats.approve", h.permissions.installation(OWNER, view));
    const restarted = new ViewPermissions({ views: h.repository, grants: h.grants });
    expect(await ops(restarted).call("chats.approve", APPROVE, ctx(view))).toEqual({ ok: true, result: { ok: true } });
  });

  it("forgets nothing for a deleted view, but refuses it as not found", async () => {
    const view = await approveView();
    await h.permissions.grant(OWNER, view, "chats.approve", h.permissions.installation(OWNER, view));
    const { revision } = await h.repository.getView(OWNER, view);
    await h.repository.deleteView(OWNER, view, { baseRevision: revision });
    const reply = await ops().call("chats.approve", APPROVE, ctx(view));
    expect(reply.ok ? null : reply.error.code).toBe("not_found");
  });
});

describe("a view's scopes are computed from its sources and actions", () => {
  it("collects every App OS operation, including nested actions, and ignores host ops", () => {
    const scopes = requiredViewScopes({
      id: "view_01JF9M4T", kind: "app", name: "Inbox", apps: [],
      sources: { chats: { op: "chats.list" }, apps: { op: "apps.list" }, derived: { from: "chats", transform: [] }, data: { op: "db.find" } },
      root: { id: "n_root", type: "layout.stack", actions: { go: { op: "view.open" } }, children: [
        { id: "n_list", type: "list", actions: { approve: { op: "chats.approve" }, toast: { op: "toast" } } },
        { id: "n_tabs", type: "layout.stack", children: [{ id: "n_run", type: "list", actions: { run: { op: "agents.start" } } }] },
      ] },
    } as never);
    expect([...scopes].sort()).toEqual(["agents.run", "chats.approve", "chats.read"]);
  });
});
