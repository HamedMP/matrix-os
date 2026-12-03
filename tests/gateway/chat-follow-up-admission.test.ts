import { CanonicalChatDetailResponseSchema, canonicalChatFollowUp, chatMessageVersionUrl, type CanonicalCreateChatTurnRequest } from "@matrix-os/contracts";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { createChatFollowUpEventFilter } from "../../packages/gateway/src/chat/chat-follow-up-events.js";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry, type CanonicalProviderRunEvent } from "../../packages/gateway/src/chat/provider-adapter.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatRoutes } from "../../packages/gateway/src/chat/routes.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";
import { markDelegatedRunPrincipal } from "../../packages/gateway/src/request-principal.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { adapter, catalog, owner, principal } from "./chat-orchestrator-test-support.js";

it("requests follow-up metadata only during a capable owner's foreground Chat turn", async () => {
  const repository = new ChatRepository((await createTestPGlite()).dialect);
  const suggestion = "把检查步骤列出来。";
  const marker = `<!-- matrix-chat-follow-up: "${suggestion}" -->`;
  const reply = "已经核对过这个工作区。";
  let releaseProvider!: () => void;
  const providerGate = new Promise<void>(resolve => { releaseProvider = resolve; });
  let trailerPublished!: () => void;
  const providerReachedGate = new Promise<void>(resolve => { trailerPublished = resolve; });
  const providerStart = vi.fn(adapter(async function* (input) {
    if (input.prompt.includes("<!-- matrix-chat-follow-up:")) {
      yield { type: "assistant.delta", delta: `${reply}\n\n${marker.slice(0, 12)}` };
      yield { type: "assistant.delta", delta: marker.slice(12) };
      trailerPublished();
      await providerGate;
    } else {
      yield { type: "assistant.delta", delta: reply };
    }
    yield { type: "run.completed", outcome: "completed" };
  }).start);
  const orchestrator = new CanonicalChatOrchestrator({
    repository,
    catalog: { getCatalog: async () => catalog() },
    adapters: new CanonicalChatProviderRegistry([adapter(providerStart)]),
  });
  const app = new Hono();
  app.use("/api/chats/chat_follow_up_delegated/*", async (context, next) => {
    markDelegatedRunPrincipal(context);
    await next();
  });
  app.route("/", createCanonicalChatRoutes({
    service: createCanonicalChatService(repository, { orchestrator }),
    getPrincipal: () => principal,
  }));

  const text = "请先核对这个工作区。";
  const contextCases = [
    { name: "foreground", query: "?followUpSuggestions=1", text, enabled: true },
    { name: "legacy", query: "", text, enabled: false },
    { name: "delegated", query: "?followUpSuggestions=1", text, enabled: false },
    { name: "slash", query: "?followUpSuggestions=1", text: "/review workspace", enabled: false },
  ] as const;
  const submit = (chatId: string, query: string, body: CanonicalCreateChatTurnRequest) => app.request(
    chatMessageVersionUrl(`/api/chats/${chatId}/turns${query}`, true),
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  );

  try {
    await repository.bootstrap();
    for (const test of contextCases) {
      const chatId = `chat_follow_up_${test.name}`;
      await repository.create(owner, { id: chatId, title: test.name, clientRequestId: `req_create_${test.name}` });
      const body: CanonicalCreateChatTurnRequest = {
        clientRequestId: `req_follow_up_${test.name}`,
        baseRevision: 0,
        parts: [{ type: "text", text: test.text }],
        interactionMode: "default",
        permissionMode: "supervised",
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
      };
      const response = await submit(chatId, test.query, body);
      expect(response.status).toBe(202);
      if (test.enabled) {
        await providerReachedGate;
        const pending = await repository.getDetailPage(owner, chatId, { limit: 20 });
        expect(pending?.messages.at(-1)?.parts).toEqual([{ type: "text", text: reply }]);
        const outbox = await repository.replayOutbox(owner, { afterCursor: 0, limit: 200 });
        expect(JSON.stringify(outbox.filter(event => event.eventType === "run.message"))).not.toContain("matrix-chat-follow-up");
        releaseProvider();
      }
      await orchestrator.drain();
      const lastDispatch = providerStart.mock.lastCall?.[0];
      if (test.enabled) {
        expect(lastDispatch?.prompt).toContain('<!-- matrix-chat-follow-up: "Draft text" -->');
        expect(lastDispatch?.prompt).toContain(test.text);
      } else {
        expect(lastDispatch?.prompt).toBe(test.text);
      }
      expect(lastDispatch?.parts).toEqual(body.parts);
      const exported = await repository.exportChat(owner, chatId);
      expect(exported?.messages.map(message => message.parts)).toEqual([
        body.parts,
        [{ type: "text", text: reply }, ...(test.enabled ? [{ type: "follow_up_suggestion", text: suggestion }] : [])],
      ]);
      const getDetail = async (version: string) => {
        const response = await app.request(chatMessageVersionUrl(`/api/chats/${chatId}?limit=20${version}`, true));
        expect(response.status).toBe(200);
        return CanonicalChatDetailResponseSchema.parse(await response.json());
      };
      expect(canonicalChatFollowUp(await getDetail("&followUpSuggestions=1"))?.text).toBe(test.enabled ? suggestion : undefined);
      expect((await getDetail("")).messages.at(-1)?.parts).toEqual([{ type: "text", text: reply }]);
      if (test.enabled) {
        expect(exported?.chat.chat.lastMessagePreview).toBe(reply);
        expect(await repository.search(owner, "matrix-chat-follow-up")).toEqual([]);
        expect((await submit(chatId, "?followUpSuggestions=2", body)).status).toBe(400);
        expect((await submit(chatId, "?followUpSuggestions=1&followUpSuggestions=1", body)).status).toBe(400);
      }
    }
    expect(providerStart).toHaveBeenCalledTimes(contextCases.length);
  } finally {
    releaseProvider();
    await orchestrator.close();
    await repository.kysely.destroy();
  }
});

