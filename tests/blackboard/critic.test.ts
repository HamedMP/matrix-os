// Spec 2797 → Quality loop, Failure modes, Resource limits (T103).
// Faults caught: a static render that executes or leaks owner text as markup;
// a critic that sends owner data to the model; a review that holds a turn past
// 20 s or runs twice at once for one owner; a below-bar view that ends the turn
// without the kernel's revision pass, gets more than one pass, or loses the
// first commit when the pass saves nothing or is stopped; a critic that runs
// without a vision route; and a scorer call that skips the funded relay's claim.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import type { Theme } from "@matrix-os/contracts/blackboard";
import { renderViewHtml } from "../../packages/gateway/src/blackboard/render.js";
import { createBlockCatalog } from "../../packages/gateway/src/blackboard/validate.js";
import { DesignCritic, meetsBar, type CriticRequest, type CriticScorer } from "../../packages/gateway/src/blackboard/critic.js";
import { createFundedCriticScorer } from "../../packages/gateway/src/blackboard/critic-scorer.js";
import type { ComposeRoute } from "../../packages/gateway/src/blackboard/compose-routing.js";
import { aborted, createHarness, OWNER, PRINCIPAL, SONNET, snapshot, until, type Harness } from "./gateway/compose-harness.js";
import { moneyView } from "./fixtures/money-view.js";

const THEME: Theme = { preset: "night" };
const ROUTE: ComposeRoute = { runner: "funded", api: "anthropic-messages", modelId: SONNET, maxOutputTokens: 4096 };
const catalog = createBlockCatalog();
const RENAME = [{ op: "replace", path: "/root/children/0/props/label", value: "Spent this month" }];
const RELABEL = [{ op: "replace", path: "/root/children/0/props/label", value: "Spent so far" }];

const LOW = { scores: { hierarchy: 2, density: 3, alignment: 4, answers: 3 }, notes: ["Lead with the total", "Too many rows"] };
const HIGH = { scores: { hierarchy: 4, density: 4, alignment: 4, answers: 4 }, notes: [] };

function scorer(answers: unknown[], runners: ComposeRoute["runner"][] = ["kernel", "funded"]) {
  const calls: CriticRequest[] = [];
  const impl: CriticScorer & { calls: CriticRequest[] } = {
    runners, calls,
    score: vi.fn(async (input: CriticRequest) => {
      calls.push(input);
      const next = answers.length > 1 ? answers.shift() : answers[0];
      if (next instanceof Error) throw next;
      return next;
    }),
  };
  return impl;
}

function visionSnapshot(): AiProviderSnapshotV3 {
  const base = snapshot(["owner_key"]) as unknown as { models: Array<{ capabilities: string[] }> };
  base.models[0]!.capabilities = ["tools", "vision"];
  return base as unknown as AiProviderSnapshotV3;
}

const log = () => ({ warn: vi.fn() });

