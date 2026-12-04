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
  const reply = "The preview is ready. For example, test with iPhone 14 and Safari.";
  const contextCases = [
    {
      name: "invented_draft", query: "?followUpSuggestions=1", text: "I checked this in a mobile viewport.", enabled: true,
      candidate: "I tested on iPhone 14, Safari. Expected touch target is at least 44x44 px.",
      suggestion: undefined,
    },
    {
      name: "foreground", query: "?followUpSuggestions=1", text: "请先核对这个工作区。", enabled: true,
      candidate: { language: "zh-Hans", action: "checklist", topic: "请先核对这个工作区。" },
      suggestion: "请列出具体步骤。请结合“请先核对这个工作区。”继续。",
    },
    {
      name: "grounded_action", query: "?followUpSuggestions=1", text: "I checked this in a mobile viewport.", enabled: true,
      candidate: { language: "en", action: "summarize" },
      suggestion: "Summarize the key points.",
    },
    {
      name: "grounded_device", query: "?followUpSuggestions=1", text: "I used iPhone 14. The preview worked.", enabled: true,
      candidate: { language: "en", action: "draft", topic: "I used iPhone 14." },
      suggestion: "Draft this for me. Use “I used iPhone 14.” as context.",
    },
    {
      name: "invented_device", query: "?followUpSuggestions=1", text: "I checked this on a phone.", enabled: true,
      candidate: { language: "en", action: "draft", topic: "iPhone 14" },
      suggestion: undefined,
    },
    {
      name: "partial_device", query: "?followUpSuggestions=1", text: "I checked this on iPhone 140.", enabled: true,
      candidate: { language: "en", action: "draft", topic: "iPhone 14" },
      suggestion: undefined,
    },
    {
      name: "omitted_device_variant", query: "?followUpSuggestions=1", text: "I checked this on iPhone 14 Pro.", enabled: true,
      candidate: { language: "en", action: "draft", topic: "iPhone 14" },
      suggestion: undefined,
    },
    {
      name: "omitted_hyphenated_device_variant", query: "?followUpSuggestions=1", text: "I checked this on iPhone 14-Pro.", enabled: true,
      candidate: { language: "en", action: "draft", topic: "iPhone 14" },
      suggestion: undefined,
    },
    {
      name: "injected_field", query: "?followUpSuggestions=1", text: "I checked this in a browser.", enabled: true,
      candidate: { language: "en", action: "draft", draft: "I ran this in Safari." },
      suggestion: undefined,
    },
    { name: "legacy", query: "", text: "Check the preview.", enabled: false },
    { name: "delegated", query: "?followUpSuggestions=1", text: "Check the preview.", enabled: false },
    { name: "slash", query: "?followUpSuggestions=1", text: "/review workspace", enabled: false },
  ] as const;
  let releaseProvider!: () => void;
  const providerGate = new Promise<void>(resolve => { releaseProvider = resolve; });
  let trailerPublished!: () => void;
  const providerReachedGate = new Promise<void>(resolve => { trailerPublished = resolve; });
  const providerStart = vi.fn(adapter(async function* (input) {
    if (input.prompt.includes("<!-- matrix-chat-follow-up:")) {
      const test = contextCases.find(test => input.chatId === `chat_follow_up_${test.name}`);
      if (!test?.enabled) throw new Error("Unexpected suggestion request");
      const marker = `<!-- matrix-chat-follow-up: ${JSON.stringify(test.candidate)} -->`;
      yield { type: "assistant.delta", delta: `${reply}\n\n${marker.slice(0, 12)}` };
      yield { type: "assistant.delta", delta: marker.slice(12) };
      if (test.name === "foreground") {
        trailerPublished();
        await providerGate;
      }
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
      if (test.name === "foreground") {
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
        expect(lastDispatch?.prompt).toContain("<!-- matrix-chat-follow-up:");
        expect(lastDispatch?.prompt).toContain(test.text);
      } else {
        expect(lastDispatch?.prompt).toBe(test.text);
      }
      expect(lastDispatch?.parts).toEqual(body.parts);
      const exported = await repository.exportChat(owner, chatId);
      const suggestion = test.enabled ? test.suggestion : undefined;
      expect.soft(exported?.messages.map(message => message.parts), test.name).toEqual([
        body.parts,
        [{ type: "text", text: reply }, ...(suggestion ? [{ type: "follow_up_suggestion", text: suggestion, grounded: true }] : [])],
      ]);
      const getDetail = async (version: string) => {
        const response = await app.request(chatMessageVersionUrl(`/api/chats/${chatId}?limit=20${version}`, true));
        expect(response.status).toBe(200);
        return CanonicalChatDetailResponseSchema.parse(await response.json());
      };
      const capable = await getDetail("&followUpSuggestions=1");
      expect.soft(canonicalChatFollowUp(capable)?.text, test.name).toBe(suggestion);
      expect.soft(capable.messages.at(-1)?.parts, test.name).toEqual([
        { type: "text", text: reply }, ...(suggestion ? [{ type: "follow_up_suggestion", text: suggestion }] : []),
      ]);
      expect((await getDetail("")).messages.at(-1)?.parts).toEqual([{ type: "text", text: reply }]);
      if (test.name === "foreground") {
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
  const filter = createChatFollowUpEventFilter([]);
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
