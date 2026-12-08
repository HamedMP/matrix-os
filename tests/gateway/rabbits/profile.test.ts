import { sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import {
  HatchCommitResponseSchema, HatchDraftResponseSchema, MATRIX_RABBIT_ID, RABBIT_CHARACTER_BEGIN, RABBIT_CHARACTER_END,
  RABBIT_PAUSED_INDEFINITELY, RabbitConflictBodySchema, RabbitMemoryItemResponseSchema,
  RabbitMemoryListResponseSchema, RabbitProfileResponseSchema,
} from "../../../packages/contracts/src/rabbits/index.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const send = (h: Harness, method: string, path: string, body: unknown, init: { user?: string; scopes?: string } = {}) =>
  h.request(path, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" }, ...init });
const profileOf = async (h: Harness, id: string) => RabbitProfileResponseSchema.parse(await (await h.request(`/api/rabbits/${id}/profile`)).json()).profile;
/** The one generated character block in an agent's instructions; fails when there is none or more than one. */
function characterBlock(instructions: string): string {
  expect(instructions.split(RABBIT_CHARACTER_BEGIN)).toHaveLength(2);
  expect(instructions.split(RABBIT_CHARACTER_END)).toHaveLength(2);
  return instructions.slice(instructions.indexOf(RABBIT_CHARACTER_BEGIN), instructions.indexOf(RABBIT_CHARACTER_END) + RABBIT_CHARACTER_END.length);
}

async function withPixel() {
  harness = await createRabbitHarness();
  const pixel = await harness.createAgent(OWNER, "Pixel", 1);
  return { h: harness, id: pixel.id, profile: await profileOf(harness, pixel.id) };
}

describe("profile edits (FR-4)", () => {
  it("recompiles the instructions future runs use when the character changes", async () => {
    const { h, id, profile } = await withPixel();
    const response = await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, traitChips: ["Meticulous"], purpose: "Keep CI green" });
    expect(response.status).toBe(200);
    const agent = await h.agents.get({ type: "personal", ownerId: OWNER }, id);
    expect(agent?.instructions).toContain("Meticulous");
    expect(agent?.instructions).toContain("Keep CI green");
    // A look-only edit leaves the instructions alone.
    const before = agent?.instructions;
    const after = RabbitProfileResponseSchema.parse(await response.json()).profile;
    expect((await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: after.revision, look: { ...after.look, colour: "sky" } })).status).toBe(200);
    expect((await h.agents.get({ type: "personal", ownerId: OWNER }, id))?.instructions).toBe(before);
  });

  it("keeps the instructions the owner wrote when a backfilled rabbit's character is edited", async () => {
    harness = await createRabbitHarness();
    const h = harness;
    const own = "You review pull requests for the storefront.\n\n- Always run the tests first.\n- Reply in French.";
    const agent = await h.agents.create({ type: "personal", ownerId: OWNER }, {
      clientRequestId: "req_rabbit_own", name: "Reviewer", description: "", instructions: own, selection: { instanceId: "hermes_default", model: "openai:gpt-5.6-sol" },
    });
    const stored = async () => (await h.agents.get({ type: "personal", ownerId: OWNER }, agent.id))!.instructions;
    // The gallery read backfills the profile; the agent still holds only what the owner wrote.
    expect((await h.request("/api/rabbits")).status).toBe(200);
    const profile = await profileOf(h, agent.id);
    const first = await send(h, "PATCH", `/api/rabbits/${agent.id}`, { baseRevision: profile.revision, traitChips: ["Meticulous"], sliders: { ...profile.sliders, careful_bold: 10 } });
    expect(first.status).toBe(200);
    expect(await stored()).toBe(`${own}\n\n${characterBlock(await stored())}`);
    expect(characterBlock(await stored())).toContain("Meticulous");
    expect(characterBlock(await stored())).toContain("Very careful.");
    // A second edit replaces that block; it does not stack another one under it.
    const saved = RabbitProfileResponseSchema.parse(await first.json()).profile;
    expect((await send(h, "PATCH", `/api/rabbits/${agent.id}`, { baseRevision: saved.revision, traitChips: ["Bold"] })).status).toBe(200);
    expect(await stored()).toBe(`${own}\n\n${characterBlock(await stored())}`);
    expect(characterBlock(await stored())).toContain("Bold");
    expect(await stored()).not.toContain("Meticulous");
  });

  it("replaces a hatched rabbit's character block when its character is edited", async () => {
    harness = await createRabbitHarness();
    const h = harness;
    const draft = HatchDraftResponseSchema.parse(await (await send(h, "POST", "/api/rabbits/drafts", {
      clientRequestId: "req_draft_block", source: "blank", payload: { name: "Pixel", purpose: "Keep the landing page polished", traitChips: ["Tidy"] },
    })).json()).draft;
    const hatched = HatchCommitResponseSchema.parse(await (await send(h, "POST", `/api/rabbits/drafts/${draft.draftId}/hatch`, { baseRevision: draft.revision, clientRequestId: "req_hatch_block" })).json());
    const stored = async () => (await h.agents.get({ type: "personal", ownerId: OWNER }, hatched.rabbitId))!.instructions;
    expect(await stored()).toBe(characterBlock(await stored()));
    const profile = await profileOf(h, hatched.rabbitId);
    expect((await send(h, "PATCH", `/api/rabbits/${hatched.rabbitId}`, { baseRevision: profile.revision, purpose: "Keep CI green" })).status).toBe(200);
    expect(await stored()).toBe(characterBlock(await stored()));
    expect(await stored()).toContain('<owner-text kind="purpose">Keep CI green</owner-text>');
    expect(await stored()).not.toContain("Keep the landing page polished");
  });

  it("refuses a character edit that cannot fit beside the owner's instructions, and saves nothing", async () => {
    harness = await createRabbitHarness();
    const h = harness;
    const own = `Follow the house style guide. ${"Long owner rule. ".repeat(480)}`.slice(0, 7_900);
    const agent = await h.agents.create({ type: "personal", ownerId: OWNER }, {
      clientRequestId: "req_rabbit_long", name: "Reviewer", description: "", instructions: own, selection: { instanceId: "hermes_default", model: "openai:gpt-5.6-sol" },
    });
    const profile = await profileOf(h, agent.id);
    const refused = await send(h, "PATCH", `/api/rabbits/${agent.id}`, { baseRevision: profile.revision, traitChips: ["Meticulous"] });
    expect(refused.status).toBe(400);
    expect((await h.agents.get({ type: "personal", ownerId: OWNER }, agent.id))?.instructions).toBe(own);
    expect(await profileOf(h, agent.id)).toMatchObject({ revision: profile.revision, traitChips: [] });
    // An edit that leaves the instructions alone still saves.
    expect((await send(h, "PATCH", `/api/rabbits/${agent.id}`, { baseRevision: profile.revision, pronouns: "they/them" })).status).toBe(200);
  });

  it("lets a retire and an edit on the same revision race with exactly one winner", async () => {
    const { h, id, profile } = await withPixel();
    const [archive, edit] = await Promise.all([
      send(h, "POST", `/api/rabbits/${id}/archive`, { baseRevision: profile.revision }),
      send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, pronouns: "she/her" }),
    ]);
    expect([archive.status, edit.status].filter((status) => status === 200)).toHaveLength(1);
  });

  it("applies a revision-checked edit and bumps the revision", async () => {
    const { h, id, profile } = await withPixel();
    expect(profile).toMatchObject({ traitChips: [], sliders: { careful_bold: 50 }, pronouns: null, autonomy: "ask_risky" });
    const response = await send(h, "PATCH", `/api/rabbits/${id}`, {
      baseRevision: profile.revision, traitChips: ["Tidy", "Curious"], sliders: { ...profile.sliders, careful_bold: 20 }, pronouns: "they/them",
    });
    expect(response.status).toBe(200);
    const updated = RabbitProfileResponseSchema.parse(await response.json()).profile;
    expect(updated).toMatchObject({ revision: profile.revision + 1, traitChips: ["Tidy", "Curious"], pronouns: "they/them", sliders: { careful_bold: 20 } });
    expect(await profileOf(h, id)).toMatchObject({ traitChips: ["Tidy", "Curious"] });
  });

  it("lets exactly one of two edits at the same revision win; the loser gets the current profile", async () => {
    const { h, id, profile } = await withPixel();
    const [first, second] = await Promise.all([
      send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, career: "Frontend engineer" }),
      send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, career: "Designer" }),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = first.status === 409 ? first : second;
    const conflict = RabbitConflictBodySchema.parse(await loser.json());
    expect(conflict.current.revision).toBe(profile.revision + 1);
    expect(["Frontend engineer", "Designer"]).toContain(conflict.current.career);
  });

  it("rejects invalid edits without leaking validation details", async () => {
    const { h, id, profile } = await withPixel();
    for (const body of [
      { baseRevision: profile.revision },
      { baseRevision: profile.revision, traitChips: ["a", "b", "c", "d", "e", "f"] },
      { baseRevision: profile.revision, sliders: { ...profile.sliders, formal_casual: 101 } },
      { baseRevision: profile.revision, traitChips: ["Tidy", "tidy"] },
      { baseRevision: profile.revision, autonomy: "full" },
    ]) {
      const response = await send(h, "PATCH", `/api/rabbits/${id}`, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(Object.keys(await response.json() as object).sort()).toEqual(["code", "message"]);
    }
  });

  it("keeps The rabbit in Cream with the bow tie", async () => {
    harness = await createRabbitHarness();
    const theRabbit = await profileOf(harness, MATRIX_RABBIT_ID);
    const response = await send(harness, "PATCH", `/api/rabbits/${MATRIX_RABBIT_ID}`, {
      baseRevision: theRabbit.revision, look: { ...theRabbit.look, colour: "sky" },
    });
    expect(response.status).toBe(400);
    const ok = await send(harness, "PATCH", `/api/rabbits/${MATRIX_RABBIT_ID}`, { baseRevision: theRabbit.revision, traitChips: ["Warm"] });
    expect(ok.status).toBe(200);
  });

  it("is owner-scoped and needs rabbits.write for a token", async () => {
    const { h, id, profile } = await withPixel();
    expect((await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, career: "X" }, { user: OTHER })).status).toBe(404);
    expect((await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, career: "X" }, { scopes: "rabbits.read" })).status).toBe(403);
    expect((await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, career: "X" }, { scopes: "rabbits.write" })).status).toBe(200);
  });
});

