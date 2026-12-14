import { AgentThreadEventSchema, CanonicalChatDetailResponseSchema, CanonicalChatStoredMessagePartSchema, CanonicalProviderCatalogSchema, CreateAgentThreadRequestSchema, canonicalAssistantOutputRootId, canonicalChatFollowUp, chatMessageVersionUrl, type CanonicalCreateChatTurnRequest } from "@matrix-os/contracts";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { createChatFollowUpEventFilter } from "../../packages/gateway/src/chat/chat-follow-up-events.js";
import { registerCanonicalChatEventHttpRoute } from "../../packages/gateway/src/chat/event-http-route.js";
import { createCanonicalChatEventStream } from "../../packages/gateway/src/chat/event-stream.js";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry, type CanonicalProviderRunEvent } from "../../packages/gateway/src/chat/provider-adapter.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatRoutes } from "../../packages/gateway/src/chat/routes.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";
import { markDelegatedRunPrincipal } from "../../packages/gateway/src/request-principal.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { createRealCollaborationTestDatabase } from "./collaboration-test-support.js";
import { adapter, catalog, owner, principal } from "./chat-orchestrator-test-support.js";

it("requests follow-up metadata only during a capable owner's foreground Chat turn", async () => {
  const postgres = process.env.MATRIX_TEST_POSTGRES_URL ? await createRealCollaborationTestDatabase() : undefined;
  const repository = new ChatRepository(postgres?.dialect ?? (await createTestPGlite()).dialect);
  const reply = "The preview is ready. For example, test with iPhone 14 and Safari.";
  const driverKinds = ["codex", "pi", "opencode"] as const;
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
    ...driverKinds.map(driverKind => ({
      name: `prompt_limit_${driverKind}`, query: "?followUpSuggestions=1", text: "核".repeat(24_000), enabled: false,
      driverKind, suggestion: undefined, candidate: undefined,
    })),
    { name: "exact_fit", query: "?followUpSuggestions=1", relativeToLimit: 0, text: "x", enabled: true,
      candidate: { language: "en", action: "next" }, suggestion: "What should I do next?" },
    { name: "over_limit", query: "?followUpSuggestions=1", relativeToLimit: 1, text: "x", enabled: false },
  ] as const;
  let releaseProvider!: () => void;
  const providerGate = new Promise<void>(resolve => { releaseProvider = resolve; });
  let trailerPublished!: () => void;
  const providerReachedGate = new Promise<void>(resolve => { trailerPublished = resolve; });
  const providerStart = vi.fn(adapter(async function* (input) {
    // The coding thread store validates this exact field before starting the
    // provider, using the same schema for Codex, Pi, and OpenCode.
    CreateAgentThreadRequestSchema.shape.prompt.parse(input.prompt);
    AgentThreadEventSchema.parse({
      type: "user.message", threadId: "thread_follow_up", eventId: "evt_follow_up",
      occurredAt: "2026-12-04T00:00:00.000Z", messageId: "msg_follow_up",
      clientRequestId: "req_follow_up", text: input.prompt,
    });
    yield { type: "state.updated", state: { sessionId: input.runId } };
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
    catalog: { getCatalog: async () => {
      const base = catalog();
      return CanonicalProviderCatalogSchema.parse({
        ...base,
        drivers: driverKinds.map(kind => ({ ...base.drivers[0], kind })),
        instances: driverKinds.map(driverKind => ({ ...base.instances[0], driverKind, id: `${driverKind}_default` })),
      });
    } },
    adapters: new CanonicalChatProviderRegistry(driverKinds.map(driverKind => ({ ...adapter(providerStart), driverKind }))),
  });
  const completeEvents = createCanonicalChatEventStream({ repository });
  const app = new Hono();
  app.use("/api/chats/chat_follow_up_delegated/*", async (context, next) => {
    markDelegatedRunPrincipal(context);
    await next();
  });
  registerCanonicalChatEventHttpRoute({ app, stream: completeEvents, getPrincipal: () => principal });
  app.route("/", createCanonicalChatRoutes({
    service: createCanonicalChatService(repository, { orchestrator }),
    getPrincipal: () => principal,
  }));

  const submit = (chatId: string, query: string, body: CanonicalCreateChatTurnRequest) => app.request(
    chatMessageVersionUrl(`/api/chats/${chatId}/turns${query}`, true),
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  );
  let liveReader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  try {
    await repository.bootstrap();
    const live = await app.request(chatMessageVersionUrl("/api/chats/events?followUpSuggestions=1", true), {
      headers: { accept: "text/event-stream", "x-matrix-chat-protocol": "2" },
    });
    expect(live.status).toBe(200);
    liveReader = live.body!.getReader();
    await liveReader.read(); // attached
    await liveReader.read(); // replay complete
    let guidanceLength = 0;
    for (const test of contextCases) {
      const chatId = `chat_follow_up_${test.name}`;
      await repository.create(owner, { id: chatId, title: test.name, clientRequestId: `req_create_${test.name}` });
      const text = "relativeToLimit" in test ? test.text.repeat(24_000 - guidanceLength + test.relativeToLimit) : test.text;
      const body: CanonicalCreateChatTurnRequest = {
        clientRequestId: `req_follow_up_${test.name}`,
        baseRevision: 0,
        parts: [{ type: "text", text }],
        interactionMode: "default",
        permissionMode: "supervised",
        selection: { instanceId: `${"driverKind" in test ? test.driverKind : "codex"}_default`, model: "gpt-5.6-sol" },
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
      if (test.name === "foreground") guidanceLength = lastDispatch!.prompt.length - text.length;
      if (test.enabled) {
        expect(lastDispatch?.prompt).toContain("<!-- matrix-chat-follow-up:");
        expect(lastDispatch?.prompt).toContain(text);
        if (test.name === "exact_fit") expect(lastDispatch?.prompt.length).toBe(24_000);
      } else {
        expect(lastDispatch?.prompt).toBe(text);
      }
      expect(lastDispatch?.parts).toEqual(body.parts);
      const exported = await repository.exportChat(owner, chatId);
      const run = exported!.runs[0]!;
      expect.soft(run.status, test.name).toBe("completed");
      const providerState = { runId: run.id, driverKind: run.driverKind, instanceId: run.instanceId };
      expect.soft(await repository.getAdapterState(owner, { ...providerState, includeFollowUpFiltering: true }), test.name)
        .toEqual({ schemaVersion: 1, state: { sessionId: run.id }, followUpFiltering: test.enabled });
      expect(await repository.getAdapterState(owner, providerState))
        .toEqual({ schemaVersion: 1, state: { sessionId: run.id } });
      const suggestion = "suggestion" in test ? test.suggestion : undefined;
      expect.soft(exported?.messages.map(message => message.parts), test.name).toEqual([
        body.parts,
        [{ type: "text", text: reply }],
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
        const row = await repository.kysely.selectFrom("chat_messages").select("parts")
          .where("chat_id", "=", chatId).where("role", "=", "assistant").executeTakeFirstOrThrow();
        // This is the released stored part union, independently of draft-aware
        // rendering and the current gateway's legacy HTTP projection.
        expect.soft(CanonicalChatStoredMessagePartSchema.array().safeParse(row.parts).success).toBe(true);
        const outbox = await repository.replayOutbox(owner, { afterCursor: 0, limit: 100 });
        const completed = outbox.find(event => event.eventType === "run.completed" && event.chatId === chatId)!;
        const storedContent = completed.payload.streamContent as { messages: { parts: unknown }[] };
        expect.soft(storedContent.messages.every(message => CanonicalChatStoredMessagePartSchema.array().safeParse(message.parts).success)).toBe(true);
        const decoder = new TextDecoder();
        let liveCompletion: { content: { messages: { parts: unknown }[] } } | undefined;
        for (const _ of outbox) {
          const { value } = await liveReader.read();
          const frame = JSON.parse(decoder.decode(value).split("data: ")[1]!.trim());
          if (frame.event?.cursor !== completed.cursor) continue;
          liveCompletion = frame;
          break;
        }
        expect(liveCompletion?.content.messages.at(-1)?.parts).toEqual([
          { type: "text", text: reply }, { type: "follow_up_suggestion", text: suggestion },
        ]);
        expect(exported?.chat.chat.lastMessagePreview).toBe(reply);
        expect(await repository.search(owner, "matrix-chat-follow-up")).toEqual([]);
        expect((await submit(chatId, "?followUpSuggestions=2", body)).status).toBe(400);
        expect((await submit(chatId, "?followUpSuggestions=1&followUpSuggestions=1", body)).status).toBe(400);
      }
    }
    expect(providerStart).toHaveBeenCalledTimes(contextCases.length);
  } finally {
    releaseProvider();
    await liveReader?.cancel();
    completeEvents.shutdown();
    await orchestrator.close();
    if (postgres) await postgres.destroy();
    else await repository.kysely.destroy();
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

it.each([false, true])("uses a Matrix AI continuation only when it is the final persisted reply (later source: %s)", async laterSource => {
  const repository = new ChatRepository((await createTestPGlite()).dialect);
  const chatId = "chat_follow_up_continuation";
  const piCatalog = catalog();
  const source = "matrix-long-reply";
  const chunk = "x".repeat(4_000);
  const tail = " End of the long reply.";
  const next = "A different assistant reply.";
  const candidate = '<!-- matrix-chat-follow-up: {"language":"en","action":"summarize"} -->';
  const piAdapter = {
    ...adapter(async function* () {
      for (let index = 0; index < 25; index++) yield delta(chunk, source);
      if (laterSource) yield delta(next, "matrix-later-reply");
      yield delta(`${tail}\n\n${candidate}`, source);
      yield { type: "run.completed", outcome: "completed" };
    }),
    driverKind: "matrix_pi" as const,
  };
  const orchestrator = new CanonicalChatOrchestrator({
    repository,
    catalog: { getCatalog: async () => CanonicalProviderCatalogSchema.parse({
      ...piCatalog,
      drivers: piCatalog.drivers.map(driver => ({ ...driver, kind: "matrix_pi" })),
      instances: piCatalog.instances.map(instance => ({ ...instance, id: "matrix_pi_default", driverKind: "matrix_pi" })),
    }) },
    adapters: new CanonicalChatProviderRegistry([piAdapter]),
  });
  const app = new Hono();
  app.route("/", createCanonicalChatRoutes({
    service: createCanonicalChatService(repository, { orchestrator }),
    getPrincipal: () => principal,
  }));

  try {
    await repository.bootstrap();
    await repository.create(owner, { id: chatId, title: "Long preview", clientRequestId: "req_create_continuation" });
    const response = await app.request(chatMessageVersionUrl(`/api/chats/${chatId}/turns?followUpSuggestions=1`, true), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientRequestId: "req_follow_up_continuation",
        baseRevision: 0,
        parts: [{ type: "text", text: "Check this preview." }],
        interactionMode: "default",
        permissionMode: "supervised",
        selection: { instanceId: "matrix_pi_default", model: "gpt-5.6-sol" },
      }),
    });
    expect(response.status).toBe(202);
    await orchestrator.drain();

    const result = await app.request(chatMessageVersionUrl(`/api/chats/${chatId}?limit=20&followUpSuggestions=1`, true));
    expect(result.status).toBe(200);
    const detail = CanonicalChatDetailResponseSchema.parse(await result.json());
    const messages = detail.messages.filter(message => message.role === "assistant");
    expect(messages).toHaveLength(laterSource ? 3 : 2);
    expect(messages.every(message => message.state === "committed")).toBe(true);
    const [first, continuation] = messages;
    expect(continuation!.id).not.toBe(first!.id);
    expect(canonicalAssistantOutputRootId(continuation!.id)).toBe(first!.id);
    expect(messages.flatMap(message => message.parts.flatMap(part => part.type === "text" ? [part.text] : [])).join(""))
      .toBe(chunk.repeat(25) + tail + (laterSource ? next : ""));
    const draft = "Summarize the key points.";
    const suggestions = messages.flatMap(message => message.parts.filter(part => part.type === "follow_up_suggestion"));
    expect(suggestions).toEqual(laterSource ? [] : [{ type: "follow_up_suggestion", text: draft }]);
    expect(canonicalChatFollowUp(detail)).toEqual(laterSource ? undefined : { messageId: continuation!.id, text: draft });
  } finally {
    await orchestrator.close();
    await repository.kysely.destroy();
  }
});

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
