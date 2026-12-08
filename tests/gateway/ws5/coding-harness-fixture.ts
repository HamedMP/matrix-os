import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KyselyPGlite } from "kysely-pglite";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { catalog, owner, principal } from "../chat-orchestrator-test-support.js";
import { createChatSeams } from "../../../packages/gateway/src/chat/chat-seams.js";
import { createCanonicalCodingChatProviderAdapter } from "../../../packages/gateway/src/chat/coding-provider-adapter.js";
import { CanonicalChatOrchestrator } from "../../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../../packages/gateway/src/chat/provider-adapter.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { createCodingAgentThreadStore, type CodingAgentProviderAdapter } from "../../../packages/gateway/src/coding-agents/thread-store.js";

/**
 * Canonical Chat wired to the real coding adapter and the real coding thread store (threads.json under a temp home),
 * with only the harness process replaced by `provider`.
 */
export async function createCodingHarnessChat(provider: Omit<CodingAgentProviderAdapter, "providerId">) {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-ws5-coding-harness-"));
  const pglite: InstanceType<typeof KyselyPGlite> = await createTestPGlite();
  const repository = new ChatRepository(pglite.dialect);
  await repository.bootstrap();
  const threads = createCodingAgentThreadStore({ homePath, providers: [{ ...provider, providerId: "codex" }] });
  const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads, homePath });
  const seams = createChatSeams({ db: repository.kysely as never, addOutboxObserver: (o) => repository.addOutboxObserver(o) });
  const orchestrator = new CanonicalChatOrchestrator({
    repository, catalog: { getCatalog: async () => catalog() },
    adapters: new CanonicalChatProviderRegistry([adapter]),
    ephemeralContext: seams.ephemeralContext,
  });
  return {
    owner, principal, repository, threads, adapter, seams, orchestrator,
    async send(chatId: string, clientRequestId: string, text: string) {
      await repository.create(owner, { id: chatId, clientRequestId: `req_create_${chatId.slice("chat_".length)}`, title: "Coding" });
      const admitted = await orchestrator.admitTurn(principal, owner, chatId, {
        clientRequestId, baseRevision: 0, parts: [{ type: "text", text }],
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
      });
      await orchestrator.drain();
      return admitted;
    },
    /** Everything the coding thread store wrote for this home. */
    storedThreads: () => readFile(join(homePath, "system", "coding-agents", "threads.json"), "utf8"),
    async destroy() {
      seams.close();
      await threads.shutdownTurns();
      await repository.kysely.destroy();
      await rm(homePath, { recursive: true, force: true });
    },
  };
}