async function project(input: CanonicalProviderRunEvent[]) {
  const filter = createChatFollowUpEventFilter();
  const events = await Array.fromAsync(filter.filter((async function* () {
    yield* input;
    yield { type: "run.completed", outcome: "completed" };
  })()));
  return { deltas: events.filter(event => event.type === "assistant.delta"), candidate: filter.suggestion() };
}
const delta = (text: string, messageId = "reply"): CanonicalProviderRunEvent => ({ type: "assistant.delta", messageId, delta: text });

it("suppresses a trailer sent as its own assistant item from unversioned viewers", async () => {
  const output = await project([
    delta("Your workspace is ready."),
    delta("<!-- matrix-chat-", "trailer"),
    delta('follow-up: "Show me the diff." -->', "trailer"),
  ]);
  expect(output).toEqual({ deltas: [delta("Your workspace is ready.")], candidate: undefined });
});

it("flushes a normal line ending and a partial marker without dropping literal output", async () => {
  const output = await project([delta("Reply\n\n<!-- matrix-ch")]);
  expect(output.deltas.map(event => event.delta).join("")).toBe("Reply\n\n<!-- matrix-ch");
  expect(output.candidate).toBeUndefined();
});

it("keeps credential offsets exact if ordinary text follows a nonfinal metadata line", async () => {
  const prior = 'Reply\n\n<!-- matrix-chat-follow-up: "Show me the diff." -->\n';
  const credential = {
    offset: 0,
    length: 10 as const,
    occurrenceId: "cred_" + "a".repeat(32),
    envelope: { version: 1 as const, iv: "a".repeat(16), tag: "a".repeat(24), data: "aaaa" },
  };
  const output = await project([
    delta(prior),
    { type: "assistant.delta", messageId: "reply", delta: "[redacted] is protected.", credentials: [credential] },
  ]);
  const visible = output.deltas.map(event => event.delta).join("");
  expect(visible).not.toContain("matrix-chat-follow-up");
  expect(visible.indexOf("[redacted]")).toBe(prior.length);
  expect(output.deltas.at(-1)?.credentials).toEqual([credential]);
  expect(output.candidate).toBeUndefined();
});
