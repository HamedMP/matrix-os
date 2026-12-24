import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "kysely";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatRoutes } from "../../packages/gateway/src/chat/routes.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";
import { adapter, catalog, owner, principal } from "./chat-orchestrator-test-support.js";
import {
  createCollaborationTestDatabase, createRealCollaborationTestDatabase, type CollaborationTestDatabase,
} from "./collaboration-test-support.js";

const at = "2026-08-26T00:00:00.000Z";
const chatId = "chat_queue_streaming";
const turnInput = {
  selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
  interactionMode: "default" as const,
  permissionMode: "supervised" as const,
};
const realPostgres = Boolean(process.env.MATRIX_TEST_POSTGRES_URL);

for (const [label, real] of [["PostgreSQL-compatible", false], ["real PostgreSQL", true]] as const) {
  const suite = real && !realPostgres ? describe.skip : describe;
  suite(`Queue changes while the agent streams (${label})`, () => {
    let fixture: CollaborationTestDatabase;
    let repository: ChatRepository;
    let orchestrator: CanonicalChatOrchestrator;
    let app: ReturnType<typeof createCanonicalChatRoutes>;
    let endFirstRun: () => void;
    let runId: string;
    let ids: string[];
    let requests: number;

    beforeEach(async () => {
      fixture = await (real ? createRealCollaborationTestDatabase() : createCollaborationTestDatabase());
      repository = new ChatRepository(fixture.db);
      await repository.bootstrap();
      const firstRun = new Promise<void>((resolve) => { endFirstRun = resolve; });
      orchestrator = new CanonicalChatOrchestrator({
        repository,
        catalog: { getCatalog: async () => catalog() },
        adapters: new CanonicalChatProviderRegistry([adapter(async function* (input) {
          if (input.prompt === "first") await firstRun;
          yield { type: "run.completed", outcome: "completed" };
        })]),
        now: () => new Date(at),
      });
      app = createCanonicalChatRoutes({
        service: createCanonicalChatService(repository, { orchestrator }), getPrincipal: () => principal,
      });
      requests = 0;
      await repository.create(owner, { id: chatId, clientRequestId: "req_create", title: "Queue" });
      const running = await orchestrator.admitTurn(principal, owner, chatId, {
        ...turnInput, clientRequestId: "req_first", baseRevision: 0, parts: [{ type: "text", text: "first" }],
      });
      runId = running.run.id;
      await vi.waitFor(async () => {
        expect((await repository.get(owner, chatId))?.activeRun?.status).toBe("running");
      });
      ids = [];
      for (const index of [1, 2, 3]) ids.push(await enqueue(`message ${index}`));
    });

    afterEach(async () => {
      endFirstRun();
      await orchestrator.close();
      await fixture.destroy();
    });

    async function enqueue(text: string) {
      const { queuedTurn } = await orchestrator.enqueueQueuedTurn(principal, owner, chatId, {
        ...turnInput, clientRequestId: `req_${text.replaceAll(" ", "_")}`, baseRevision: await read(),
        parts: [{ type: "text", text }],
      });
      return queuedTurn.id;
    }

    /** What a device takes from the Chat: the revision it sends back as `baseRevision`. */
    const read = async () => (await repository.get(owner, chatId))!.chat.revision;
    const queue = async () => (await repository.listQueuedTurns(owner, chatId))
      .map(turn => turn.parts[0]?.type === "text" ? turn.parts[0].text : "");

    /** The agent writes text; every piece advances the Chat revision. */
    async function stream(pieces = 3) {
      for (let piece = 0; piece < pieces; piece += 1) {
        await repository.appendAssistantDelta(owner, { chatId, runId, messageId: "msg_reply", delta: "word ", createdAt: at });
      }
    }

    async function send(method: "PATCH" | "DELETE", path: string, body: Record<string, unknown>) {
      const response = await app.request(`/api/chats/${chatId}/queued-turns/${path}`, {
        method, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientRequestId: `req_change_${requests += 1}`, ...body }),
      });
      return { status: response.status, body: await response.json() };
    }
    const edit = (id: string, baseRevision: number, text: string, rest = {}) =>
      send("PATCH", id, { baseRevision, parts: [{ type: "text", text }], ...rest });
    const remove = (id: string, baseRevision: number, rest = {}) => send("DELETE", id, { baseRevision, ...rest });
    const move = (queuedTurnIds: string[], baseRevision: number, rest = {}) =>
      send("PATCH", "order", { baseRevision, queuedTurnIds, ...rest });
    const conflict = { status: 409, body: { error: { code: "chat_conflict" } } };

    it.each([
      ["an edit", "queue.updated", (base: number) => edit(ids[1]!, base, "edited"), ["message 1", "edited", "message 3"]],
      ["a delete", "queue.cancelled", (base: number) => remove(ids[1]!, base), ["message 1", "message 3"]],
      ["a move", "queue.reordered", (base: number) => move([ids[2]!, ids[0]!, ids[1]!], base), ["message 3", "message 1", "message 2"]],
    ])("accepts %s read before the latest streamed text", async (_name, eventType, change, expected) => {
      const seen = await read();
      await stream();
      const streamed = await read();
      expect(streamed).toBe(seen + 3);

      await expect(change(seen)).resolves.toMatchObject({ status: 200 });

      expect(await queue()).toEqual(expected);
      expect(await read()).toBe(streamed + 1);
      expect((await repository.replayOutbox(owner, { afterCursor: 0, limit: 100 })).at(-1))
        .toMatchObject({ eventType, revision: streamed + 1 });
      await stream(1);
      const reply = (await repository.getDetailPage(owner, chatId, { limit: 25 }))!.messages.at(-1);
      expect(reply?.parts).toEqual([{ type: "text", text: "word word word word " }]);
    });

    it("refuses every change to a message that has started", async () => {
      const seen = await read();
      endFirstRun();
      await orchestrator.drain();

      await expect(edit(ids[0]!, seen, "too late")).resolves.toMatchObject(conflict);
      await expect(remove(ids[0]!, seen)).resolves.toMatchObject(conflict);
      await expect(move([ids[1]!, ids[0]!, ids[2]!], seen)).resolves.toMatchObject(conflict);
      const sent = (await repository.getDetailPage(owner, chatId, { limit: 25 }))!.messages.filter(message => message.role === "user");
      expect(sent.map(message => message.parts[0])).toEqual(
        ["first", "message 1", "message 2", "message 3"].map(text => ({ type: "text", text })),
      );
    });

    it("refuses an edit of a deleted message", async () => {
      const seen = await read();
      await remove(ids[1]!, seen);
      await expect(edit(ids[1]!, await read(), "back again")).resolves.toMatchObject(conflict);
      expect(await queue()).toEqual(["message 1", "message 3"]);
    });

    it("refuses every change in an archived Chat", async () => {
      await sql`UPDATE chats SET lifecycle = 'archived' WHERE id = ${chatId}`.execute(fixture.db);
      const seen = await read();
      await expect(edit(ids[0]!, seen, "edited")).resolves.toMatchObject(conflict);
      await expect(remove(ids[0]!, seen)).resolves.toMatchObject(conflict);
      await expect(move([...ids].reverse(), seen)).resolves.toMatchObject(conflict);
      expect(await queue()).toEqual(["message 1", "message 2", "message 3"]);
    });

    it("refuses an order that does not name exactly the queued messages", async () => {
      const seen = await read();
      const added = await enqueue("message 4");
      await stream();
      await expect(move([...ids].reverse(), seen)).resolves.toMatchObject(conflict);
      await remove(ids[0]!, await read());
      await expect(move([added, ...ids], await read())).resolves.toMatchObject(conflict);
      expect(await queue()).toEqual(["message 2", "message 3", "message 4"]);
    });

    it("refuses a revision the Chat has not reached", async () => {
      const ahead = await read() + 1;
      await expect(edit(ids[0]!, ahead, "edited")).resolves.toMatchObject(conflict);
      await expect(remove(ids[0]!, ahead)).resolves.toMatchObject(conflict);
      await expect(move([...ids].reverse(), ahead)).resolves.toMatchObject(conflict);
      expect(await queue()).toEqual(["message 1", "message 2", "message 3"]);
    });

    it("keeps the first of two edits until the second device has seen it", async () => {
      const seenByBoth = await read();
      await stream();
      await expect(edit(ids[0]!, seenByBoth, "from the phone")).resolves.toMatchObject({ status: 200 });
      await stream();

      await expect(edit(ids[0]!, seenByBoth, "from the desktop")).resolves.toMatchObject(conflict);
      await expect(remove(ids[0]!, seenByBoth)).resolves.toMatchObject(conflict);
      expect(await queue()).toEqual(["from the phone", "message 2", "message 3"]);

      const seenAfterEdit = await read();
      await stream();
      await expect(edit(ids[0]!, seenAfterEdit, "from the desktop")).resolves.toMatchObject({ status: 200 });
      expect(await queue()).toEqual(["from the desktop", "message 2", "message 3"]);
    });

    it("keeps the first of two orders until the second device has seen it", async () => {
      const seenByBoth = await read();
      await expect(move([ids[2]!, ids[0]!, ids[1]!], seenByBoth)).resolves.toMatchObject({ status: 200 });
      await stream();

      await expect(move([ids[1]!, ids[0]!, ids[2]!], seenByBoth)).resolves.toMatchObject(conflict);
      expect(await queue()).toEqual(["message 3", "message 1", "message 2"]);
      await expect(move([ids[1]!, ids[0]!, ids[2]!], await read())).resolves.toMatchObject({ status: 200 });
    });

    it("accepts changes to different parts of the queue from the same read", async () => {
      const seen = await read();
      await expect(edit(ids[0]!, seen, "edited 1")).resolves.toMatchObject({ status: 200 });
      await expect(edit(ids[1]!, seen, "edited 2")).resolves.toMatchObject({ status: 200 });
      await expect(move([ids[2]!, ids[1]!, ids[0]!], seen)).resolves.toMatchObject({ status: 200 });
      await expect(remove(ids[2]!, seen)).resolves.toMatchObject({ status: 200 });
      expect(await queue()).toEqual(["edited 2", "edited 1"]);
    });

    it("answers a repeated request without doing it twice or undoing a newer change", async () => {
      const seen = await read();
      const order = [ids[2]!, ids[0]!, ids[1]!];
      const once = { clientRequestId: "req_repeated" };
      const edited = await edit(ids[0]!, seen, "edited", once);
      const ordered = await move(order, seen, once);
      await stream();
      const settled = await read();

      await expect(edit(ids[0]!, seen, "edited", once)).resolves.toMatchObject({
        status: 200, body: { queuedTurn: { id: ids[0], parts: edited.body.queuedTurn.parts } },
      });
      await expect(move(order, seen, once)).resolves.toEqual(ordered);
      expect(await read()).toBe(settled);

      await edit(ids[0]!, settled, "newer");
      await move(ids, settled);
      await expect(edit(ids[0]!, seen, "edited", once)).resolves.toMatchObject(conflict);
      await expect(move(order, seen, once)).resolves.toMatchObject(conflict);
      expect(await queue()).toEqual(["newer", "message 2", "message 3"]);

      const removed = await remove(ids[1]!, settled, once);
      expect(removed.body).toMatchObject({ cancellation: "cancelled", queueDepth: 2 });
      await stream();
      await expect(remove(ids[1]!, settled, once)).resolves.toMatchObject({
        status: 200, body: { cancellation: "already_cancelled", queueDepth: 2 },
      });
      expect(await queue()).toEqual(["newer", "message 3"]);
    });

    // PGlite has one connection, so only a real server can run these requests at the same time.
    // They are left out elsewhere, not skipped: the PostgreSQL job in CI fails on any skipped test.
    if (real) {
      it("accepts the first try of every change while text keeps arriving", async () => {
        let streaming = true;
        const writer = (async () => { while (streaming) await stream(1); })();
        try {
          for (let round = 0; round < 10; round += 1) {
            const seen = await read();
            await vi.waitFor(async () => { expect(await read()).toBeGreaterThan(seen); });
            await expect(edit(ids[0]!, seen, `round ${round}`)).resolves.toMatchObject({ status: 200 });
            const seenNext = await read();
            await expect(move(round % 2 ? ids : [...ids].reverse(), seenNext)).resolves.toMatchObject({ status: 200 });
          }
          await expect(remove(ids[2]!, await read())).resolves.toMatchObject({ status: 200 });
        } finally {
          streaming = false;
          await writer;
        }
        expect(await queue()).toEqual(["round 9", "message 2"]);
      });

      it("lets exactly one of two simultaneous edits through", async () => {
        for (let round = 0; round < 10; round += 1) {
          const seen = await read();
          await stream(1);
          const texts = [`phone ${round}`, `desktop ${round}`];
          const answers = await Promise.all(texts.map(text => edit(ids[0]!, seen, text)));
          expect(answers.map(answer => answer.status).sort()).toEqual([200, 409]);
          expect((await queue())[0]).toBe(texts[answers.findIndex(answer => answer.status === 200)]);
        }
      });
    }
  });
}
