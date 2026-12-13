import { afterEach, describe, expect, it, vi } from "vitest";
import { sql, type KyselyPlugin } from "kysely";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader, CanonicalChatListResponseSchema, CanonicalChatNavigationResponseSchema } from "@matrix-os/contracts";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createChatNavigationRepository } from "../../packages/gateway/src/chat/navigation-repository.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";
import { createCanonicalChatRoutes } from "../../packages/gateway/src/chat/routes.js";
import { createCanonicalChatEventStream } from "../../packages/gateway/src/chat/event-stream.js";
import { MissingRequestPrincipalError } from "../../packages/gateway/src/request-principal.js";
import { createCollaborationTestDatabase, createRealCollaborationTestDatabase, type CollaborationTestDatabase } from "./collaboration-test-support.js";
const owner = { type: "personal" as const, ownerId: "navigation_owner" };
let fixture: CollaborationTestDatabase | undefined;
afterEach(async () => { vi.unstubAllEnvs(); await fixture?.destroy(); fixture = undefined; });
async function setup(real = false) {
  fixture = await (real ? createRealCollaborationTestDatabase() : createCollaborationTestDatabase());
  const repository = new ChatRepository(fixture.db);
  await repository.bootstrap();
  // This fixture has no agent-library row: bindings remain authoritative even when a Bot is archived.
  await sql`CREATE TABLE bot_chat_bindings (owner_id TEXT NOT NULL, bot_id TEXT NOT NULL, chat_id TEXT NOT NULL,
    kind TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), removed_at TIMESTAMPTZ)`.execute(fixture.db);
  const count = { value: 0 };
  const plugin: KyselyPlugin = { transformQuery(args) { count.value += 1; return args.node; }, async transformResult(args) { return args.result; } };
  const navigation = createChatNavigationRepository(fixture.db.withPlugin(plugin));
  const service = createCanonicalChatService(repository, { navigation });
  return { repository, navigation, service, count, db: fixture.db };
}
async function seed(db: NonNullable<typeof fixture>["db"], size: number, ownerId = owner.ownerId) {
  await sql`INSERT INTO chats (id,owner_type,owner_id,create_request_id,title,lifecycle,attention,activity_at)
    SELECT 'chat_' || ${ownerId} || '_' || i, 'personal', ${ownerId}, 'req_' || i, 'Title ' || i,
      'active', 'none', '2026-10-08T00:00:00Z'::timestamptz FROM generate_series(1,${size}::int) i`.execute(db);
}
it("guards the bound catalog and exact Chat detail without changing ordinary owner reads", async () => {
  vi.stubEnv("MATRIX_MACHINE_ID", "original-machine");
  vi.stubEnv("MATRIX_RUNTIME_SLOT", "primary");
  const target = { ownerId: owner.ownerId, machineId: "original-machine", runtimeSlot: "primary" };
  const { repository, service } = await setup();
  const otherOwner = { ownerId: "foreign-owner" };
  const created = await repository.create(owner, { id: "chat_space_exact", clientRequestId: "req_space_exact", title: "Exact Chat" });
  const getDetail = vi.spyOn(service, "getDetail");
  const navigation = vi.spyOn(service, "navigation");
  const navigationPage = vi.spyOn(service, "navigationPage");
  const options = { service, runtimeOwnerId: owner.ownerId, getPrincipal: () => ({ source: "jwt" as const, userId: owner.ownerId }) };
  const app = createCanonicalChatRoutes(options);
  const paths = ["/api/chat-navigation?version=1", "/api/chat-navigation/page?group=done", `/api/chats/${created.chat.id}`];
  const headers = { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(target) };
  for (const path of paths) {
    expect((await app.request(path)).status).toBe(200);
    expect((await app.request(path, { headers })).status).toBe(200);
  }
  const payload = await (await app.request(paths[2]!, { headers })).json();
  expect(payload).toMatchObject({ record: { chat: { id: created.chat.id, title: "Exact Chat" } } });
  for (const spy of [getDetail, navigation, navigationPage]) spy.mockClear();
  vi.stubEnv("MATRIX_MACHINE_ID", "replacement-machine");
  for (const path of paths) {
    expect((await app.request(path, { headers })).status).toBe(409);
  }
  expect(getDetail).not.toHaveBeenCalled();
  expect(navigation).not.toHaveBeenCalled();
  expect(navigationPage).not.toHaveBeenCalled();
  vi.stubEnv("MATRIX_MACHINE_ID", "original-machine");
  const foreign = createCanonicalChatRoutes({ ...options, getPrincipal: () => ({ source: "jwt", userId: otherOwner.ownerId }) });
  for (const path of paths) {
    expect((await foreign.request(path, { headers })).status).toBe(403);
    for (const changed of [{ ownerId: otherOwner.ownerId }, { runtimeSlot: "preview" }]) {
      const wrong = { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader({ ...target, ...changed }) };
      expect((await app.request(path, { headers: wrong })).status).toBe(409);
    }
  }
});

