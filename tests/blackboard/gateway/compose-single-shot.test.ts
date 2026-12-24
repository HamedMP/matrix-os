// Spec 2797 → "Models and cost reuse what Matrix already has". Faults caught:
// an owner whose only working AI is their own subscription (the Codex login)
// told "No AI model is ready"; Matrix AI out of credit refusing a turn another
// route could run; an explicit pick overridden; a single-shot answer saved
// without the draft's checks, the commit repair rule or the compose frames;
// unreadable answers retried without end or saved partly.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { listComposeRoutes, resolveComposeRoute, type OwnComposeRoutes } from "../../../packages/gateway/src/blackboard/compose-routing.js";
import { createComposeRunner } from "../../../packages/gateway/src/blackboard/compose-runner.js";
import { createHarness, FLASH, fundingSummary, OWNER, PRINCIPAL, snapshot, until, type Harness } from "./compose-harness.js";

const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const CODEX = { harnessId: "harness_codex", accountId: "owner_codex", accessSourceId: "owner_openai_profile", modelId: "provider-default" };
const OWN: OwnComposeRoutes = { routes: [CODEX], active: null };

function ownAi(answers: string[], active = false) {
  const prompts: string[] = [];
  const complete = vi.fn(async ({ prompt }: { prompt: string }) => {
    prompts.push(prompt);
    return answers.shift() ?? "";
  });
  return { prompts, complete, ai: { routes: vi.fn(async () => ({ routes: [CODEX], active: active ? CODEX : null })), complete } };
}

const RENAMED = JSON.stringify({ ops: [{ op: "replace", path: "/root/children/0/props/label", value: "Spent this month" }], summary: "Renamed the total" });
const NEW_VIEW = (label = "My apps") => "Here it is:\n```json\n" + JSON.stringify({
  view: { name: "Apps", sources: { apps: { op: "apps.list" } }, root: { id: "n_root", type: "layout.stack", children: [{ id: "n_apps", type: "app.grid", props: { label }, bind: { apps: "apps" } }] } },
  summary: "Made an apps view",
}) + "\n```";

describe("own-subscription routes", () => {
  it("are offered, and run on Auto when nothing else can", () => {
    expect(listComposeRoutes(snapshot([]), NOW, OWN)).toEqual([{ accessSourceId: "owner_openai_profile", modelId: "provider-default", funded: false }]);
    expect(resolveComposeRoute(snapshot([]), "auto", NOW, "standard", OWN)).toMatchObject({ runner: "single_shot", selection: CODEX });
    expect(() => resolveComposeRoute(snapshot([]), "auto", NOW, "standard", { routes: [], active: null })).toThrow(expect.objectContaining({ code: "no_route" }));
  });

  it("follow the owner's active route first, then Matrix AI, and an explicit pick", () => {
    expect(resolveComposeRoute(snapshot(["matrix"]), "auto", NOW, "standard", OWN)).toMatchObject({ runner: "funded", modelId: FLASH });
    expect(resolveComposeRoute(snapshot(["matrix"]), "auto", NOW, "standard", { routes: [CODEX], active: CODEX })).toMatchObject({ runner: "single_shot" });
    expect(resolveComposeRoute(snapshot(["matrix"]), { accessSourceId: "owner_openai_profile", modelId: "provider-default" }, NOW, "standard", OWN)).toMatchObject({ runner: "single_shot", selection: CODEX });
    expect(resolveComposeRoute(snapshot(["matrix"]), { accessSourceId: "matrix_cloudflare", modelId: FLASH }, NOW, "standard", { routes: [CODEX], active: CODEX })).toMatchObject({ runner: "funded" });
  });
});

