import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { CanonicalChatTurnAdmissionResponseSchema, MATRIX_BOT_SELECTION, type CanonicalChatRunActivity, type CanonicalCreateChatTurnRequest } from "@matrix-os/contracts";
import type { Kysely } from "kysely";
import { createBotStateDatabase, createRealBotStateDatabase, insertChat } from "./bot-state-support.js";
import { createBotBindingsRepository } from "../../../packages/gateway/src/bots/repositories/bindings.js";
import { bootstrapChatSharing } from "../../../packages/gateway/src/chat/sharing.js";
import { canProposeBotSettings } from "../../../packages/gateway/src/chat/bot-settings-authority.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatRoutes } from "../../../packages/gateway/src/chat/routes.js";
import { createCanonicalChatService } from "../../../packages/gateway/src/chat/service.js";
import { admitCanonicalTurn, type TurnAdmissionOptions } from "../../../packages/gateway/src/chat/turn-admission.js";
import { CanonicalChatProviderRegistry } from "../../../packages/gateway/src/chat/provider-adapter.js";
import type { ChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { catalog } from "../chat-orchestrator-test-support.js";

it.each([
  { type: "bot.draft.proposed", patch: { instructions: "Review only this repository." } },
  { type: "bot.connection.requested", resource: { kind: "integration", service: "github" } },
] as const)("requires the owner's live direct Bot turn before publishing $type", async payload => {
  const fixture = await (process.env.MATRIX_TEST_POSTGRES_URL ? createRealBotStateDatabase() : createBotStateDatabase());
  const ownerId = "user_test", botId = "bot_review001", chatId = "chat_settings";
  try {
    await insertChat(fixture.db, chatId, ownerId);
    const bindings = createBotBindingsRepository(fixture.db);
    await bindings.bindDirect({ ownerId, botId, chatId, now: new Date().toISOString() });
    const repository = new ChatRepository(fixture.db as unknown as Kysely<ChatDatabase>);
    await bootstrapChatSharing(repository.kysely);
    const owner = { type: "personal", ownerId } as const;
    const principal = { userId: ownerId, source: "jwt" } as const;
    const providers = catalog();
    providers.drivers[0]!.kind = "matrix_bot";
    const instance = providers.instances[0]!;
    instance.driverKind = "matrix_bot";
    instance.id = MATRIX_BOT_SELECTION.instanceId;
    instance.models[0]!.id = MATRIX_BOT_SELECTION.model;
    const adapters = new CanonicalChatProviderRegistry([{
      driverKind: "matrix_bot", stateSchemaVersion: 1, parseState: value => value, serializeState: value => value,
      async *start() { throw new Error("This test stops at admission"); },
    }]);
    const deps: TurnAdmissionOptions = {
      repository, adapters, catalog: { getCatalog: async () => providers }, assertOpen() {},
      assertPersonalExecutionAllowed: async () => {}, reconcileActiveRuns: async () => {}, reservePendingDispatch() {},
      releasePendingDispatch() {}, atCapacity: () => false, hasStoppingExecution: () => false, startDispatch: async () => {},
    };
    const service = createCanonicalChatService(repository);
    const routes = createCanonicalChatRoutes({ getPrincipal: () => principal, service: {
      ...service, admitTurn: (...args) => admitCanonicalTurn(deps, ...args),
    } });
    const turnBody = async (text: string): Promise<CanonicalCreateChatTurnRequest> => ({
      clientRequestId: `req_${randomUUID().replaceAll("-", "")}`, baseRevision: (await repository.get(owner, chatId))!.chat.revision,
      parts: [{ type: "text", text }], selection: MATRIX_BOT_SELECTION, interactionMode: "default", permissionMode: "supervised",
    });
    const automatic = await admitCanonicalTurn(deps, principal, owner, chatId, await turnBody("An automatic background turn."));
    const eligible = (runId: string, agent: string) => canProposeBotSettings(repository.kysely, owner, chatId, runId, agent);
    expect(await eligible(automatic.run.id, botId)).toBe(false);
    await repository.finishRun(owner, { chatId, runId: automatic.run.id, outcome: "failed", completedAt: new Date().toISOString() });
    const response = await routes.request(`/api/chats/${chatId}/turns`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(await turnBody(payload.type === "bot.draft.proposed" ? "Change your instructions to review only this repository." : "Connect GitHub.")),
    });
    expect(response.status).toBe(202);
    const { run } = CanonicalChatTurnAdmissionResponseSchema.parse(await response.json());
    expect(await eligible(run.id, botId)).toBe(true);
    expect(await eligible(run.id, "bot_another01")).toBe(false);
    const proposal: CanonicalChatRunActivity = { id: "activity_settings", runId: run.id, chatId, occurredAt: new Date().toISOString(),
      proposalId: "proposal_settings", sessionId: botId, baseDraftRevision: 1, ...payload };
    await expect(repository.appendRunActivities(owner, chatId, run.id, [{ ...proposal, sessionId: "bot_another01" }])).rejects.toThrow();
    expect(await repository.appendRunActivities(owner, chatId, run.id, [proposal])).toBe(1);
    expect(await repository.appendRunActivities(owner, chatId, run.id, [proposal])).toBe(0);
    await fixture.db.updateTable("bot_chat_bindings").set({ removed_at: new Date() }).where("bot_id", "=", botId).execute();
    expect(await eligible(run.id, botId)).toBe(false);
    await expect(repository.appendRunActivities(owner, chatId, run.id, [proposal])).rejects.toThrow();
  } finally { await fixture.destroy(); }
});
