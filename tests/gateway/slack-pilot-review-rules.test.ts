import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import type { SlackThreadContextEnrollmentResponse, SlackThreadContextEnvelope } from "@matrix-os/contracts/slack-bridge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OwnerBotDatabase } from "../../packages/gateway/src/bots/database.js";
import { createBotResourceGrantsRepository } from "../../packages/gateway/src/bots/repositories/resource-grants.js";
import { ChatAgentStore } from "../../packages/gateway/src/chat/agent-store.js";
import type { ChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { bootstrapChatSharing } from "../../packages/gateway/src/chat/sharing.js";
import { createSlackPilotReviewRules, pilotReviewPublicationCurrent } from "../../packages/gateway/src/slack/pilot-review-rules.js";
import { BOT, NOW, OTHER_OWNER, OWNER, at, createBotStateDatabase, createRealBotStateDatabase, insertChat } from "./bots/bot-state-support.js";

const PILOT_BOT = "bot_0123456789abcdee";
const OTHER_BOT = "bot_0123456789abcded";
const ORIGINAL_CHAT = "chat_original_summary";
const REVIEW_CHAT = "chat_review_exact";
const OTHER_CHAT = "chat_review_other";
const RUNTIME = "dev_review_runtime";
const REPO = { repositoryId: "328", fullName: "test/sample" };
const GRANT = "rgr_" + "a".repeat(32);
const ENROLLMENT: SlackThreadContextEnrollmentResponse = {
  available: true, scope: "channel", appId: "A123", teamId: "T456", channelId: "C789", channel: { id: "C789", name: "tech" },
  access: { ownerId: OWNER, runtimeId: RUNTIME, botId: PILOT_BOT, chatId: ORIGINAL_CHAT, grantId: "a".repeat(64) },
};
const eventText = "Could someone review https://github.com/test/sample/pull/3?";
const EVENT: SlackThreadContextEnvelope = {
  ...ENROLLMENT.access, event: { appId: "A123", teamId: "T456", channelId: "C789", eventId: "Ev9", ts: String(Date.parse(at(1000)) / 1000) + ".000001",
    threadTs: String(Date.parse(at(1000)) / 1000) + ".000001", userId: "U321", text: eventText },
  source: { version: 1, proof: "2".repeat(64), ownerMention: false, textDigest: createHash("sha256").update(eventText).digest("hex") },
};
const enabled = { ownerId: OWNER, agentId: BOT, enabled: true, baseRevision: 0 };
let db: Kysely<OwnerBotDatabase>;
let destroy: () => Promise<void>;
let closeAgents: () => Promise<void>;
let home: string;
let discoverEnrollment: ReturnType<typeof vi.fn<(signal: AbortSignal) => Promise<SlackThreadContextEnrollmentResponse>>>;
let isActiveManagedAgent: ReturnType<typeof vi.fn<(ownerId: string, agentId: string) => Promise<boolean>>>;

async function addRepo(botId: string, chatId: string, id: string) {
  await createBotResourceGrantsRepository(db, { ownerId: OWNER, agentId: botId, chatId, bindingCreatedAt: NOW }).save({
    id, candidateId: "source_" + "b".repeat(48), now: NOW,
    candidate: { label: "test/sample", connectionId: "github-developer:123", scope: { kind: "github_repository", ...REPO } },
  });
}

function createRules() {
  return createSlackPilotReviewRules({ db, ownerId: OWNER, runtimeId: RUNTIME, repository: REPO,
    discoverEnrollment, isActiveManagedAgent, now: () => new Date(NOW) });
}

beforeEach(async () => {
  ({ db, destroy } = await (process.env.MATRIX_TEST_POSTGRES_URL ? createRealBotStateDatabase() : createBotStateDatabase()));
  const chatDb = db as unknown as Kysely<ChatDatabase>;
  home = await mkdtemp(join(tmpdir(), "matrix-pilot-review-test-"));
  const agents = new ChatAgentStore({ homePath: home, db: chatDb });
  await agents.bootstrap();
  closeAgents = () => agents.close();
  await bootstrapChatSharing(chatDb);
  for (const [botId, chatId] of [[BOT, REVIEW_CHAT], [OTHER_BOT, OTHER_CHAT], [PILOT_BOT, ORIGINAL_CHAT]] as const) {
    await insertChat(db, chatId);
    await db.insertInto("bot_chat_bindings").values({ owner_id: OWNER, bot_id: botId, chat_id: chatId, kind: "direct",
      created_at: NOW, removed_at: null }).execute();
  }
  await addRepo(BOT, REVIEW_CHAT, GRANT);
  discoverEnrollment = vi.fn(async () => ENROLLMENT);
  isActiveManagedAgent = vi.fn(async (owner, agent) => owner === OWNER && [BOT, OTHER_BOT].includes(agent));
});

afterEach(async () => {
  await closeAgents();
  await rm(home, { recursive: true, force: true });
  await destroy();
});

it("returns an inert candidate until the owner confirms and preserves the exact saved route across restart", async () => {
  const service = await createRules();
  await expect(service.read(OTHER_OWNER, BOT)).rejects.toMatchObject({ code: "denied" });
  expect(discoverEnrollment).not.toHaveBeenCalled();
  const view = await service.read(OWNER, BOT);
  expect(view).toEqual({ eligible: true, authority: expect.stringMatching(/^[a-f0-9]{64}$/) });
  await expect(db.transaction().execute(tx => service.resolve(EVENT, tx))).resolves.toBeNull();

  const command = { ...enabled, expectedAuthority: view.authority };
  const saved = await service.set(command);
  expect(saved).toMatchObject({ ownerId: OWNER, chatId: REVIEW_CHAT, agentId: BOT, pilotGrantId: ENROLLMENT.access.grantId,
    pilotBotId: PILOT_BOT, pilotChatId: ORIGINAL_CHAT, revision: 1, enabled: true, enabledAfter: NOW,
    github: { ...REPO, grantId: GRANT, revision: 1, connectionId: "github-developer:123" } });
  expect(saved.routeId).toMatch(/^rgr_7ec000000000[a-f0-9]{20}$/);
  await expect(service.set(command)).resolves.toEqual(saved);
  const reopened = await createRules();
  await expect(reopened.read(OWNER, BOT)).resolves.toMatchObject({ rule: saved, eligible: true });
  await expect(db.transaction().execute(tx => reopened.resolve(EVENT, tx))).resolves.toEqual(saved);
  await expect(db.transaction().execute(tx => reopened.resolve({ ...EVENT, grantId: "c".repeat(64) }, tx))).resolves.toBeNull();
  await expect(db.transaction().execute(tx => reopened.resolve({ ...EVENT, event: { ...EVENT.event, text: "Edited" } }, tx))).resolves.toBeNull();
  await expect(db.transaction().execute(tx => reopened.resolve({ ...EVENT, event: { ...EVENT.event, ts: String(Date.parse(at(-1)) / 1000) } }, tx))).resolves.toBeNull();
  expect(await db.selectFrom("bot_resource_grants").selectAll().execute()).toHaveLength(1);
});

it("rejects stale owner confirmation if enrollment or repository authority changed", async () => {
  const service = await createRules();
  const first = await service.read(OWNER, BOT);
  discoverEnrollment.mockResolvedValueOnce({ ...ENROLLMENT, access: { ...ENROLLMENT.access, grantId: "c".repeat(64) } });
  await expect(service.set({ ...enabled, expectedAuthority: first.authority })).rejects.toMatchObject({ code: "conflict" });
  await db.updateTable("bot_resource_grants").set({ revision: 2 }).where("grant_id", "=", GRANT).execute();
  await expect(service.set({ ...enabled, expectedAuthority: first.authority })).rejects.toMatchObject({ code: "conflict" });
  await expect(db.transaction().execute(tx => service.resolve(EVENT, tx))).resolves.toBeNull();
});

it("allows one reviewer and fences publication after pause, rewind or repository revocation", async () => {
  await addRepo(OTHER_BOT, OTHER_CHAT, "rgr_" + "d".repeat(32));
  const service = await createRules();
  const [first, second] = await Promise.all([service.read(OWNER, BOT), service.read(OWNER, OTHER_BOT)]);
  const replies = await Promise.allSettled([
    service.set({ ...enabled, expectedAuthority: first.authority }),
    service.set({ ...enabled, agentId: OTHER_BOT, expectedAuthority: second.authority }),
  ]);
  expect(replies.map(reply => reply.status).sort()).toEqual(["fulfilled", "rejected"]);
  const result = replies.find(reply => reply.status === "fulfilled")!.value;
  expect(await service.current(result)).toBe(true);
  expect(await db.transaction().execute(tx => pilotReviewPublicationCurrent(tx, result))).toBe(true);
  const paused = await service.set({ ownerId: OWNER, agentId: result.agentId, enabled: false, baseRevision: result.revision });
  expect(paused).toMatchObject({ revision: 2, enabled: false, routeId: result.routeId });
  expect(await service.current(result)).toBe(false);
  await expect(service.set({ ...enabled, agentId: result.agentId, expectedAuthority: result.agentId === BOT ? first.authority : second.authority }))
    .rejects.toMatchObject({ code: "conflict" });
  const next = await service.read(OWNER, result.agentId);
  const resumed = await service.set({ ...enabled, agentId: result.agentId, baseRevision: paused.revision, expectedAuthority: next.authority });
  await db.updateTable("bot_resource_grants").set({ revoked_at: NOW }).where("grant_id", "=", resumed.github.grantId).execute();
  expect(await service.current(resumed)).toBe(false);
  expect(await db.transaction().execute(tx => pilotReviewPublicationCurrent(tx, resumed))).toBe(false);
  await expect(db.transaction().execute(tx => service.resolve(EVENT, tx))).resolves.toBeNull();
  expect(await service.set({ ownerId: OWNER, agentId: result.agentId, enabled: false, baseRevision: resumed.revision })).toMatchObject({ enabled: false });
});

it("does not use the provider when the Agent loses its exclusive private Chat or repo", async () => {
  const service = await createRules();
  await db.insertInto("chat_shares").values({ id: "share_pilot_review", chat_id: REVIEW_CHAT, token_hash: "fixture",
    snapshot: { title: "Fixture", messages: [] }, created_at: NOW, expires_at: new Date(Date.now() + 60_000) }).execute();
  await expect(service.read(OWNER, BOT)).resolves.toEqual({ eligible: false });
  await expect(service.set(enabled)).rejects.toMatchObject({ code: "denied" });
  expect(discoverEnrollment).not.toHaveBeenCalled();
});

it("stops new admission and private publication if the original pilot binding is removed", async () => {
  const service = await createRules();
  const view = await service.read(OWNER, BOT);
  const rule = await service.set({ ...enabled, expectedAuthority: view.authority });
  await db.updateTable("bot_chat_bindings").set({ removed_at: at(500) }).where("bot_id", "=", PILOT_BOT).execute();
  expect(await service.current(rule)).toBe(false);
  await expect(db.transaction().execute(tx => service.resolve(EVENT, tx))).resolves.toBeNull();
  await expect(db.transaction().execute(tx => pilotReviewPublicationCurrent(tx, rule))).resolves.toBe(false);
});