describe("single-shot compose", () => {
  let harness: Harness;
  afterEach(async () => harness?.close());

  async function setup(answers: string[], options: { matrix?: number; active?: boolean } = {}) {
    const own = ownAi(answers, options.active);
    const runner = createComposeRunner({ homePath: "/home/owner", env: {}, ownAi: own.ai });
    harness = await createHarness({
      snapshot: snapshot(options.matrix === undefined ? [] : ["matrix"]),
      ...(options.matrix === undefined ? {} : { funded: { summary: fundingSummary(options.matrix) } }),
      ownAi: own.ai, runner,
    });
    return own;
  }

  async function finished(turnId: string) {
    await until(() => ["done", "failed"].includes(harness.compose.get(OWNER, turnId)?.status ?? ""));
    return harness.compose.get(OWNER, turnId)!;
  }

  it("runs on the Codex login when Matrix AI is out of credit, and commits through the draft's checks", async () => {
    const own = await setup([RENAMED], { matrix: 0 });
    const { id } = await harness.createMoney();
    expect(await harness.compose.routes(AbortSignal.timeout(1_000))).toContainEqual({ accessSourceId: "owner_openai_profile", modelId: "provider-default", funded: false });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Call it spent this month", model: "auto", context: { viewId: id } });
    expect(await finished(turnId)).toMatchObject({ status: "done", revision: 2, summary: "Renamed the total" });
    expect((await harness.repository.getView(OWNER, id)).view.root.children![0]!.props!.label).toBe("Spent this month");
    expect(own.complete).toHaveBeenCalledWith(expect.objectContaining({ selection: CODEX }));
    // The skill, the catalog, fenced samples and the current view, in one prompt.
    expect(own.prompts[0]).toContain("Answer with one JSON object");
    expect(own.prompts[0]).toContain("app.grid");
    expect(own.prompts[0]).toContain("EXTERNAL_UNTRUSTED_CONTENT");
    expect(own.prompts[0]).toContain("Spent in December");
    const steps = harness.frames.filter((frame) => frame.type === "compose.status").map((frame) => frame.step);
    expect(steps).toEqual(["plan", "data", "layout", "check"]);
    const types = harness.frames.map((frame) => frame.type);
    expect(types.indexOf("compose.op")).toBeLessThan(types.indexOf("compose.done"));
  });

  it("makes a new view from a whole-view answer", async () => {
    await setup([NEW_VIEW()]);
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Show my apps", model: "auto", context: {} });
    const state = await finished(turnId);
    expect(state).toMatchObject({ status: "done", summary: "Made an apps view" });
    const { view } = await harness.repository.getView(OWNER, state.viewId) as { view: BlackboardView };
    expect(view).toMatchObject({ name: "Apps", sources: { apps: { op: "apps.list" } } });
  });

  it("asks again with the rules when an answer is not JSON or breaks a rule, and commits the repair", async () => {
    const own = await setup(["Sure! I will make it.", NEW_VIEW("welcome to your apps"), NEW_VIEW()]);
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Show my apps", model: "auto", context: {} });
    expect(await finished(turnId)).toMatchObject({ status: "done", summary: "Made an apps view" });
    expect(own.prompts).toHaveLength(3);
    expect(own.prompts[1]).toContain("not one JSON object");
    expect(own.prompts[2]).toContain("copy");
  });

  it("refuses an answer that stays unreadable, leaving the view unchanged", async () => {
    const own = await setup(["no", "{\"view\": 3}", "still no"]);
    const { id } = await harness.createMoney();
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Tidy this", model: "auto", context: { viewId: id } });
    expect(await finished(turnId)).toMatchObject({ status: "failed", error: { code: "invalid" } });
    expect(own.prompts).toHaveLength(3);
    expect((await harness.repository.getView(OWNER, id)).revision).toBe(1);
  });

  it("makes openable app folders from the owner's own words", async () => {
    // "folders should be openable and then I see what apps are inside" failed as invalid: no block opened a group.
    const folders = JSON.stringify({
      view: { name: "Apps", sources: { apps: { op: "apps.list" } }, root: { id: "n_root", type: "layout.grid", children: [
        { id: "n_games", type: "app.folder", props: { label: "Games" }, bind: { apps: "apps | filter:category=games" }, actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } } } },
        { id: "n_work", type: "app.folder", props: { label: "Work" }, bind: { apps: "apps | filter:category=productivity" }, actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } } } },
      ] } },
      summary: "Put your apps in folders",
    });
    const own = await setup([folders]);
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "folders should be openable and then I see what apps are inside", model: "auto", context: {} });
    expect(await finished(turnId)).toMatchObject({ status: "done", summary: "Put your apps in folders" });
    expect(own.prompts[0]).toContain("app.folder");
  });

  it("keeps an owner-safe reason when every answer breaks a rule, and asks for a reply on the last try", async () => {
    const unknown = (n: number) => JSON.stringify({
      view: { name: "Apps", sources: { apps: { op: "apps.list" } }, root: { id: "n_root", type: "layout.stack", children: [{ id: `n_${n}`, type: "app.drawer", props: { secret: "sk-live-123" }, bind: { apps: "apps" } }] } },
      summary: "Made folders",
    });
    const own = await setup([unknown(1), unknown(2), unknown(3)]);
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "folders should be openable", model: "auto", context: {} });
    const state = await finished(turnId);
    expect(state).toMatchObject({ status: "failed", error: { code: "invalid" } });
    expect(state.error!.message).toBe("Matrix could not build that view: it used a block Matrix does not have. Try saying it another way.");
    expect(own.prompts[2]).toContain("This is your last answer");
    expect(own.prompts[2]).toContain("\"reply\"");
    await until(async () => (await harness.compose.history(OWNER, { limit: 10 })).some((turn) => turn.status === "failed"));
    const [turn] = await harness.compose.history(OWNER, { limit: 10 });
    expect(turn!.outcome).toBe(state.error!.message);
    expect(JSON.stringify(turn)).not.toMatch(/app\.drawer|sk-live/);
  });

  it("answers a question without changing the view", async () => {
    await setup([JSON.stringify({ reply: "You spent most on food." })]);
    const { id } = await harness.createMoney();
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Where did my money go?", model: "auto", context: { viewId: id } });
    expect(await finished(turnId)).toMatchObject({ status: "done", revision: null, reply: "You spent most on food." });
  });

  it("changes the space theme from a space answer", async () => {
    // "I can't change the space theme": the single answer had no way to reach the space.
    const own = await setup([JSON.stringify({ space: { theme: { preset: "paper", overrides: { accent: "#2F6FDB" } } }, summary: "Paper theme" })]);
    const { id } = await harness.createMoney();
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Make it paper", model: "auto", context: { viewId: id } });
    expect(await finished(turnId)).toMatchObject({ status: "done", summary: "Paper theme" });
    expect((await harness.repository.getOrCreateSpace(OWNER)).space.theme).toMatchObject({ preset: "paper" });
    expect(own.prompts[0]).toContain("\"space\"");
    expect(own.prompts[0]).toContain("The space now:");
  });

  it("tells the model what earlier turns on this view asked and did", async () => {
    // "The agent can't tell what happened": each turn started with no memory of the last.
    const own = await setup([RENAMED, JSON.stringify({ reply: "I renamed the total." })]);
    const { id } = await harness.createMoney();
    const first = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Call it spent this month", model: "auto", context: { viewId: id } });
    await finished(first.turnId);
    await until(async () => (await harness.compose.history(OWNER, { viewId: id, limit: 10 })).some((turn) => turn.outcome === "Renamed the total"));
    const second = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "What did you just do?", model: "auto", context: { viewId: id } });
    await finished(second.turnId);
    expect(own.prompts[1]).toContain("Earlier in this conversation");
    expect(own.prompts[1]).toContain("Call it spent this month");
    expect(own.prompts[1]).toContain("Renamed the total");
    const history = await harness.compose.history(OWNER, { viewId: id, limit: 10 });
    expect(history.map((turn) => [turn.prompt, turn.outcome])).toEqual([
      ["What did you just do?", "I renamed the total."],
      ["Call it spent this month", "Renamed the total"],
    ]);
  });

  it("keeps the no-credit answer when the owner picked Matrix AI, and no-route only when nothing can run", async () => {
    await setup([], { matrix: 0 });
    await expect(harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Tidy", model: { accessSourceId: "matrix_cloudflare", modelId: FLASH }, context: {} }))
      .rejects.toMatchObject({ code: "no_budget" });
    await harness.close();
    harness = await createHarness({ snapshot: snapshot([]), ownAi: { routes: async () => ({ routes: [], active: null }), complete: vi.fn() } });
    await expect(harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Tidy", model: "auto", context: {} })).rejects.toMatchObject({ code: "no_route" });
  });
});
