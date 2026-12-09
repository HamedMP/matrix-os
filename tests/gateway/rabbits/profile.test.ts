import { sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HatchCommitResponseSchema, HatchDraftResponseSchema, MATRIX_RABBIT_ID, RABBIT_CHARACTER_BEGIN, RABBIT_CHARACTER_END,
  RABBIT_PAUSED_INDEFINITELY, RabbitConflictBodySchema, RabbitMemoryItemResponseSchema,
  RabbitMemoryListResponseSchema, RabbitProfileResponseSchema, rabbitCharacterBlocks,
} from "../../../packages/contracts/src/rabbits/index.js";
import { lockChatAgentOwner } from "../../../packages/gateway/src/chat/agent-owner-lock.js";
import { RabbitProfileRepository } from "../../../packages/gateway/src/rabbits/profile-repository.js";
import { createRabbitInstructionAdmission, RabbitProfileService } from "../../../packages/gateway/src/rabbits/profile-service.js";
import { RabbitRepository } from "../../../packages/gateway/src/rabbits/repository.js";
import { RabbitService } from "../../../packages/gateway/src/rabbits/service.js";
import { startRabbits } from "../../../packages/gateway/src/startup/rabbits.js";
import { createBotStateDatabase } from "../bots/bot-state-support.js";
import { createRabbitHarness, FLAGS_ON, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { vi.restoreAllMocks(); await harness?.close(); harness = undefined; });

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

  it("keeps a paired marker block the owner wrote, verbatim, and only ever replaces the block the system wrote", async () => {
    harness = await createRabbitHarness();
    const h = harness;
    const owner = { type: "personal" as const, ownerId: OWNER };
    // The owner's own prompt holds a complete, paired block: an example they pasted.
    const example = `${RABBIT_CHARACTER_BEGIN}\nYou are Example, a Matrix rabbit (Assistant).\nThe owner pasted this to show the format. Never delete it.\n${RABBIT_CHARACTER_END}`;
    const own = `You review pull requests for the storefront.\n\nA character block looks like this:\n${example}\n\nAlways reply in French.`;
    const agent = await h.agents.create(owner, {
      clientRequestId: "req_rabbit_pair", name: "Reviewer", description: "", instructions: own, selection: { instanceId: "hermes_default", model: "openai:gpt-5.6-sol" },
    });
    const stored = async () => (await h.agents.get(owner, agent.id))!.instructions;
    const edit = async (traitChips: string[]) => {
      const response = await send(h, "PATCH", `/api/rabbits/${agent.id}`, { baseRevision: (await profileOf(h, agent.id)).revision, traitChips });
      expect(response.status).toBe(200);
    };
    await edit(["Meticulous"]);
    // The owner's text is untouched, example included; the character is added after it.
    expect((await stored()).startsWith(`${own}\n\n${RABBIT_CHARACTER_BEGIN}\n`)).toBe(true);
    expect(rabbitCharacterBlocks(await stored())).toHaveLength(2);
    expect(rabbitCharacterBlocks(await stored())[1]).toContain("Meticulous");
    // Repeated edits keep exactly one system block, and still never touch the owner's.
    for (const chip of ["Bold", "Curious"]) {
      await edit([chip]);
      const blocks = rabbitCharacterBlocks(await stored());
      expect(blocks).toHaveLength(2);
      expect(blocks[0]).toBe(example);
      expect(blocks[1]).toContain(chip);
      expect(await stored()).toBe(`${own}\n\n${blocks[1]}`);
      expect(await stored()).not.toContain("Meticulous");
    }
    // The owner then writes another paired block after the system's: the next edit replaces the system block in place.
    const current = (await h.agents.get(owner, agent.id))!;
    const tail = `${RABBIT_CHARACTER_BEGIN}\nA second block the owner wrote, below the character.\n${RABBIT_CHARACTER_END}`;
    await h.agents.update(owner, agent.id, { baseRevision: current.revision, instructions: `${current.instructions}\n\n${tail}` });
    await edit(["Calm"]);
    const blocks = rabbitCharacterBlocks(await stored());
    expect(blocks).toEqual([example, blocks[1], tail]);
    expect(blocks[1]).toContain("Calm");
    expect(await stored()).toBe(`${own}\n\n${blocks[1]}\n\n${tail}`);
  });

  it("replaces a hatched rabbit's block on its first edit even after the rabbit was renamed", async () => {
    harness = await createRabbitHarness();
    const h = harness;
    const owner = { type: "personal" as const, ownerId: OWNER };
    const draft = HatchDraftResponseSchema.parse(await (await send(h, "POST", "/api/rabbits/drafts", {
      clientRequestId: "req_draft_rename", source: "blank", payload: { name: "Pixel", purpose: "Keep the landing page polished", traitChips: ["Tidy"] },
    })).json()).draft;
    const hatched = HatchCommitResponseSchema.parse(await (await send(h, "POST", `/api/rabbits/drafts/${draft.draftId}/hatch`, { baseRevision: draft.revision, clientRequestId: "req_hatch_rename" })).json());
    const agent = (await h.agents.get(owner, hatched.rabbitId))!;
    await h.agents.update(owner, hatched.rabbitId, { baseRevision: agent.revision, name: "Sprite", instructions: `${agent.instructions}\n\nSign off as Sprite.` });
    const profile = await profileOf(h, hatched.rabbitId);
    expect((await send(h, "PATCH", `/api/rabbits/${hatched.rabbitId}`, { baseRevision: profile.revision, purpose: "Keep CI green" })).status).toBe(200);
    const stored = (await h.agents.get(owner, hatched.rabbitId))!.instructions;
    expect(stored).toBe(`${characterBlock(stored)}\n\nSign off as Sprite.`);
    expect(stored).toContain("You are Sprite, a Matrix rabbit");
    expect(stored).not.toContain("Keep the landing page polished");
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
    // Its personality is built in (Codex P1): character edits are refused, pronouns still save.
    expect((await send(harness, "PATCH", `/api/rabbits/${MATRIX_RABBIT_ID}`, { baseRevision: theRabbit.revision, traitChips: ["Warm"] })).status).toBe(403);
    const ok = await send(harness, "PATCH", `/api/rabbits/${MATRIX_RABBIT_ID}`, { baseRevision: theRabbit.revision, pronouns: "they/them" });
    expect(ok.status).toBe(200);
  });

  it("is owner-scoped and needs rabbits.write for a token", async () => {
    const { h, id, profile } = await withPixel();
    expect((await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, career: "X" }, { user: OTHER })).status).toBe(404);
    expect((await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, career: "X" }, { scopes: "rabbits.read" })).status).toBe(403);
    expect((await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, career: "X" }, { scopes: "rabbits.write" })).status).toBe(200);
  });
});

