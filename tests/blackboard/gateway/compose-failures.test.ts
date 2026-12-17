// Spec 2797 → Failure modes, Auth matrix (T061). Faults caught: a question
// the owner has not answered that picks an option, saves the draft or throws
// it away early; a turn clock that runs while the owner thinks; a refusal
// that starts a turn, stores a row or asks for Matrix funding anyway; and
// compose routes reachable without the owner, with the flag off, from an
// agent's bearer, or for another owner's turn.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono, type Context } from "hono";
import { createComposeRoutes } from "../../../packages/gateway/src/blackboard/compose-routes.js";
import { createHarness, fundingSummary, OTHER, OWNER, PRINCIPAL, snapshot, until, type Harness } from "./compose-harness.js";

const LABEL = [{ op: "replace", path: "/root/children/0/props/label", value: "Spent in euros" }];

describe("views_ask", () => {
  let harness: Harness;
  afterEach(async () => harness?.close());

  it("stops the turn with 'Waiting for your answer', keeps the draft, and resumes it on a late answer", async () => {
    harness = await createHarness({ limits: { askMs: 40 } });
    const { id } = await harness.createMoney();
    const asked: unknown[] = [];
    harness.setScript(async (tools, input) => {
      if (input.prompt.includes("The owner answered: EUR")) {
        expect((await tools.views_commit!({ viewId: id, summary: "Shown in euros" })).data).toEqual({ ok: true, revision: 2 });
        return;
      }
      await tools.views_patch!({ viewId: id, ops: LABEL, note: "Label" });
      asked.push((await tools.views_ask!({ question: "Which currency?", options: ["EUR", "USD"] })).data);
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Show my spending", model: "auto", context: { viewId: id } });
    await until(() => harness.compose.get(OWNER, turnId)?.status === "waiting");

    expect(asked).toEqual([{ answered: false }]);
    expect(harness.frames).toContainEqual(expect.objectContaining({ type: "compose.status", turnId, step: "waiting", text: "Waiting for your answer" }));
    const question = harness.frames.find((frame) => frame.type === "compose.ask")!;
    expect(question).toMatchObject({ text: "Which currency?", options: ["EUR", "USD"] });
    expect((await harness.repository.getView(OWNER, id)).revision).toBe(1);
    expect(harness.compose.registry.get(OWNER, turnId)!.draft.ops).toEqual(LABEL);
    await until(async () => (await harness.rows())[0]?.status === "waiting");

    expect(harness.compose.answer(OWNER, turnId, question.questionId, "EUR")).toBe("ok");
    await until(() => harness.compose.get(OWNER, turnId)?.status === "done");
    expect((await harness.repository.getView(OWNER, id)).view.root.children![0]!.props!.label).toBe("Spent in euros");
  });

  it("drops a waiting draft after 10 minutes and refuses the answer", async () => {
    let now = Date.now();
    harness = await createHarness({ limits: { askMs: 30 }, now: () => now });
    const { id } = await harness.createMoney();
    harness.setScript(async (tools) => {
      await tools.views_patch!({ viewId: id, ops: LABEL, note: "Label" });
      await tools.views_ask!({ question: "Which currency?", options: ["EUR", "USD"] });
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Show my spending", model: "auto", context: { viewId: id } });
    await until(() => harness.compose.get(OWNER, turnId)?.status === "waiting");
    const question = harness.frames.find((frame) => frame.type === "compose.ask")!;

    now += 10 * 60_000 - 1_000;
    harness.compose.sweep();
    expect(harness.compose.get(OWNER, turnId)?.status).toBe("waiting");
    now += 2_000;
    harness.compose.sweep();
    expect(harness.compose.get(OWNER, turnId)).toBeNull();
    expect(harness.compose.answer(OWNER, turnId, question.questionId, "EUR")).toBe("not_found");
    await until(async () => (await harness.rows())[0]?.error_code === "expired");
    expect((await harness.repository.getView(OWNER, id)).revision).toBe(1);
  });

  it("pauses the turn clock while the owner answers", async () => {
    harness = await createHarness({ limits: { turnMs: 150 } });
    const { id } = await harness.createMoney();
    harness.setScript(async (tools) => {
      const answer = await tools.views_ask!({ question: "Which currency?", options: ["EUR", "USD"] });
      expect(answer.data).toEqual({ answered: true, answer: "USD" });
      await tools.views_patch!({ viewId: id, ops: LABEL, note: "Label" });
      await tools.views_commit!({ viewId: id, summary: "Relabelled" });
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Show my spending", model: "auto", context: { viewId: id } });
    await until(() => harness.frames.some((frame) => frame.type === "compose.ask"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const question = harness.frames.find((frame) => frame.type === "compose.ask")!;
    expect(harness.compose.answer(OWNER, turnId, question.questionId, "USD")).toBe("ok");
    await until(() => harness.compose.get(OWNER, turnId)?.status === "done");
  });
});

describe("refusals before a turn starts", () => {
  let harness: Harness;
  afterEach(async () => harness?.close());

  it("refuses with no runnable route and holds nothing", async () => {
    const summary = fundingSummary(1_000_000);
    harness = await createHarness({ snapshot: snapshot([]), funded: { summary } });
    await expect(harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "x", model: "auto", context: {} }))
      .rejects.toMatchObject({ code: "no_route" });
    expect(harness.compose.registry.size).toBe(0);
    expect(await harness.rows()).toEqual([]);
    expect(harness.run).not.toHaveBeenCalled();
    expect(summary.getFundingSummary).not.toHaveBeenCalled();
  });

  it("refuses a Matrix AI turn with no budget left and holds nothing", async () => {
    const summary = fundingSummary(0);
    harness = await createHarness({ snapshot: snapshot(["matrix"]), funded: { summary }, limits: { perMinute: 1 } });
    await expect(harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "x", model: "auto", context: {} }))
      .rejects.toMatchObject({ code: "no_budget" });
    expect(summary.getFundingSummary).toHaveBeenCalledTimes(1);
    expect(harness.compose.registry.size).toBe(0);
    expect(await harness.rows()).toEqual([]);
    expect(harness.run).not.toHaveBeenCalled();
    // The one start allowed this minute was not spent either.
    harness.providers.getSnapshot.mockResolvedValue(snapshot(["owner_key"]));
    await expect(harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "x", model: "auto", context: {} })).resolves.toHaveProperty("turnId");
  });

  it("refuses a Matrix AI route on a runtime without Matrix funding", async () => {
    harness = await createHarness({ snapshot: snapshot(["matrix"]) });
    await expect(harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "x", model: "auto", context: {} }))
      .rejects.toMatchObject({ code: "no_route" });
  });
});

