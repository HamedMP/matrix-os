import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql, type Transaction } from "kysely";
import type { ChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator.js";
import { cancelNonPrivateRoutineQueue } from "../../packages/gateway/src/chat/private-routine-authority.js";
import {
  CanonicalChatProviderRegistry,
  type CanonicalChatProviderAdapter,
} from "../../packages/gateway/src/chat/provider-adapter.js";
import { closeQueueGap } from "../../packages/gateway/src/chat/queue-positions.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { adapter, catalog, owner, principal } from "./chat-orchestrator-test-support.js";
import { OBSERVED_ROW_ORDER, storeQueueInRowOrder } from "./chat-queue-positions-test-support.js";

const at = "2026-08-26T00:00:00.000Z";
const chatId = "chat_queue_positions";
const eight = [1, 2, 3, 4, 5, 6, 7, 8];
const turnInput = {
  selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
  interactionMode: "default" as const,
  permissionMode: "supervised" as const,
};

describe("Chat queue positions when rows are stored out of order", () => {
  let repository: ChatRepository;
  let prompts: string[];
  let endFirstRun: () => void;

  beforeEach(async () => {
    repository = new ChatRepository((await createTestPGlite()).dialect);
    await repository.bootstrap();
    prompts = [];
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await repository.kysely.destroy();
  });

  /** A gateway whose agent keeps the first message running until `endFirstRun`. */
  function gateway(steer?: CanonicalChatProviderAdapter<{ sessionId: string }>["steer"]) {
    const firstRun = new Promise<void>((resolve) => { endFirstRun = resolve; });
    const orchestrator = new CanonicalChatOrchestrator({
      repository,
      catalog: { getCatalog: async () => catalog() },
      adapters: new CanonicalChatProviderRegistry([{
        ...adapter(async function* (input) {
          // Later prompts carry the Chat history first; the request itself is the last line.
          prompts.push(input.prompt.split("\n").at(-1)!);
          if (input.prompt === "first") await firstRun;
          yield { type: "run.completed", outcome: "completed" };
        }),
        ...(steer ? { steer } : {}),
      }]),
      now: () => new Date(at),
    });
    return { orchestrator, service: createCanonicalChatService(repository, { orchestrator }) };
  }

  const revisionOf = async (id: string) => (await repository.get(owner, id))!.chat.revision;
  const queue = async (id = chatId) => (await repository.listQueuedTurns(owner, id))
    .map(turn => [turn.position, turn.parts[0]?.type === "text" ? turn.parts[0].text : ""]);

  /** Start one Run, then send `count` messages while it works. */
  async function busyChat(orchestrator: CanonicalChatOrchestrator, id = chatId, count = 8) {
    await repository.create(owner, { id, clientRequestId: `req_create_${id}`, title: id });
    const running = await orchestrator.admitTurn(principal, owner, id, {
      ...turnInput, clientRequestId: `req_first_${id}`, baseRevision: 0, parts: [{ type: "text", text: "first" }],
    });
    await vi.waitFor(async () => {
      expect((await repository.get(owner, id))?.activeRun?.status).toBe("running");
    });
    const queuedIds: string[] = [];
    for (let index = 1; index <= count; index += 1) {
      const { queuedTurn } = await orchestrator.enqueueQueuedTurn(principal, owner, id, {
        ...turnInput, clientRequestId: `req_${index}_${id}`, baseRevision: await revisionOf(id),
        parts: [{ type: "text", text: `message ${index}` }],
      });
      queuedIds.push(queuedTurn.id);
    }
    return { running, queuedIds };
  }

  /** The state a stopped gateway leaves behind: each Run is over and nothing took the next message. */
  async function idleChatWithQueue(others: { id: string; count: number }[] = [], count = 8) {
    const previous = gateway().orchestrator;
    const seeded = await busyChat(previous, chatId, count);
    for (const other of others) await busyChat(previous, other.id, other.count);
    vi.spyOn(repository, "claimNextQueuedTurn").mockResolvedValue(null);
    endFirstRun();
    await previous.drain();
    vi.mocked(repository.claimNextQueuedTurn).mockRestore();
    prompts = [];
    return seeded;
  }

  it("deletes a queued message and moves the later ones up", async () => {
    const { orchestrator } = gateway();
    const { queuedIds } = await busyChat(orchestrator);
    await storeQueueInRowOrder(repository.kysely, chatId);

    await expect(repository.cancelQueuedTurn(owner, {
      chatId, queuedTurnId: queuedIds[1]!, clientRequestId: "req_delete",
      baseRevision: await revisionOf(chatId), cancelledAt: at,
    })).resolves.toMatchObject({ cancellation: "cancelled", queueDepth: 7 });

    expect(await queue()).toEqual([1, 3, 4, 5, 6, 7, 8].map((message, index) => [index + 1, `message ${message}`]));
    await orchestrator.close();
  });

  it("runs every waiting message in order after a Run ends", async () => {
    const { orchestrator } = gateway();
    await busyChat(orchestrator);
    await storeQueueInRowOrder(repository.kysely, chatId);

    endFirstRun();
    await orchestrator.drain();

    expect(prompts).toEqual(["first", ...eight.map(index => `message ${index}`)]);
    expect(await queue()).toEqual([]);
  });

  it("steers a queued message into the active Run and keeps the rest in order", async () => {
    const steer = vi.fn(async () => undefined);
    const { orchestrator } = gateway(steer);
    const { running, queuedIds } = await busyChat(orchestrator);
    await storeQueueInRowOrder(repository.kysely, chatId);

    await expect(orchestrator.steerQueuedTurn(owner, chatId, running.run.id, queuedIds[0]!, {
      clientRequestId: "req_steer", baseRevision: await revisionOf(chatId), expectedTurnId: running.turn.id,
    })).resolves.toMatchObject({ steering: "accepted", message: { parts: [{ type: "text", text: "message 1" }] } });

    expect(steer).toHaveBeenCalledOnce();
    expect(await queue()).toEqual([2, 3, 4, 5, 6, 7, 8].map((message, index) => [index + 1, `message ${message}`]));
    await orchestrator.close();
  });

  it("cancels an automatic message that lost its private Chat", async () => {
    const { orchestrator } = gateway();
    const { queuedIds } = await busyChat(orchestrator);
    await storeQueueInRowOrder(repository.kysely, chatId);
    const baseRevision = await revisionOf(chatId);

    await repository.kysely.transaction().execute(trx => cancelNonPrivateRoutineQueue(trx, {
      chatId, queuedTurnId: queuedIds[0]!, position: 1, baseRevision, at,
    }));

    expect(await queue()).toEqual([2, 3, 4, 5, 6, 7, 8].map((message, index) => [index + 1, `message ${message}`]));
    await orchestrator.close();
  });

  it("recovers a database that is already stuck on the next read", async () => {
    await idleChatWithQueue();
    await storeQueueInRowOrder(repository.kysely, chatId);
    const { orchestrator, service } = gateway();

    const page = await service.list(owner, { limit: 25 });
    await orchestrator.drain();

    expect(page.items.map(item => item.chat.id)).toEqual([chatId]);
    expect(prompts).toEqual(eight.map(index => `message ${index}`));
    expect(await queue()).toEqual([]);
  });

  it("lets the owner remove a message whose steer was delivered but never saved", async () => {
    const { running, queuedIds } = await idleChatWithQueue();
    await sql`INSERT INTO chat_run_steers
      (id, chat_id, run_id, turn_id, client_request_id, message_id, queued_turn_id, parts, status, created_at, updated_at)
      VALUES ('steer_unsaved', ${chatId}, ${running.run.id}, ${running.turn.id}, 'req_unsaved', 'msg_unsaved',
        ${queuedIds[0]!}, '[]', 'pending', ${at}, ${at})`.execute(repository.kysely);
    await storeQueueInRowOrder(repository.kysely, chatId);
    const { orchestrator, service } = gateway();

    // The agent may already have this message, so it must never be sent again by itself.
    await service.list(owner, { limit: 25 });
    await orchestrator.drain();
    expect(prompts).toEqual([]);

    await repository.cancelQueuedTurn(owner, {
      chatId, queuedTurnId: queuedIds[0]!, clientRequestId: "req_remove",
      baseRevision: await revisionOf(chatId), cancelledAt: at,
    });
    await service.list(owner, { limit: 25 });
    await orchestrator.drain();
    expect(prompts).toEqual([2, 3, 4, 5, 6, 7, 8].map(index => `message ${index}`));
  });

  it("keeps the owner's other Chats readable and running when one queue cannot start", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const healthyId = "chat_z_healthy";
    await idleChatWithQueue([{ id: healthyId, count: 2 }], 2);
    await sql`ALTER TABLE chat_queued_turns ADD CONSTRAINT test_blocked_queue
      CHECK (chat_id <> 'chat_queue_positions' OR status = 'queued')`.execute(repository.kysely);
    const { orchestrator, service } = gateway();

    const page = await service.list(owner, { limit: 25 });
    // PGlite shares one connection, so a second failing claim would abort the healthy Run's writes.
    await orchestrator.drain();
    await expect(service.search(owner, { query: "first", limit: 25 })).resolves.toBeDefined();
    const blocked = await service.getDetail(owner, chatId, { limit: 25 });

    expect(page.items.map(item => item.chat.id).sort()).toEqual([chatId, healthyId]);
    expect(blocked?.queuedTurns).toHaveLength(2);
    expect(prompts).toEqual(["message 1", "message 2"]);
    expect(await queue(healthyId)).toEqual([]);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("Queued Chat recovery failed"), { chatId, fault: "23514" });
  });

  describe("closeQueueGap", () => {
    class Rollback extends Error {}

    async function positionsAfterRemoving(removedPosition: number, close: (trx: Transaction<ChatDatabase>) => Promise<void>) {
      let rows: { chat_id: string; id: string; position: number; status: string }[] = [];
      await expect(repository.kysely.transaction().execute(async (trx) => {
        await trx.updateTable("chat_queued_turns").set({ status: "cancelled" })
          .where("chat_id", "=", chatId).where("position", "=", removedPosition).execute();
        await close(trx);
        rows = await trx.selectFrom("chat_queued_turns").select(["chat_id", "id", "position", "status"])
          .orderBy("chat_id").orderBy("position").execute();
        throw new Rollback();
      })).rejects.toBeInstanceOf(Rollback);
      return rows;
    }

    it.each([
      ["observed", OBSERVED_ROW_ORDER],
      ["reversed", [...eight].reverse()],
      ["position", eight],
    ])("closes every possible gap with rows stored in %s order", async (_name, order) => {
      const { queuedIds } = await idleChatWithQueue();
      await storeQueueInRowOrder(repository.kysely, chatId, order);
      for (const removed of eight) {
        const rows = await positionsAfterRemoving(removed, trx => closeQueueGap(trx, { chatId, removedPosition: removed, at }));
        const waiting = rows.filter(row => row.status === "queued");
        expect(waiting.map(row => row.id)).toEqual(queuedIds.filter((_id, index) => index + 1 !== removed));
        expect(waiting.map(row => Number(row.position))).toEqual([1, 2, 3, 4, 5, 6, 7]);
      }
    });

    it("leaves other Chats and messages that already left the queue alone", async () => {
      const { queuedIds } = await idleChatWithQueue([{ id: "chat_z_other", count: 3 }]);
      await repository.kysely.updateTable("chat_queued_turns").set({ status: "claimed" })
        .where("id", "=", queuedIds[7]!).execute();

      const rows = await positionsAfterRemoving(1, trx => closeQueueGap(trx, { chatId, removedPosition: 1, at }));

      expect(rows.find(row => row.id === queuedIds[7])).toMatchObject({ status: "claimed", position: 8 });
      expect(rows.filter(row => row.chat_id === "chat_z_other").map(row => [row.status, Number(row.position)]))
        .toEqual([["queued", 1], ["queued", 2], ["queued", 3]]);
    });

    it("refuses to run outside a transaction, where a crash could lose messages", async () => {
      await idleChatWithQueue();
      await expect(closeQueueGap(repository.kysely, { chatId, removedPosition: 1, at })).rejects.toThrow("transaction");
      expect(await queue()).toHaveLength(8);
    });
  });
});