describe("pause, resume and retire (FR-17, FR-35)", () => {
  it("pauses until a time, shows paused, and resumes", async () => {
    const { h, id, profile } = await withPixel();
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const paused = RabbitProfileResponseSchema.parse(await (await send(h, "POST", `/api/rabbits/${id}/pause`, { baseRevision: profile.revision, until })).json()).profile;
    expect(paused).toMatchObject({ status: { state: "paused", pausedUntil: until }, pausedUntil: until });
    const resumed = RabbitProfileResponseSchema.parse(await (await send(h, "POST", `/api/rabbits/${id}/resume`, { baseRevision: paused.revision })).json()).profile;
    expect(resumed.status.state).toBe("idle");
    const forever = RabbitProfileResponseSchema.parse(await (await send(h, "POST", `/api/rabbits/${id}/pause`, { baseRevision: resumed.revision })).json()).profile;
    expect(forever.pausedUntil).toBe(RABBIT_PAUSED_INDEFINITELY);
    expect((await send(h, "POST", `/api/rabbits/${id}/pause`, { baseRevision: forever.revision, until: "2020-01-01T00:00:00.000Z" })).status).toBe(400);
  });

  it("retires a rabbit (archiving its bot), undoes it, and never retires The rabbit", async () => {
    const { h, id, profile } = await withPixel();
    expect((await send(h, "POST", `/api/rabbits/${id}/archive`, { baseRevision: profile.revision + 5 })).status).toBe(409);
    expect((await send(h, "POST", `/api/rabbits/${id}/archive`, { baseRevision: profile.revision })).status).toBe(200);
    expect((await h.request(`/api/rabbits/${id}`)).status).toBe(404);
    expect((await h.agents.get({ type: "personal", ownerId: OWNER }, id))?.archived).toBe(true);
    const restored = await send(h, "POST", `/api/rabbits/${id}/unarchive`, {});
    expect(restored.status).toBe(200);
    expect(RabbitProfileResponseSchema.parse(await restored.json()).profile).toMatchObject({ rabbitId: id, handle: "pixel" });
    const theRabbit = await profileOf(h, MATRIX_RABBIT_ID);
    expect((await send(h, "POST", `/api/rabbits/${MATRIX_RABBIT_ID}/archive`, { baseRevision: theRabbit.revision })).status).toBe(403);
  });
});