for (const [label, real] of [["PostgreSQL-compatible", false], ["real PostgreSQL", true]] as const) {
  const suite = real && !process.env.MATRIX_TEST_POSTGRES_URL ? describe.skip : describe;
  suite(`${label} navigation snapshot`, () => {
    it("pages status and project placements independently beyond the rail snapshot", async () => {
      const { db, navigation } = await setup(real);
      await seed(db, 1001);
      await sql`UPDATE chats SET project_id='project_navigation' WHERE id='chat_navigation_owner_1001'`.execute(db);
      const first = await navigation.page(owner, { group: "done", limit: 10 });
      expect(first.items).toHaveLength(10);
      expect(first.totalCount).toBe(1001);
      expect(first.nextCursor).toBeTruthy();
      const next = await navigation.page(owner, { group: "done", limit: 20, cursor: first.nextCursor });
      expect(next.items).toHaveLength(20);
      expect(new Set([...first.items, ...next.items].map(item => item.chat.id)).size).toBe(30);
      const project = await navigation.page(owner, { group: "project", projectId: "project_navigation", limit: 5 });
      expect(project.items.map(item => item.chat.id)).toEqual(["chat_navigation_owner_1001"]);
      expect(project.totalCount).toBe(1);
    });
    it("pages pinned chats separately from their lifecycle status", async () => {
      const { db, navigation } = await setup(real);
      await seed(db, 3);
      await sql`INSERT INTO chat_user_state(chat_id,principal_id,pinned,muted,read_through_seq,marked_unread)
        VALUES ('chat_navigation_owner_2',${owner.ownerId},true,false,0,false)`.execute(db);
      const pinned = await navigation.page(owner, { group: "pinned", limit: 10 });
      const done = await navigation.page(owner, { group: "done", limit: 10 });
      expect(pinned.items.map(item => item.chat.id)).toEqual(["chat_navigation_owner_2"]);
      expect(done.items.map(item => item.chat.id)).toEqual(["chat_navigation_owner_1", "chat_navigation_owner_3"]);
    });
    it("hides archived chats from the default active navigation", async () => {
      const { db, navigation } = await setup(real);
      await seed(db, 2);
      await sql`UPDATE chats SET lifecycle='archived' WHERE id='chat_navigation_owner_1'`.execute(db);
      const active = await navigation.list(owner, { version: 1, limit: 1000 });
      expect(active.items.map(item => item.chat.id)).toEqual(["chat_navigation_owner_2"]);
      const archived = await navigation.list(owner, { version: 1, limit: 1000, lifecycle: "archived" });
      expect(archived.items.map(item => item.chat.id)).toEqual(["chat_navigation_owner_1"]);
    });
    it.each([1, 150, 1000])("uses one consistent owner-filtered statement at %i rows", async size => {
      const { db, navigation, count } = await setup(real);
      await seed(db, size);
      await seed(db, 2, "outsider");
      const snapshot = await navigation.list(owner, { version: 1, limit: 1000 });
      expect(count.value).toBe(1);
      expect(snapshot.items).toHaveLength(size);
      expect(snapshot.truncated).toBe(false);
      expect(snapshot.items.every(item => item.chat.id.startsWith("chat_navigation_owner_"))).toBe(true);
      expect(snapshot.items.every(item => item.classification.kind === "ordinary")).toBe(true);
      CanonicalChatNavigationResponseSchema.parse(snapshot);
    });
    it("excludes scheduler backing Chats before pagination and public replay", async () => {
      const { repository, navigation, db } = await setup(real);
      const chatId = "chat_navigation_public";
      const hiddenId = "chat_routine_0123456789abcdef0123456789abcdef";
      await repository.create(owner, { id: chatId, clientRequestId: "req_public_chat", title: "Visible Chat" });
      await repository.create(owner, { id: hiddenId, clientRequestId: "req_backing_chat", title: "Scheduler" });
      expect((await repository.get(owner, hiddenId))?.chat.id).toBe(hiddenId);
      expect((await repository.list(owner, { limit: 1 })).items.map(item => item.chat.id)).toEqual([chatId]);
      const snapshot = await navigation.list(owner, { version: 1, limit: 1 });
      expect(snapshot.items.map(item => item.chat.id)).toEqual([chatId]);
      expect(snapshot.truncated).toBe(false);
      const page = await navigation.page(owner, { group: "done", limit: 10 });
      expect(page.totalCount).toBe(1);
      expect(page.items.map(item => item.chat.id)).toEqual([chatId]);
      expect(await repository.search(owner, "Scheduler")).toEqual([]);
      await sql`INSERT INTO chat_messages (id,chat_id,seq,role,state,parts,byte_count,search_text,created_at)
        VALUES ('msg_search_public',${chatId},1,'user','committed','[]'::jsonb,0,'visible marker',now()),
               ('msg_search_backing',${hiddenId},1,'user','committed','[]'::jsonb,0,'backing marker',now())`.execute(db);
      expect((await repository.search(owner, "visible")).map(item => item.chat.id)).toEqual([chatId]);
      expect(await repository.search(owner, "backing")).toEqual([]);
      const window = await repository.replayOutboxWindow(owner, { limit: 1 });
      expect(window.gap).toBe(false);
      expect(window.events.map(event => event.chatId)).toEqual([chatId]);
    });
    it("keeps private scheduler Chats out of public project archive actions", async () => {
      const { repository, db } = await setup(real);
      const chatId = "chat_archive_public";
      const hiddenId = "chat_routine_0123456789abcdef0123456789abcdef";
      await repository.create(owner, { id: chatId, clientRequestId: "req_archive_public", title: "Visible Chat" });
      await repository.create(owner, { id: hiddenId, clientRequestId: "req_archive_backing", title: "Scheduler" });
      await sql`UPDATE chats SET project_id='project_public_archive' WHERE id IN (${chatId}, ${hiddenId})`.execute(db);

      const result = await repository.archiveProjectChats(owner, "project_public_archive");
      expect(result.archivedIds).toEqual([chatId]);
      expect(result.archivedCount).toBe(1);
      expect(result.skippedCount).toBe(0);
      expect((await repository.get(owner, hiddenId))?.chat.lifecycle).toBe("active");
    });
    it("preserves read/pin/attention and classifies archived/removed/group bindings safely", async () => {
      const { db, navigation, repository } = await setup(real);
      await seed(db, 4);
      await sql`UPDATE chats SET attention='input_required', user_state='{"readThroughSeq":0,"pinned":true,"muted":false}'::jsonb
        WHERE id='chat_navigation_owner_1'`.execute(db);
      await sql`INSERT INTO chat_user_state(chat_id,principal_id,pinned,muted,read_through_seq,marked_unread)
        VALUES ('chat_navigation_owner_1',${owner.ownerId},true,false,0,true)`.execute(db);
      await sql`INSERT INTO bot_chat_bindings(owner_id,bot_id,chat_id,kind,removed_at) VALUES
        (${owner.ownerId},'bot_archived1','chat_navigation_owner_1','direct',null),
        (${owner.ownerId},'bot_removed01','chat_navigation_owner_2','direct',now()),
        (${owner.ownerId},'bot_group0001','chat_navigation_owner_3','group',null),
        ('outsider','bot_other0001','chat_navigation_owner_4','direct',null)`.execute(db);
      const snapshot = await navigation.list(owner, { version: 1, limit: 1000 });
      const first = snapshot.items.find(item => item.chat.id.endsWith('_1'))!;
      const detail = await repository.get(owner, first.chat.id);
      expect(first.classification).toEqual({ kind: 'bot', agentId: 'bot_archived1' });
      expect(first.chat.userState).toEqual(detail?.chat.userState);
      expect(first.chat.attention).toBe('input_required');
      expect(first.readState).toEqual(detail?.readState);
      expect(snapshot.items.filter(item => item.classification.kind === 'ordinary')).toHaveLength(3);
      expect(first.chat).not.toHaveProperty('currentSelection');
      expect(first.chat).not.toHaveProperty('ownerScope');
    });
    it("shares active-run, completion acknowledgement and incoming-message derivation with details", async () => {
      const { db, navigation, repository } = await setup(real);
      await seed(db, 2);
      for (let index = 1; index <= 2; index += 1) {
        const chatId = `chat_navigation_owner_${index}`;
        const now = "2026-10-08T01:00:00.000Z";
        await repository.admitTurn(owner, { chatId, baseRevision: 0,
          message: { id: `msg_navigation_${index}`, chatId, seq: 1, role: "user", state: "committed",
            turnId: `cturn_navigation_${index}`, parts: [{ type: "text", text: "Input" }], createdAt: now },
          turn: { id: `cturn_navigation_${index}`, chatId, clientRequestId: `req_turn_navigation_${index}`,
            baseMessageSeq: 0, inputMessageId: `msg_navigation_${index}`, status: "accepted", createdAt: now, updatedAt: now },
          run: { id: `run_navigation_${index}`, chatId, turnId: `cturn_navigation_${index}`, attempt: 1,
            driverKind: "codex", instanceId: "codex_default", selection: { instanceId: "codex_default", model: "test" },
            interactionMode: "default", permissionMode: "supervised", status: "accepted", historyBoundarySeq: 0,
            capabilitySnapshot: { revision: "test", rootChat: true, resume: true, cancellation: true, steering: "same_run",
              attachments: [], tools: [], approvals: true, userInput: true, worktrees: "optional", resources: [],
              interactionModes: ["default"], permissionModes: ["supervised"] }, createdAt: now, updatedAt: now },
        });
      }
      await repository.finishRun(owner, { chatId: "chat_navigation_owner_2", runId: "run_navigation_2",
        outcome: "completed", completedAt: "2026-10-08T01:01:00.000Z",
        output: { id: "msg_navigation_output", chatId: "chat_navigation_owner_2", seq: 2, role: "assistant",
          state: "committed", runId: "run_navigation_2", turnId: "cturn_navigation_2",
          parts: [{ type: "text", text: "Output" }], createdAt: "2026-10-08T01:01:00.000Z" },
      });
      let snapshot = await navigation.list(owner, { version: 1, limit: 1000 });
      for (const item of snapshot.items) {
        const detail = await repository.get(owner, item.chat.id);
        expect(item.activeRun).toEqual(detail?.activeRun);
        expect(item.latestSuccessfulCompletion).toEqual(detail?.latestSuccessfulCompletion);
        expect(item.readState).toEqual(detail?.readState);
        expect(item.providerBinding?.driverKind).toEqual(detail?.providerBinding?.driverKind);
      }
      const completed = snapshot.items.find(item => item.chat.id.endsWith('_2'))!;
      expect(completed.readState.unread).toBe(true);
      expect(completed.latestSuccessfulCompletion?.unacknowledged).toBe(true);
      await repository.acknowledgeCompletion(owner, completed.chat.id, 'run_navigation_2');
      snapshot = await navigation.list(owner, { version: 1, limit: 1000 });
      expect(snapshot.items.find(item => item.chat.id === completed.chat.id)?.latestSuccessfulCompletion?.unacknowledged).toBe(false);
    });
    it("tags membership-dependent metadata as memory-only and preserves lifecycle filtering", async () => {
      const { db, navigation } = await setup(real);
      await seed(db, 2);
      await sql`UPDATE chats SET collaboration='{"mode":"shared"}'::jsonb, lifecycle='archived'
        WHERE id='chat_navigation_owner_1'`.execute(db);
      const snapshot = await navigation.list(owner, { version: 1, limit: 1000 });
      expect(snapshot.items.find(item => item.chat.id.endsWith('_1'))).toBeUndefined();
      expect(snapshot.items.find(item => item.chat.id.endsWith('_2'))?.persistence).toBe('personal');
      expect((await navigation.list(owner, { version: 1, limit: 1000, lifecycle: 'active' })).items).toHaveLength(1);
      expect((await navigation.list(owner, { version: 1, limit: 1000, lifecycle: 'archived' })).items[0]?.persistence).toBe('membership');
    });
    it("explicitly truncates a bounded window without per-item classification reads", async () => {
      const { db, navigation, count } = await setup(real);
      await seed(db, 1001);
      const snapshot = await navigation.list(owner, { version: 1, limit: 1000 });
      expect(snapshot.items).toHaveLength(1000);
      expect(snapshot.truncated).toBe(true);
      expect(count.value).toBe(1);
      await expect(navigation.list({ type: 'organization', ownerId: owner.ownerId }, { version: 1, limit: 1000 })).rejects.toThrow();
    });
  });
}
describe("authenticated navigation routes and recovery", () => {
  it("validates a strict versioned query, derives owner, and preserves legacy responses", async () => {
    const { db, service, count } = await setup();
    await seed(db, 1);
    const app = createCanonicalChatRoutes({ service, getPrincipal: () => ({ userId: owner.ownerId, source: 'jwt' }) });
    const response = await app.request('/api/chat-navigation');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const payload = await response.json();
    expect(CanonicalChatNavigationResponseSchema.parse(payload).items[0]?.chat.titleVersion).toBe(0);
    expect((await app.request('/api/chat-navigation?ownerId=outsider')).status).toBe(400);
    expect((await app.request('/api/chat-navigation?limit=1001')).status).toBe(400);
    expect((await app.request('/api/chat-navigation?version=2')).status).toBe(400);
    expect((await app.request('/api/chat-navigation?fundingVersion=1')).status).toBe(400);
    expect((await app.request('/api/chat-navigation?limit=1&limit=2')).status).toBe(400);
    expect(count.value).toBe(1);
    CanonicalChatListResponseSchema.parse(await (await app.request('/api/chats')).json());
    const denied = createCanonicalChatRoutes({ service, getPrincipal: () => { throw new MissingRequestPrincipalError(); } });
    expect((await denied.request('/api/chat-navigation')).status).toBe(401);
    expect(count.value).toBe(1);
  });
  it("paints navigation while authenticated event-stream recovery is pending, then observes its durable corrections", async () => {
    const { db, repository, navigation } = await setup();
    await seed(db, 1);
    let release!: () => void;
    let started!: () => void;
    const recoveryStarted = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const frames: unknown[] = [];
    const stream = createCanonicalChatEventStream({ repository, reconcileOwner: async scope => {
      started();
      await gate;
      const current = await repository.get(scope, 'chat_navigation_owner_1');
      await repository.rename(scope, current!.chat.id, { title: 'Recovered', expectedTitleVersion: current!.chat.titleVersion ?? 0 });
    } });
    const opening = stream.open({ principal: { userId: owner.ownerId, source: 'jwt' },
      sink: { send(frame) { frames.push(frame); return true; }, close() {} } });
    await recoveryStarted;
    const reconcileActiveRuns = vi.fn(() => new Promise(() => {}));
    const service = createCanonicalChatService(repository, { navigation, orchestrator: { reconcileActiveRuns } as never });
    const snapshot = await service.navigation!(owner, { version: 1, limit: 1000 });
    expect(snapshot.items[0]?.chat.title).toBe('Title 1');
    expect(reconcileActiveRuns).not.toHaveBeenCalled();
    release();
    const session = await opening;
    expect(frames).toContainEqual(expect.objectContaining({ type: 'chat.event', event: expect.objectContaining({ eventType: 'chat.updated' }) }));
    expect((await service.navigation!(owner, { version: 1, limit: 1000 })).items[0]?.chat.title).toBe('Recovered');
    session.onClose();
    stream.shutdown();
  });
  it("reports missing classification dependencies as service failure instead of ordinary or unsupported", async () => {
    const { db, repository, navigation } = await setup();
    await seed(db, 1);
    const app = createCanonicalChatRoutes({ service: createCanonicalChatService(repository, { navigation }),
      getPrincipal: () => ({ userId: owner.ownerId, source: 'jwt' }) });
    await sql`DROP TABLE bot_chat_bindings`.execute(db);
    const response = await app.request('/api/chat-navigation');
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain('bot_chat_bindings');
  });
});