describe("compose routes", () => {
  let harness: Harness | undefined;
  afterEach(async () => {
    await harness?.close();
    harness = undefined;
  });

  async function routes(options: { user?: string | null; enabled?: boolean; agent?: boolean } = {}) {
    harness ??= await createHarness({ snapshot: snapshot([]) });
    const app = new Hono();
    app.route("/api/blackboard", createComposeRoutes({
      compose: harness!.compose, gate: { isEnabled: async () => options.enabled ?? true },
      getUserId: () => {
        if (options.user === null) throw new Error("no principal");
        return options.user ?? OWNER;
      },
      getPrincipal: () => PRINCIPAL,
      isComposeCaller: (_c: Context) => !options.agent,
    }));
    return app;
  }
  const post = (app: Hono, path: string, body: string) => app.request(`/api/blackboard${path}`, { method: "POST", headers: { "content-type": "application/json" }, body });

  it("enforces the auth matrix before reading the body", async () => {
    expect((await post(await routes({ user: null }), "/compose", "{}")).status).toBe(401);
    expect((await post(await routes({ enabled: false }), "/compose", "{}")).status).toBe(404);
    expect((await post(await routes({ agent: true }), "/compose", JSON.stringify({ text: "x" }))).status).toBe(403);
    expect((await post(await routes(), "/compose", JSON.stringify({ text: "x".repeat(17_000) }))).status).toBe(413);
    expect((await post(await routes(), "/compose", JSON.stringify({ text: "x", context: { viewId: "../../etc" } }))).status).toBe(400);
    expect((await post(await routes(), "/compose/not-a-turn/stop", "{}")).status).toBe(400);
  });

  it("answers 422 with a fixed message when no route is ready", async () => {
    const response = await post(await routes(), "/compose", JSON.stringify({ text: "Make a view" }));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "No AI model is ready. Connect one in Settings, under Agents & providers.", code: "no_route", settings: "agents-and-providers" });
  });

  it("lists the owner's own compose history, newest first, with bounded queries", async () => {
    harness = await createHarness();
    harness.setScript(async () => "Nothing to change.");
    const { id } = await harness.createMoney();
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Anything new?", model: "auto", context: { viewId: id } });
    await until(async () => (await harness!.compose.history(OWNER, { viewId: id, limit: 5 })).some((turn) => turn.status === "done"));
    const mine = await (await routes()).request(`/api/blackboard/compose/history?viewId=${id}&limit=5`);
    expect(mine.status).toBe(200);
    expect(await mine.json()).toEqual({ turns: [expect.objectContaining({ id: turnId, prompt: "Anything new?", outcome: "Nothing to change.", status: "done", viewId: id })] });
    expect(await (await (await routes({ user: OTHER })).request(`/api/blackboard/compose/history?viewId=${id}`)).json()).toEqual({ turns: [] });
    expect((await (await routes()).request("/api/blackboard/compose/history?viewId=../etc")).status).toBe(400);
    expect((await (await routes()).request("/api/blackboard/compose/history?limit=5000")).status).toBe(400);
  });

  it("hides another owner's turn", async () => {
    harness = await createHarness();
    harness.setScript(async (_tools, input) => new Promise((resolve) => input.signal.addEventListener("abort", () => resolve())));
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "x", model: "auto", context: {} });
    const other = await routes({ user: OTHER });
    expect((await other.request(`/api/blackboard/compose/${turnId}`)).status).toBe(404);
    expect((await post(other, `/compose/${turnId}/stop`, "")).status).toBe(404);
    expect((await post(other, `/compose/${turnId}/answer`, JSON.stringify({ questionId: "q_0123456789abcdef", answer: "EUR" }))).status).toBe(404);
    expect(harness.compose.get(OWNER, turnId)?.status).toBe("running");
    const mine = await routes();
    expect((await post(mine, `/compose/${turnId}/stop`, "")).status).toBe(200);
    expect(harness.compose.get(OWNER, turnId)?.status).toBe("stopped");
  });

  it("keeps provider and database detail out of failures", async () => {
    harness = await createHarness();
    harness.providers.getSnapshot.mockRejectedValueOnce(new Error("postgres://user:secret@db/matrix refused"));
    const response = await post(await routes(), "/compose", JSON.stringify({ text: "x" }));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toMatch(/postgres|secret/);
    vi.clearAllMocks();
  });
});