describe("memories (FR-5)", () => {
  async function seedMemory(h: Harness, botId: string, itemId: string, content: string) {
    await sql`INSERT INTO bot_memory_items (item_id, owner_id, bot_id, kind, scope, content, source, confirmed, created_at, updated_at)
      VALUES (${itemId}, ${OWNER}, ${botId}, 'preference', 'bot', ${content}, ${JSON.stringify({ at: new Date().toISOString() })}::jsonb, false, now(), now())`.execute(h.db);
  }

  it("lists, pins first, edits with revision checks and never edits a forgotten item", async () => {
    const { h, id } = await withPixel();
    await seedMemory(h, id, "mem_aaaaaaaa01", "Prefers 2-column cards on mobile");
    await seedMemory(h, id, "mem_aaaaaaaa02", "Hero image under 200 KB");
    const list = RabbitMemoryListResponseSchema.parse(await (await h.request(`/api/rabbits/${id}/memory`)).json()).items;
    expect(list).toHaveLength(2);
    const second = list.find((item) => item.itemId === "mem_aaaaaaaa02")!;
    const pinned = RabbitMemoryItemResponseSchema.parse(await (await send(h, "POST", `/api/rabbits/${id}/memory/${second.itemId}/pin`, { baseRevision: second.revision })).json()).item;
    expect(pinned).toMatchObject({ pinned: true, revision: second.revision + 1, source: "other" });
    const after = RabbitMemoryListResponseSchema.parse(await (await h.request(`/api/rabbits/${id}/memory`)).json()).items;
    expect(after[0]!.itemId).toBe("mem_aaaaaaaa02");
    expect((await send(h, "POST", `/api/rabbits/${id}/memory/${second.itemId}/unpin`, { baseRevision: second.revision })).status).toBe(409);
    const edited = await send(h, "PATCH", `/api/rabbits/${id}/memory/${second.itemId}`, { baseRevision: pinned.revision, content: "Hero image under 150 KB" });
    expect(RabbitMemoryItemResponseSchema.parse(await edited.json()).item).toMatchObject({ content: "Hero image under 150 KB", confirmed: true });
    await sql`UPDATE bot_memory_items SET forgotten_at = now() WHERE item_id = 'mem_aaaaaaaa01'`.execute(h.db);
    expect((await send(h, "PATCH", `/api/rabbits/${id}/memory/mem_aaaaaaaa01`, { baseRevision: 1, content: "x" })).status).toBe(404);
    expect((await send(h, "PATCH", `/api/rabbits/${id}/memory/mem_aaaaaaaa02`, { baseRevision: 1, content: "x" }, { user: OTHER })).status).toBe(404);
  });
});