describe("static render", () => {
  it("draws the grid with its spans and theme tokens, escaping every owner string", () => {
    const view = moneyView();
    view.name = "<script>alert(1)</script>";
    view.root.children![0]!.props!.label = '"><img src=x onerror=alert(1)>';
    const { html } = renderViewHtml({ view, theme: THEME, catalog });
    expect(html).not.toMatch(/<script|<img/i);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("grid-column:span 6");
    expect(html).toContain("grid-column:span 12");
    expect(html).toMatch(/--bg:#[0-9a-f]{6}/i);
    expect(html).toContain("default-src 'none'");
  });

  it("draws bound values only from the data it is given, and placeholders without data", () => {
    const view = moneyView();
    const blank = renderViewHtml({ view, theme: THEME, catalog }).html;
    expect(blank).toContain('class="ph"');
    expect(blank).not.toContain("Coffee Club");

    const filled = renderViewHtml({
      view, theme: THEME, catalog,
      data: { spend: [{ date: "2026-12-01", merchant: "Coffee Club", amount: 4 }] },
    }).html;
    expect(filled).toContain("Coffee Club");
    expect(filled).toContain("<table>");
    // byCategory was not given: that block shows its empty state, never a guess.
    expect(filled.match(/class="e"/g)?.length).toBeGreaterThanOrEqual(1);
  });
});

describe("design critic", () => {
  it("passes a view only when the mean reaches the bar and no criterion is below the floor", () => {
    expect(meetsBar(HIGH)).toBe(true);
    expect(meetsBar(LOW)).toBe(false);
    expect(meetsBar({ scores: { hierarchy: 5, density: 5, alignment: 5, answers: 2 }, notes: [] })).toBe(false);
  });

  it("scores the rendered HTML without owner data, and a screenshot when a headless browser is wired", async () => {
    const model = scorer([LOW]);
    const critic = new DesignCritic({ catalog, scorer: model, log: log() });
    const verdict = await critic.review({ ownerId: OWNER, turnId: "turn_aaaaaaaa", route: ROUTE, view: moneyView(), theme: THEME, request: "Show my spending", signal: new AbortController().signal });
    expect(verdict).toEqual({ status: "below", score: LOW });
    expect(model.calls[0]).toMatchObject({ request: "Show my spending", image: null, claimKey: "compose-turn_aaaaaaaa" });
    expect(model.calls[0]!.html).toContain("Money");

    const capture = vi.fn(async () => new Uint8Array([137, 80, 78, 71]));
    const withShots = new DesignCritic({ catalog, scorer: scorer([HIGH]), screenshotter: { capture }, log: log() });
    const shot = await withShots.review({ ownerId: OWNER, turnId: "turn_aaaaaaaa", route: ROUTE, view: moneyView(), theme: THEME, request: "x", signal: new AbortController().signal });
    expect(shot.status).toBe("pass");
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("skips a review past its time limit, a second review for the same owner, and an unreadable score", async () => {
    let release!: () => void;
    const hung: CriticScorer = { runners: ["funded"], score: () => new Promise((resolve) => { release = () => resolve(HIGH); }) };
    const critic = new DesignCritic({ catalog, scorer: hung, log: log(), limits: { timeoutMs: 40 } });
    const input = { ownerId: OWNER, turnId: "turn_aaaaaaaa", route: ROUTE, view: moneyView(), theme: THEME, request: "x", signal: new AbortController().signal };
    const first = critic.review(input);
    expect(await critic.review(input)).toEqual({ status: "skipped", reason: "busy" });
    expect(await first).toEqual({ status: "skipped", reason: "timeout" });
    expect(critic.size).toBe(0);
    release();

    const garbled = new DesignCritic({ catalog, scorer: scorer([{ scores: { hierarchy: 9 } }]), log: log() });
    expect(await garbled.review(input)).toEqual({ status: "skipped", reason: "failed" });
    const many = new DesignCritic({ catalog, scorer: scorer([{ ...LOW, notes: Array.from({ length: 9 }, () => "x".repeat(900)) }]), log: log() });
    const bounded = await many.review(input);
    expect(bounded.status === "below" && bounded.score.notes.length === 5 && bounded.score.notes.every((note) => note.length <= 200)).toBe(true);
  });

  it("reviews only on a vision model whose runner the scorer can call", () => {
    const critic = new DesignCritic({ catalog, scorer: scorer([HIGH], ["funded"]), log: log() });
    const vision = visionSnapshot();
    expect(critic.routeFor(vision, ROUTE)).toEqual(ROUTE);
    expect(critic.routeFor(snapshot(["owner_key"]), ROUTE)).toBeNull();
    expect(critic.routeFor(vision, { ...ROUTE, runner: "kernel" })).toBeNull();
  });
});

describe("funded critic scorer", () => {
  it("sends one request on the turn's route with its claim key and parses the JSON answer", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      void init;
      return new Response(JSON.stringify({ content: [{ type: "text", text: `Here: ${JSON.stringify(LOW)}` }] }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const provider = { getCredential: vi.fn(async () => ({ token: "lease", relayBaseUrl: "https://relay.test/v1" })) };
    const model = createFundedCriticScorer({ provider: provider as never, fetchImpl: fetchImpl as unknown as typeof fetch });
    const request: CriticRequest = { route: ROUTE, request: "x", claimKey: "compose-turn_aaaaaaaa", html: "<main>Money</main>", image: { mediaType: "image/png", data: new Uint8Array([1, 2]) }, signal: new AbortController().signal };
    expect(await model.score(request)).toEqual(LOW);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://relay.test/v1/messages");
    expect(new Headers(init!.headers).get("x-matrix-funded-claim-key")).toBe("compose-turn_aaaaaaaa");
    expect(init!.redirect).toBe("error");
    expect(JSON.parse(String(init!.body)).messages[0].content[0]).toMatchObject({ type: "image", source: { media_type: "image/png" } });
    expect(await model.score({ ...request, route: { ...ROUTE, runner: "kernel" } })).toBeNull();
  });
});

describe("compose with the critic", () => {
  let harness: Harness;
  afterEach(async () => harness?.close());

  type Script = Parameters<Harness["setScript"]>[0];
  let committed: ReturnType<typeof vi.spyOn>;
  async function start(model: CriticScorer, script: (id: string) => Script) {
    harness = await createHarness({ snapshot: visionSnapshot(), critic: new DesignCritic({ catalog, scorer: model, log: log() }) });
    const { id } = await harness.createMoney();
    committed = vi.spyOn(harness.service, "committed");
    harness.setScript(script(id));
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Call it spent this month", model: "auto", context: { viewId: id } });
    return { id, turnId };
  }

  it("gives the kernel one revision pass below the bar, then sends one summary for the final revision", async () => {
    const model = scorer([LOW]);
    const answers: unknown[] = [];
    const { id, turnId } = await start(model, (id) => async (tools) => {
      await tools.views_patch!({ viewId: id, ops: RENAME, note: "Label" });
      answers.push((await tools.views_commit!({ viewId: id, summary: "Renamed" })).data);
      await tools.views_patch!({ viewId: id, ops: RELABEL, note: "Shorter" });
      answers.push((await tools.views_commit!({ viewId: id, summary: "Renamed and tightened" })).data);
    });
    await until(() => harness.compose.get(OWNER, turnId)?.status === "done");
    expect(answers[0]).toMatchObject({ ok: true, revision: 2, critique: { notes: LOW.notes } });
    expect(answers[1]).toEqual({ ok: true, revision: 3 });
    expect(model.score).toHaveBeenCalledTimes(1);
    const { view, revision } = await harness.repository.getView(OWNER, id);
    expect(revision).toBe(3);
    expect(view.root.children![0]!.props!.label).toBe("Spent so far");
    const done = harness.frames.filter((frame) => frame.type === "compose.done");
    expect(done).toEqual([expect.objectContaining({ revision: 3, summary: "Renamed and tightened" })]);
    // Subscribers hear of both revisions, the first only once the pass is over.
    expect(committed.mock.calls.map(([, change]) => (change as { revision: number }).revision)).toEqual([2, 3]);
  });

  it("keeps the first commit when the revision pass saves nothing, and ends at once at or above the bar", async () => {
    const { id, turnId } = await start(scorer([LOW]), (id) => async (tools) => {
      await tools.views_patch!({ viewId: id, ops: RENAME, note: "Label" });
      await tools.views_commit!({ viewId: id, summary: "Renamed" });
      return "Kept as is.";
    });
    await until(() => harness.compose.get(OWNER, turnId)?.status === "done");
    expect(harness.compose.get(OWNER, turnId)).toMatchObject({ revision: 2, summary: "Renamed" });
    expect((await harness.repository.getView(OWNER, id)).revision).toBe(2);
    await harness.close();

    const passing = scorer([HIGH]);
    let answer: unknown;
    const second = await start(passing, (id) => async (tools) => {
      await tools.views_patch!({ viewId: id, ops: RENAME, note: "Label" });
      answer = (await tools.views_commit!({ viewId: id, summary: "Renamed" })).data;
    });
    await until(() => harness.compose.get(OWNER, second.turnId)?.status === "done");
    expect(answer).toEqual({ ok: true, revision: 2 });
  });

  it("ends with the first commit when the owner stops the revision pass", async () => {
    const { id, turnId } = await start(scorer([LOW]), (id) => async (tools, input) => {
      await tools.views_patch!({ viewId: id, ops: RENAME, note: "Label" });
      await tools.views_commit!({ viewId: id, summary: "Renamed" });
      await tools.views_patch!({ viewId: id, ops: RELABEL, note: "Shorter" });
      await aborted(input.signal);
    });
    await until(() => harness.frames.filter((frame) => frame.type === "compose.op").length === 2);
    expect(harness.compose.stop(OWNER, turnId)).toBe(true);
    expect(harness.compose.get(OWNER, turnId)).toMatchObject({ status: "done", revision: 2, summary: "Renamed" });
    const { view, revision } = await harness.repository.getView(OWNER, id);
    expect([revision, view.root.children![0]!.props!.label]).toEqual([2, "Spent this month"]);
  });

  it("commits as composed when the review fails or the route has no vision model", async () => {
    const broken = scorer([new Error("model down")]);
    const { id, turnId } = await start(broken, (id) => async (tools) => {
      await tools.views_patch!({ viewId: id, ops: RENAME, note: "Label" });
      await tools.views_commit!({ viewId: id, summary: "Renamed" });
    });
    await until(() => harness.compose.get(OWNER, turnId)?.status === "done");
    expect(harness.compose.get(OWNER, turnId)).toMatchObject({ revision: 2 });
    await harness.close();

    const unused = scorer([LOW]);
    harness = await createHarness({ snapshot: snapshot(["owner_key"]), critic: new DesignCritic({ catalog, scorer: unused, log: log() }) });
    const money = await harness.createMoney();
    harness.setScript(async (tools) => {
      await tools.views_patch!({ viewId: money.id, ops: RENAME, note: "Label" });
      await tools.views_commit!({ viewId: money.id, summary: "Renamed" });
    });
    const plain = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Rename", model: "auto", context: { viewId: money.id } });
    await until(() => harness.compose.get(OWNER, plain.turnId)?.status === "done");
    expect(unused.score).not.toHaveBeenCalled();
  });
});
