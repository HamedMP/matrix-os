// Spec 2797 → Concurrency, Resource limits (T060). Faults caught: two turns
// changing one view; a fourth running turn for one owner; parallel requests
// slipping past the 30-a-minute limit; a commit that overwrites an edit the
// owner made during the turn, or refuses one that touched other nodes.
import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { createComposeRoutes } from "../../../packages/gateway/src/blackboard/compose-routes.js";
import { aborted, createHarness, OWNER, PRINCIPAL, until, type Harness } from "./compose-harness.js";

const LABEL = [{ op: "replace", path: "/root/children/0/props/label", value: "Spent this month" }];

function app(harness: Harness) {
  const routes = new Hono();
  routes.route("/api/blackboard", createComposeRoutes({
    compose: harness.compose, gate: { isEnabled: async () => true }, getUserId: () => OWNER, getPrincipal: () => PRINCIPAL,
  }));
  return routes;
}

function post(routes: Hono, body: unknown) {
  return routes.request("/api/blackboard/compose", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

describe("compose concurrency", () => {
  let harness: Harness;
  afterEach(async () => harness?.close());

  it("runs one turn per view and three per owner", async () => {
    harness = await createHarness();
    harness.setScript(async (_tools, input) => aborted(input.signal));
    const views = await Promise.all([1, 2, 3, 4].map(() => harness.createMoney()));
    const same = await Promise.allSettled([0, 1].map(() => harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "x", model: "auto", context: { viewId: views[0]!.id } })));
    expect(same.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((same.find((result) => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "view_busy" });

    await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "x", model: "auto", context: { viewId: views[1]!.id } });
    await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "x", model: "auto", context: { viewId: views[2]!.id } });
    await expect(harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "x", model: "auto", context: { viewId: views[3]!.id } }))
      .rejects.toMatchObject({ code: "owner_busy" });
  });

  it("answers 409 for a busy view and 429 past the per-owner limits over HTTP", async () => {
    harness = await createHarness();
    harness.setScript(async (_tools, input) => aborted(input.signal));
    const routes = app(harness);
    const { id } = await harness.createMoney();
    expect((await post(routes, { text: "x", context: { viewId: id } })).status).toBe(202);
    const busy = await post(routes, { text: "x", context: { viewId: id } });
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ code: "view_busy" });
    await post(routes, { text: "x" });
    await post(routes, { text: "x" });
    expect((await post(routes, { text: "x" })).status).toBe(429);
  });

  it("starts exactly 30 turns a minute under 40 parallel requests", async () => {
    harness = await createHarness({ limits: { perOwner: 100 } });
    harness.setScript(async (_tools, input) => aborted(input.signal));
    const routes = app(harness);
    const statuses = (await Promise.all(Array.from({ length: 40 }, () => post(routes, { text: "Make a view" })))).map((response) => response.status);
    expect(statuses.filter((status) => status === 202)).toHaveLength(30);
    expect(statuses.filter((status) => status === 429)).toHaveLength(10);
    expect(await harness.rows()).toHaveLength(30);
  });

  it("rebases the draft onto an owner edit to a different node", async () => {
    harness = await createHarness();
    const { id } = await harness.createMoney();
    let release!: () => void;
    const edited = new Promise<void>((resolve) => { release = resolve; });
    harness.setScript(async (tools) => {
      await tools.views_patch!({ viewId: id, ops: LABEL, note: "Label" });
      await edited;
      expect((await tools.views_commit!({ viewId: id, summary: "Renamed the total" })).data).toEqual({ ok: true, revision: 3 });
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Rename", model: "auto", context: { viewId: id } });
    await until(() => harness.frames.some((frame) => frame.type === "compose.op"));
    await harness.repository.patchView(OWNER, id, { baseRevision: 1, mutationId: "owner_edit", ops: [{ op: "replace", path: "/root/children/1/props/format", value: "currency:USD" }], summary: "Dollars", author: "owner" });
    release();
    await until(() => harness.compose.get(OWNER, turnId)?.status === "done");
    const { view, revision } = await harness.repository.getView(OWNER, id);
    expect(revision).toBe(3);
    expect(view.root.children![0]!.props!.label).toBe("Spent this month");
    expect(view.root.children![1]!.props!.format).toBe("currency:USD");
  });

  it("fails the turn and keeps the owner's edit when both changed the same node", async () => {
    harness = await createHarness();
    const { id } = await harness.createMoney();
    let release!: () => void;
    const edited = new Promise<void>((resolve) => { release = resolve; });
    let commit: { isError: boolean; data: any } | undefined;
    harness.setScript(async (tools) => {
      await tools.views_patch!({ viewId: id, ops: LABEL, note: "Label" });
      await edited;
      commit = await tools.views_commit!({ viewId: id, summary: "Renamed the total" });
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Rename", model: "auto", context: { viewId: id } });
    await until(() => harness.frames.some((frame) => frame.type === "compose.op"));
    await harness.repository.patchView(OWNER, id, { baseRevision: 1, mutationId: "owner_edit", ops: [{ op: "replace", path: "/root/children/0/props/label", value: "Owner's label" }], summary: "Owner rename", author: "owner" });
    release();
    await until(() => harness.compose.get(OWNER, turnId)?.status === "failed");
    expect(commit!.data).toEqual({ ok: false, stop: true });
    expect(harness.compose.get(OWNER, turnId)!.error).toEqual({ code: "view_changed", message: "This view changed while Matrix was working." });
    const { view, revision } = await harness.repository.getView(OWNER, id);
    expect(revision).toBe(2);
    expect(view.root.children![0]!.props!.label).toBe("Owner's label");
  });
});