describe("handles and life events", () => {
  it("resolves @handle for the owner only, and a retired rabbit stops resolving", async () => {
    const { h, id, profile } = await withPixel();
    const resolved = await h.request(`/api/rabbits/resolve-handle?handle=%40Pixel`);
    expect(await resolved.json()).toEqual({ rabbitId: id, name: "Pixel", handle: "pixel" });
    expect((await h.request(`/api/rabbits/resolve-handle?handle=pixel`, { user: OTHER })).status).toBe(404);
    expect((await h.request(`/api/rabbits/resolve-handle?handle=../etc`)).status).toBe(400);
    await send(h, "POST", `/api/rabbits/${id}/archive`, { baseRevision: profile.revision });
    expect((await h.request(`/api/rabbits/resolve-handle?handle=pixel`)).status).toBe(404);
  });

  it("derives Hatched for a new rabbit", async () => {
    const { h, id } = await withPixel();
    const body = await (await h.request(`/api/rabbits/${id}/life-events`)).json() as { events: Array<{ kind: string }> };
    expect(body.events.map((event) => event.kind)).toEqual(["hatched"]);
  });
});

describe("autonomy (FR-16, human-only)", () => {
  it("lets the owner's session set the level and overrides, and refuses every token", async () => {
    const { h, id, profile } = await withPixel();
    const body = { baseRevision: profile.revision, autonomy: "act_report", overrides: { merge_pr: { rule: "ask" } } };
    for (const scopes of ["rabbits.admin", "rabbits.write,rabbits.admin", ""]) {
      const refused = await send(h, "POST", `/api/rabbits/${id}/autonomy`, body, { scopes });
      expect(refused.status, scopes).toBe(403);
    }
    // A configured-owner or dev identity has no scopes but is not an owner session either.
    for (const source of ["configured-container", "dev-default"]) {
      const refused = await h.request(`/api/rabbits/${id}/autonomy`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-test-source": source } });
      expect(refused.status, source).toBe(403);
    }
    expect((await profileOf(h, id)).autonomy).toBe("ask_risky");
    const ok = await send(h, "POST", `/api/rabbits/${id}/autonomy`, body);
    expect(RabbitProfileResponseSchema.parse(await ok.json()).profile).toMatchObject({ autonomy: "act_report", actionOverrides: { merge_pr: { rule: "ask" } } });
    expect((await send(h, "POST", `/api/rabbits/${id}/autonomy`, { ...body, overrides: { nuke: { rule: "allow" } } })).status).toBe(400);
    expect((await send(h, "POST", `/api/rabbits/${id}/autonomy`, body)).status).toBe(409);
  });
});

describe("action policy at the effect boundary (FR-16)", () => {
  it("asks before a merge at act_report with merge: ask, and falls back to ask_all for an unknown rabbit", async () => {
    const { createRabbitActionPolicy } = await import("../../../packages/gateway/src/rabbits/action-policy.js");
    const { h, id, profile } = await withPixel();
    const policy = createRabbitActionPolicy(h.db as never);
    expect(await policy.check({ ownerId: OWNER, botId: id, action: "merge_pr" })).toBe("ask");
    await send(h, "POST", `/api/rabbits/${id}/autonomy`, { baseRevision: profile.revision, autonomy: "act_report" });
    expect(await policy.check({ ownerId: OWNER, botId: id, action: "merge_pr" })).toBe("allow");
    const current = await profileOf(h, id);
    await send(h, "POST", `/api/rabbits/${id}/autonomy`, { baseRevision: current.revision, autonomy: "act_report", overrides: { merge_pr: { rule: "ask" } } });
    expect(await policy.check({ ownerId: OWNER, botId: id, action: "merge_pr" })).toBe("ask");
    expect(await policy.check({ ownerId: OTHER, botId: id, action: "push_code" })).toBe("ask");
    const denying = createRabbitActionPolicy(h.db as never, { orgDenies: async () => ["merge_pr"] });
    expect(await denying.check({ ownerId: OWNER, botId: id, action: "merge_pr" })).toBe("deny");
  });
});