describe("instructions sync is recorded and retried", () => {
  const owner = { type: "personal" as const, ownerId: OWNER };
  const pendingRevision = async (h: Harness, id: string) => {
    const row = (await sql<{ pending: string | number | null }>`
      SELECT instructions_pending_revision AS pending FROM rabbit_profiles WHERE owner_id = ${OWNER} AND rabbit_id = ${id}`.execute(h.db)).rows[0]!;
    return row.pending === null ? null : Number(row.pending);
  };
  const savedChips = async (h: Harness, id: string) => (await sql<{ trait_chips: string[] }>`
    SELECT trait_chips FROM rabbit_profiles WHERE owner_id = ${OWNER} AND rabbit_id = ${id}`.execute(h.db)).rows[0]!.trait_chips;
  const instructions = async (h: Harness, id: string) => (await h.agents.get(owner, id))!.instructions;
  /** A character edit whose agent write fails: the profile is saved, the instructions are not. */
  async function failedEdit(pixel: ReturnType<typeof withPixel> = withPixel()) {
    const { h, id, profile } = await pixel;
    const before = await instructions(h, id);
    const update = vi.spyOn(h.agents, "update").mockRejectedValue(new Error("disk full"));
    const response = await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, traitChips: ["Meticulous"] });
    expect(response.status).toBe(503);
    expect(Object.keys(await response.json() as object).sort()).toEqual(["code", "message"]);
    update.mockRestore();
    expect(await savedChips(h, id)).toEqual(["Meticulous"]);
    expect(await instructions(h, id)).toBe(before);
    // The pending mark was saved with the profile, so the gap is known after any crash or failure.
    expect(await pendingRevision(h, id)).toBe(profile.revision + 1);
    return { h, id, before };
  }

  it("marks nothing pending once the agent has the character, and never for an edit that leaves it alone", async () => {
    const { h, id, profile } = await withPixel();
    expect(await pendingRevision(h, id)).toBeNull();
    const look = await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, look: { ...profile.look, colour: "sky" } });
    expect(look.status).toBe(200);
    expect(await pendingRevision(h, id)).toBeNull();
    expect((await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision + 1, traitChips: ["Tidy"] })).status).toBe(200);
    expect(await pendingRevision(h, id)).toBeNull();
    expect(await instructions(h, id)).toContain("Tidy");
  });

  it("keeps the sync pending when the agent write fails, and the next reconcile finishes it", async () => {
    const { h, id, before } = await failedEdit();
    await h.rabbits.service.reconcile(OWNER, true);
    await vi.waitFor(async () => expect(await pendingRevision(h, id)).toBeNull(), { timeout: 10_000 });
    expect(await instructions(h, id)).toBe(`${before}\n\n${characterBlock(await instructions(h, id))}`);
    expect(await instructions(h, id)).toContain("Meticulous");
    // The retried write is the block later edits replace: still one block.
    const profile = await profileOf(h, id);
    expect((await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, traitChips: ["Bold"] })).status).toBe(200);
    expect(characterBlock(await instructions(h, id))).toContain("Bold");
    expect(await instructions(h, id)).not.toContain("Meticulous");
  });

  it("finishes a pending sync when the gateway starts again", async () => {
    const { h, id } = await failedEdit();
    const restarted = await startRabbits({ ownerDb: h.db as never, agents: h.agents, env: FLAGS_ON, getPrincipal: () => { throw new Error("no requests in this test"); } });
    try {
      await vi.waitFor(async () => expect(await pendingRevision(h, id)).toBeNull(), { timeout: 10_000 });
      expect(characterBlock(await instructions(h, id))).toContain("Meticulous");
    } finally {
      await restarted.close();
    }
  });

  it("leaves a failing retry pending without failing the read that started it", async () => {
    const { h, id, before } = await failedEdit();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const update = vi.spyOn(h.agents, "update").mockRejectedValue(new Error("disk full"));
    await h.rabbits.service.reconcile(OWNER, true);
    expect((await h.request("/api/rabbits")).status).toBe(200);
    await vi.waitFor(() => expect(warn.mock.calls.some((call) => String(call[0]).includes("instructions sync failed"))).toBe(true), { timeout: 10_000 });
    expect(update).toHaveBeenCalled();
    expect(await pendingRevision(h, id)).toBe((await profileOf(h, id)).revision);
    expect(await instructions(h, id)).toBe(before);
  });

  it("settles a sync whose agent write landed before a crash without writing the agent again", async () => {
    const { h, id, profile } = await withPixel();
    expect((await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, traitChips: ["Tidy"] })).status).toBe(200);
    const written = (await h.agents.get(owner, id))!;
    // The crash: the agent has the block, the row still says pending.
    await sql`UPDATE rabbit_profiles SET instructions_pending_revision = revision WHERE owner_id = ${OWNER} AND rabbit_id = ${id}`.execute(h.db);
    await h.rabbits.service.reconcile(OWNER, true);
    await vi.waitFor(async () => expect(await pendingRevision(h, id)).toBeNull(), { timeout: 10_000 });
    expect(await h.agents.get(owner, id)).toEqual(written);
  });

  it("pauses after a retry pass fails again instead of retrying on every read, then finishes once the pause is over", async () => {
    const { h, id, before } = await failedEdit();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let clock = Date.now();
    let failing = true;
    let writes = 0;
    const db = h.db as never;
    // Its own services, with a clock and an agent write the test controls; nothing else retries behind its back.
    const profiles = new RabbitProfileService({
      rabbits: new RabbitService({
        repository: new RabbitRepository(db), agents: h.agents, computerLabel: "Matrix computer",
        lockOwner: (trx, ownerId) => lockChatAgentOwner(trx as never, { type: "personal", ownerId }),
      }),
      repository: new RabbitProfileRepository(db),
      lockOwner: (trx, ownerId) => lockChatAgentOwner(trx as never, { type: "personal", ownerId }),
      now: () => new Date(clock),
      agents: {
        get: (o, agentId) => h.agents.get(o, agentId),
        listArchived: (o) => h.agents.list(o, true),
        setArchived: async () => undefined,
        setInstructions: async (o, agentId, baseRevision, text) => {
          writes += 1;
          if (failing) throw new Error("disk full");
          await h.agents.update(o, agentId, { baseRevision, instructions: text });
        },
      },
    });
    await profiles.retryPendingInstructions(OWNER);
    expect(writes).toBe(3);
    expect(await pendingRevision(h, id)).not.toBeNull();
    // The disk is fine again, but a read inside the pause starts no new pass.
    failing = false;
    await profiles.retryPendingInstructions(OWNER);
    expect(writes).toBe(3);
    expect(await instructions(h, id)).toBe(before);
    clock += 60_000;
    await profiles.retryPendingInstructions(OWNER);
    expect(writes).toBe(4);
    expect(await pendingRevision(h, id)).toBeNull();
    expect(characterBlock(await instructions(h, id))).toContain("Meticulous");
    await profiles.close();
  });

  it("keeps the record of system-written blocks bounded without ever dropping the block being replaced or written", async () => {
    const { h, id } = await withPixel();
    const repository = new RabbitProfileRepository(h.db as never);
    const recorded = async () => (await repository.instructionSync(OWNER, id))!.blockHashes;
    expect(await recorded()).toBeNull();
    // Ten failed attempts, each with a different block, after the one the agent really holds.
    await repository.recordBlockHashes(OWNER, id, ["in_agent"]);
    for (let attempt = 0; attempt < 10; attempt += 1) await repository.recordBlockHashes(OWNER, id, ["in_agent", `attempt_${attempt}`]);
    expect(await recorded()).toEqual(["attempt_3", "attempt_4", "attempt_5", "attempt_6", "attempt_7", "attempt_8", "in_agent", "attempt_9"]);
    // Recording the same block again adds nothing, and settling forgets only the replaced block.
    await repository.recordBlockHashes(OWNER, id, ["attempt_9"]);
    expect(await recorded()).toHaveLength(8);
    expect(await repository.settleInstructions(OWNER, id, { replaced: "in_agent", revision: 1 })).toBe(false);
    expect(await recorded()).toEqual(["attempt_3", "attempt_4", "attempt_5", "attempt_6", "attempt_7", "attempt_8", "attempt_9"]);
  });

  it("keeps a newer character edit pending when an older revision settles", async () => {
    const { h, id, profile } = await withPixel();
    const repository = new RabbitProfileRepository(h.db as never);
    expect((await repository.patch(OWNER, id, profile.revision, { traitChips: ["Tidy"] }, new Date().toISOString(), { blockHashes: [] })).kind).toBe("ok");
    expect(await repository.instructionSync(OWNER, id)).toEqual({ blockHashes: [], pendingRevision: profile.revision + 1, hatched: false });
    // A sync that compiled the revision before the edit does not clear the edit's mark; the edit's own revision does.
    expect(await repository.settleInstructions(OWNER, id, { replaced: null, revision: profile.revision })).toBe(true);
    expect(await pendingRevision(h, id)).toBe(profile.revision + 1);
    expect(await repository.pendingInstructionSyncs(OWNER, 20)).toEqual([{ ownerId: OWNER, rabbitId: id }]);
    expect(await repository.pendingInstructionSyncs(OTHER, 20)).toEqual([]);
    expect(await repository.settleInstructions(OWNER, id, { replaced: null, revision: profile.revision + 1 })).toBe(false);
    expect(await repository.pendingInstructionSyncs(null, 20)).toEqual([]);
  });

  it("writes the newest character when edits were saved while the agent write was failing", async () => {
    const { h, id } = await failedEdit();
    const update = vi.spyOn(h.agents, "update").mockRejectedValue(new Error("disk full"));
    const profile = await profileOf(h, id);
    expect((await send(h, "PATCH", `/api/rabbits/${id}`, { baseRevision: profile.revision, traitChips: ["Bold"] })).status).toBe(503);
    update.mockRestore();
    await h.rabbits.service.reconcile(OWNER, true);
    await vi.waitFor(async () => expect(await pendingRevision(h, id)).toBeNull(), { timeout: 10_000 });
    expect(characterBlock(await instructions(h, id))).toContain("Bold");
    expect(await instructions(h, id)).not.toContain("Meticulous");
  });

  describe("at run admission", () => {
    /** The check bot services build at registration, before the rabbits module exists. */
    const admissionOf = (h: Harness, options: { rabbitsOn?: boolean; timeoutMs?: number } = {}) => createRabbitInstructionAdmission({
      enabled: async () => options.rabbitsOn ?? true, repository: new RabbitProfileRepository(h.db as never),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });
    /**
     * A rabbits module connected to that check the way the gateway connects it. Started before the edit fails, so its
     * startup retry finds nothing pending and only the admission can settle the sync.
     */
    async function connected() {
      const pixel = await withPixel();
      const admission = admissionOf(pixel.h);
      const module = await startRabbits({ ownerDb: pixel.h.db as never, agents: pixel.h.agents, env: FLAGS_ON, bots: { rabbitInstructions: admission },
        getPrincipal: () => { throw new Error("no requests in this test"); } });
      return { pixel, admission, module };
    }

    it("finishes a pending sync before the run reads the instructions", async () => {
      const { pixel, admission, module } = await connected();
      try {
        const { h, id } = await failedEdit(Promise.resolve(pixel));
        await admission.beforeRun({ ownerId: OWNER, botId: id });
        // Read at once, with no waiting: the agent the run loads next already holds the saved character.
        expect(characterBlock(await instructions(h, id))).toContain("Meticulous");
        expect(await pendingRevision(h, id)).toBeNull();
      } finally {
        await module.close();
      }
    });

    it("refuses the run when the sync cannot finish, leaving it pending", async () => {
      const { pixel, admission, module } = await connected();
      try {
        const { h, id, before } = await failedEdit(Promise.resolve(pixel));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        vi.spyOn(h.agents, "update").mockRejectedValue(new Error("disk full"));
        await expect(admission.beforeRun({ ownerId: OWNER, botId: id })).rejects.toMatchObject({ code: "unavailable" });
        expect(await instructions(h, id)).toBe(before);
        expect(await pendingRevision(h, id)).not.toBeNull();
      } finally {
        await module.close();
      }
    });

    it("refuses the run while a sync is pending and no rabbits module can finish it, before it starts and after it closes", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { pixel, admission, module } = await connected();
      const { h, id, before } = await failedEdit(Promise.resolve(pixel));
      await expect(admissionOf(h).beforeRun({ ownerId: OWNER, botId: id })).rejects.toMatchObject({ code: "unavailable" });
      await module.close();
      await expect(admission.beforeRun({ ownerId: OWNER, botId: id })).rejects.toMatchObject({ code: "unavailable" });
      expect(await instructions(h, id)).toBe(before);
    });

    it("stops waiting for a sync that does not finish in time", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { h, id } = await failedEdit();
      const admission = admissionOf(h, { timeoutMs: 20 });
      admission.connect(() => new Promise<void>(() => undefined));
      await expect(admission.beforeRun({ ownerId: OWNER, botId: id })).rejects.toMatchObject({ code: "unavailable" });
    });

    it("lets the run start, with nothing to settle, when no sync is pending", async () => {
      const { h, id } = await withPixel();
      const settle = vi.fn(async () => undefined);
      const admission = admissionOf(h);
      admission.connect(settle);
      await admission.beforeRun({ ownerId: OWNER, botId: id });
      // A bot with no rabbit profile row.
      await admission.beforeRun({ ownerId: OTHER, botId: "bot_0123456789abcdef" });
      expect(settle).not.toHaveBeenCalled();
    });

    it("checks nothing while rabbits are off, and nothing on an owner database where rabbits never migrated", async () => {
      const { h, id } = await failedEdit();
      const settle = vi.fn(async () => undefined);
      const off = admissionOf(h, { rabbitsOn: false });
      off.connect(settle);
      await off.beforeRun({ ownerId: OWNER, botId: id });
      expect(await pendingRevision(h, id)).not.toBeNull();

      const plain = await createBotStateDatabase();
      try {
        const admission = createRabbitInstructionAdmission({ enabled: async () => true, repository: new RabbitProfileRepository(plain.db as never) });
        admission.connect(settle);
        await admission.beforeRun({ ownerId: OWNER, botId: id });
      } finally {
        await plain.destroy();
      }
      expect(settle).not.toHaveBeenCalled();
    });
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
