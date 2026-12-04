import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import { sql } from "kysely";
import { createChatFollowUpEventFilter } from "../../packages/gateway/src/chat/chat-follow-up-events.js";
import { recoverOrphanedRun } from "../../packages/gateway/src/chat/orphaned-run-recovery.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { adapter } from "./chat-orchestrator-test-support.js";
import { createRealCollaborationTestDatabase } from "./collaboration-test-support.js";
import { jsonb, toMessage } from "../../packages/gateway/src/chat/records";
import { registerCanonicalChatEventHttpRoute } from "../../packages/gateway/src/chat/event-http-route";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";
import { Hono } from "hono";
import {
  CanonicalChatSchema, CanonicalChatMessageSchema, projectChatMessageResponse, decodeChatFollowUpTrailer,
  type CanonicalChatDetailResponse, type CanonicalChatMessage,
} from "@matrix-os/contracts";
import { projectCanonicalTranscript } from "../../shell/src/lib/canonical-chat-terminal-notices.js";
import { canonicalChatPresentation } from "../../desktop/src/renderer/src/features/chat/canonical-chat-presentation.js";
import { buildTranscript } from "../../apps/mobile/lib/canonical-chat-transcript.js";
import { createCanonicalChatRoutes, type CanonicalChatRouteService } from "../../packages/gateway/src/chat/routes";

// Frozen field set from Desktop 0.1.0-canary.20260908044406 (919eb2e6d).
// Reuse unchanged field validators, but never inherit newly added object keys.
const fields = CanonicalChatMessageSchema.shape;
const legacyDesktopMessage = z.object({
  id: fields.id, chatId: fields.chatId, seq: fields.seq, role: fields.role,
  state: fields.state, turnId: fields.turnId, runId: fields.runId,
  parts: fields.parts, createdAt: fields.createdAt,
}).strict();
const timestamp = "2026-09-09T00:00:00.000Z";
const detail: CanonicalChatDetailResponse = {
  record: { chat: { id: "chat_test", ownerScope: { type: "personal", ownerId: "owner" },
    title: "Compatibility", titleVersion: 3, activityAt: timestamp, lifecycle: "active", attention: "none", revision: 1,
    messageCount: 1, createdAt: timestamp, updatedAt: timestamp } },
  messages: [toMessage({ id: "msg_test", chat_id: "chat_test", seq: 1, role: "user", state: "committed",
    actor_id: "owner", purpose: "ai_request", turn_id: null, run_id: null,
    parts: JSON.stringify([{ type: "text", text: "hello" }]), created_at: new Date(timestamp) })],
  turns: [], runs: [], activities: [],
};
function app(responseDetail = detail) {
  return new Hono().route("/", createCanonicalChatRoutes({
    service: { getDetail: async () => responseDetail } as unknown as CanonicalChatRouteService,
    getPrincipal: () => ({ userId: "owner", source: "jwt" }),
  }));
}

describe("released Desktop message compatibility", () => {
  it("keeps unversioned Chat detail readable by the affected released parser", async () => {
    const response = await app().request("/api/chats/chat_test");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(legacyDesktopMessage.safeParse(body.messages[0]).success).toBe(true);
    expect(body.messages[0].parts).toEqual(detail.messages[0].parts);
    expect(detail.messages[0].purpose).toBe("ai_request");
  });
  it("retains actor and purpose for a client that opts into message version 2", async () => {
    const response = await app().request("/api/chats/chat_test?messageVersion=2");
    expect(response.status).toBe(200);
    expect((await response.json()).messages[0]).toEqual(detail.messages[0]);
  });
  it("rejects an unsupported message version before executing the request", async () => {
    const response = await app().request("/api/chats/chat_test?messageVersion=99");
    expect(response.status).toBe(400);
  });
});


it.each([undefined, "1", "2"])("negotiates message metadata in SSE snapshots and deltas (%s)", async (version) => {
  const app = new Hono();
  const message = { ...detail.messages[0]!, role: "assistant" as const, state: "pending" as const, purpose: "assistant" as const };
  const content = { record: detail.record, messages: [message], messageDelta: { message, partIndex: 0, offset: 0 } };
  registerCanonicalChatEventHttpRoute({ app, getPrincipal: () => ({ userId: "owner", source: "jwt" }),
    stream: { open: async ({ sink }) => {
      sink.send({ type: "chat.content", event: { cursor: 1, chatId: "chat_test", revision: 1, eventType: "chat.updated", createdAt: timestamp }, content });
      return { onClose() {}, touch() {} };
    } },
    setIntervalFn: vi.fn(() => 1), clearIntervalFn: vi.fn(),
  });
  const response = await app.request(`/api/chats/events?assistantTextVersion=1${version ? `&messageVersion=${version}` : ""}`, {
    headers: { accept: "text/event-stream", "x-matrix-chat-protocol": "2" },
  });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  try {
    const text = new TextDecoder().decode((await reader.read()).value);
    const frame = JSON.parse(text.split("data: ")[1]!.trim());
    for (const output of [frame.content.messages[0], frame.content.messageDelta.message]) {
      if (version === "2") expect(output).toEqual(message);
      else expect(legacyDesktopMessage.safeParse(output).success).toBe(true);
    }
    expect(content.messageDelta.message.purpose).toBe("assistant");
  } finally { await reader.cancel(); }
});

it.each(["turn", "steer", "queued-steer"])("preserves the old parser for %s responses", async (operation) => {
  const { snapshot } = createCanonicalChatFixture("accepted");
  const message = { ...snapshot.messages[0]!, actorId: "owner", purpose: "ai_request" as const, runId: snapshot.runs[0]!.id };
  const chat = { ...detail.record.chat, id: message.chatId };
  const run = snapshot.runs[0]!;
  const turn = snapshot.turns[0]!;
  const service = {
    admitTurn: async () => ({ record: { chat }, message, run, turn, admission: "accepted" }),
    steerRun: async () => ({ runId: run.id, turnId: turn.id, message, steering: "accepted" }),
    steerQueuedTurn: async () => ({ runId: run.id, turnId: turn.id, message, steering: "accepted" }),
  } as unknown as CanonicalChatRouteService;
  const app = new Hono().route("/", createCanonicalChatRoutes({ service, getPrincipal: () => ({ userId: "owner", source: "jwt" }) }));
  const suffix = operation === "turn" ? "turns" : `runs/${run.id}/${operation === "queued-steer" ? "queued-turns/qturn_test/" : ""}steer`;
  const body = { clientRequestId: "req_compatibility",
    ...(operation === "steer" ? {} : { baseRevision: 1 }),
    ...(operation === "turn" ? {} : { expectedTurnId: turn.id }),
    ...(operation === "queued-steer" ? {} : { parts: [{ type: "text", text: "hello" }] }),
    ...(operation === "turn" ? { selection: run.selection, interactionMode: "default", permissionMode: "supervised" } : {}),
  };
  for (const version of ["1", "2"]) {
    const response = await app.request(`/api/chats/${chat.id}/${suffix}?messageVersion=${version}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    expect(response.status).toBe(operation === "turn" ? 202 : 200);
    const output = (await response.json()).message;
    if (version === "2") expect(output).toEqual(message);
    else expect(legacyDesktopMessage.safeParse(output).success).toBe(true);
  }
});

const oldChat = CanonicalChatSchema.omit({ titleVersion: true, activityAt: true, archivedAt: true }).strict();
it("keeps archived chats readable by released Desktop parsers", async () => {
  const archived = { ...detail, record: { chat: { ...detail.record.chat, lifecycle: "archived" as const, archivedAt: timestamp } } };
  const legacy = await app(archived).request("/api/chats/chat_test");
  expect(oldChat.safeParse((await legacy.json()).record.chat).success).toBe(true);
  const current = await app(archived).request("/api/chats/chat_test", { headers: { "x-matrix-chat-metadata": "1" } });
  expect((await current.json()).record.chat.archivedAt).toBe(timestamp);
});
it.each(["0", "1"])("negotiates chat title and activity metadata in HTTP and SSE (%s)", async (version) => {
  const headers = { "x-matrix-chat-metadata": version, "x-matrix-chat-protocol": "2", accept: "text/event-stream" };
  const response = await app().request("/api/chats/chat_test?messageVersion=2", { headers });
  const body = await response.json();
  expect(oldChat.safeParse(body.record.chat).success).toBe(version === "0");
  expect(body.record.chat.titleVersion).toBe(version === "1" ? 3 : undefined);
  const streamApp = new Hono();
  registerCanonicalChatEventHttpRoute({ app: streamApp, getPrincipal: () => ({ userId: "owner", source: "jwt" }),
    stream: { open: async ({ sink }) => {
      sink.send({ type: "chat.content", event: { cursor: 1, chatId: "chat_test", revision: 1, eventType: "chat.updated", createdAt: timestamp }, content: { record: detail.record } });
      return { onClose() {}, touch() {} };
    } }, setIntervalFn: vi.fn(() => 1), clearIntervalFn: vi.fn(),
  });
  const live = await streamApp.request("/api/chats/events?messageVersion=2&assistantTextVersion=1", { headers });
  const reader = live.body!.getReader();
  try {
    const text = new TextDecoder().decode((await reader.read()).value);
    const frame = JSON.parse(text.split("data: ")[1]!.trim());
    expect(oldChat.safeParse(frame.content.record.chat).success).toBe(version === "0");
    expect(frame.content.record.chat.titleVersion).toBe(version === "1" ? 3 : undefined);
    expect(detail.record.chat.titleVersion).toBe(3);
  } finally { await reader.cancel(); }
});

it.each([
  { query: "", source: "jwt", grounded: true, expected: false },
  { query: "&followUpSuggestions=1", source: "jwt", grounded: true, expected: true },
  { query: "&followUpSuggestions=1", source: "jwt", grounded: false, expected: false },
  { query: "&followUpSuggestions=1", source: "configured-container", grounded: true, expected: false },
] as const)("negotiates completed follow-up metadata for an interactive owner ($query, $source, grounded=$grounded)", async ({ query, source, grounded, expected }) => {
  const app = new Hono();
  const reply = { type: "text", text: "The preview is ready." } as const;
  const suggestion = { type: "follow_up_suggestion", text: "Check the preview." } as const;
  const storedSuggestion = grounded ? { ...suggestion, grounded: true } as const : suggestion;
  const message = CanonicalChatMessageSchema.parse({
    ...detail.messages[0], role: "assistant", turnId: "cturn_test", runId: "run_test",
    parts: [reply, storedSuggestion],
  });
  const content = { record: detail.record, messages: [message] };
  registerCanonicalChatEventHttpRoute({
    app, getPrincipal: () => ({ userId: "owner", source }),
    stream: { open: async ({ sink }) => {
      sink.send({ type: "chat.content", event: {
        chatId: "chat_test", cursor: 1, revision: 1, eventType: "run.completed", createdAt: timestamp,
      }, content });
      return { onClose() {}, touch() {} };
    } },
    setIntervalFn: () => 1, clearIntervalFn: vi.fn(),
  });
  const response = await app.request(`/api/chats/events?messageVersion=2&assistantTextVersion=1${query}`, {
    headers: { accept: "text/event-stream", "x-matrix-chat-protocol": "2" },
  });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  try {
    const body = new TextDecoder().decode((await reader.read()).value);
    const frame = JSON.parse(body.split("data: ")[1]!.trim());
    expect(frame.content.messages[0]?.parts).toEqual(expected ? [reply, suggestion] : [reply]);
    expect(message.parts).toEqual([reply, storedSuggestion]);
  } finally { await reader.cancel(); }
});

it("loads the Chat contract entry point under native Node without a TypeScript loader", async () => {
  // The Preview and host bundle launchers load raw TypeScript contracts with
  // Node resolution. Vitest itself would rewrite a missing relative .js file.
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", `
    const { ChatFollowUpSuggestionPartSchema } = await import("./packages/contracts/src/index.ts");
    console.log(ChatFollowUpSuggestionPartSchema.parse({ type: "follow_up_suggestion", text: "Check the preview." }).text);
  `], {
    cwd: resolve(import.meta.dirname, "../.."),
    env: { PATH: process.env.PATH ?? "" },
    timeout: 10_000,
  });
  expect(stdout.trim()).toBe("Check the preview.");
});

const reply = "The preview is ready.";
const draft = "验证预览。\n记录结果。";

function fixture() {
  const { snapshot } = createCanonicalChatFixture("completed");
  const run = snapshot.runs[0]!;
  const answer: CanonicalChatMessage = {
    id: "msg_answer", chatId: snapshot.chat.id, seq: 2, role: "assistant", state: "committed",
    turnId: run.turnId, runId: run.id, createdAt: run.updatedAt,
    parts: [{ type: "text", text: reply }, { type: "follow_up_suggestion", text: draft, grounded: true }],
  };
  const detail = {
    ...snapshot,
    record: { chat: snapshot.chat },
    messages: [...snapshot.messages, answer],
  } as CanonicalChatDetailResponse;
  return { detail, answer };
}

describe("Chat follow-up presentation", () => {
  it("uses the current committed recommendation and keeps it out of reply and copy text", () => {
    const { detail, answer } = fixture();
    const capable = projectChatMessageResponse(detail, "2", "1", "1", "1", "1", "1", "1");
    expect(projectCanonicalTranscript(capable).find(message => message.id === answer.id)).toMatchObject({
      content: reply, suggestedFollowUp: draft,
    });
    expect(canonicalChatPresentation(capable).at(-1)?.final).toMatchObject({
      markdown: reply, copyText: reply,
    });
  });

  it("withholds previously recorded ungrounded drafts from a capable client", () => {
    const { detail } = fixture();
    const legacySuggestion = {
      type: "follow_up_suggestion", text: "I ran the preview in iPhone 14 Safari.",
    } as const;
    detail.messages.at(-1)!.parts = [{ type: "text", text: reply }, legacySuggestion];
    const capable = projectChatMessageResponse(detail, "2", "1", "1", "1", "1", "1", "1");
    expect(capable.messages.at(-1)?.parts).toEqual([{ type: "text", text: reply }]);
  });

  it("sends only normal reply parts to a client without follow-up support", () => {
    const { detail, answer } = fixture();
    const legacy = projectChatMessageResponse(detail, "2", "1", "1", "1", "1", "1");
    expect(legacy.messages.at(-1)?.parts).toEqual([{ type: "text", text: reply }]);
    expect(buildTranscript(legacy).find(message => message.id === answer.id)?.text).toBe(reply);
    expect(projectCanonicalTranscript(legacy).some(message => message.suggestedFollowUp !== undefined)).toBe(false);
  });

  it("does not recycle a reply after the conversation advances", () => {
    const { detail, answer } = fixture();
    detail.messages.push({
      ...answer, id: "msg_next", seq: answer.seq + 1, role: "user", runId: undefined,
      parts: [{ type: "text", text: "I sent something else." }],
    });
    expect(projectCanonicalTranscript(detail).some(message => message.suggestedFollowUp !== undefined)).toBe(false);
  });

  it.each(["", "invalid JSON -->", "null", "x".repeat(2_200) + " -->", "{\n} -->"])(
    "rejects an incomplete or malformed trailer payload (%s)",
    payload => expect(decodeChatFollowUpTrailer(payload)).toBeUndefined(),
  );

  it("reads escaped JSON text in a well-formed selector", () => {
    const selector = { language: "zh-Hans", action: "next", topic: '杭州"西湖"' };
    expect(decodeChatFollowUpTrailer(` ${JSON.stringify(selector)} -->`)).toEqual(selector);
  });
});


const providerMessageId = "msg_provider_reply";
const earlierMessageId = "msg_earlier_reply";
const finalMarker = '<!-- matrix-chat-follow-up: {"language":"en","action":"next"} -->';

it("upgrades embedded preview drafts without losing the reply or replay cursor", async () => {
  const postgres = process.env.MATRIX_TEST_POSTGRES_URL ? await createRealCollaborationTestDatabase() : undefined;
  const repository = new ChatRepository(postgres?.dialect ?? (await createTestPGlite()).dialect);
  const { snapshot } = createCanonicalChatFixture("running");
  const { chat } = snapshot;
  const { executionRoot: _root, executionRootFingerprint: _fingerprint, startedAt: _started, ...run } = snapshot.runs[0]!;
  const owner = chat.ownerScope;
  try {
    await repository.bootstrap();
    await repository.create(owner, { id: chat.id, title: "Preview reply", clientRequestId: "req_create_preview" });
    await repository.admitTurn(owner, {
      chatId: chat.id, baseRevision: 0, message: snapshot.messages[0]!,
      turn: { ...snapshot.turns[0]!, status: "accepted" },
      run: { ...run, status: "accepted" },
    });
    await repository.markRunRunning(owner, { chatId: chat.id, runId: run.id, startedAt: timestamp });
    await repository.appendAssistantDelta(owner, {
      chatId: chat.id, runId: run.id, messageId: providerMessageId, delta: reply, createdAt: timestamp,
    });
    await repository.finishRun(owner, { chatId: chat.id, runId: run.id, outcome: "completed", completedAt: timestamp });
    const events = await repository.replayOutbox(owner, { afterCursor: 0, limit: 100 });
    const completion = events.find(event => event.eventType === "run.completed")!;
    const parts = [{ type: "text", text: reply }, { type: "follow_up_suggestion", text: draft }];
    await repository.kysely.updateTable("chat_messages").set({ parts: jsonb(parts) })
      .where("id", "=", providerMessageId).executeTakeFirstOrThrow();
    await repository.kysely.updateTable("chat_outbox").set({
      payload: sql`jsonb_set(payload, '{streamContent,messages,1,parts}', ${jsonb(parts)})`,
    }).where("cursor", "=", completion.cursor).executeTakeFirstOrThrow();
    await sql`ALTER TABLE chat_messages DROP COLUMN IF EXISTS follow_up_suggestion`.execute(repository.kysely);

    await repository.bootstrap();
    await repository.bootstrap(); // the same database may be opened again after upgrade
    const row = await repository.kysely.selectFrom("chat_messages").select(["parts", "follow_up_suggestion"])
      .where("id", "=", providerMessageId).executeTakeFirstOrThrow();
    expect(row).toEqual({ parts: [{ type: "text", text: reply }], follow_up_suggestion: null });
    const detail = await repository.getDetailPage(owner, chat.id, { limit: 20 });
    expect(detail?.messages.at(-1)?.parts).toEqual([{ type: "text", text: reply }]);
    const replay = await repository.replayOutbox(owner, { afterCursor: completion.cursor - 1, limit: 100 });
    expect(replay[0]).toMatchObject({ cursor: completion.cursor, eventType: "run.completed", payload: { runId: run.id } });
    expect(replay[0]?.payload).not.toHaveProperty("streamContent");
  } finally {
    if (postgres) await postgres.destroy();
    else await repository.kysely.destroy();
  }
});

it.each([
  {
    scenario: "a final trailer after Markdown hard-break spaces",
    live: ["Ready.  \n", "\n<!-- matrix-", finalMarker.slice("<!-- matrix-".length)],
    expected: "Ready.  ",
  },
  {
    scenario: "nonfinal metadata with whitespace across separate events",
    live: ["Ready.\n", `\n${finalMarker}\n`, " \t\n", "See the results."],
    expected: `Ready.\n${" ".repeat(finalMarker.length + 1)}\n \t\nSee the results.`,
  },
  {
    scenario: "an incomplete marker in the final message of a pending snapshot",
    earlier: "An example of an unfinished comment:\n<!-- matrix-chat-fol",
    live: ["Ready.  "],
    pending: "Ready.  \n\n<!-- matrix-chat-foll",
    recovered: `Ready.  \n\n${finalMarker}`,
    expected: "Ready.  ",
  },
  {
    scenario: "a literal marker following indentation on the same line",
    live: [" \t", finalMarker],
    expected: ` \t${finalMarker}`,
  },
  {
    scenario: "a legacy run with an ordinary pending newline",
    filtering: false,
    migrate: true,
    live: ["Ready.\n"],
    pending: "Ready.\n",
    expected: "Ready.\n",
  },
  {
    scenario: "a non-opted-in literal reserved-looking line",
    filtering: false,
    live: [`Ready.\n\n${finalMarker}`],
    expected: `Ready.\n\n${finalMarker}`,
  },
])("can recover after $scenario", async ({ live, earlier, pending, recovered, expected, filtering = true, migrate }) => {
  const repository = new ChatRepository((await createTestPGlite()).dialect);
  const { snapshot } = createCanonicalChatFixture("running");
  const { chat } = snapshot;
  const { executionRoot: _root, executionRootFingerprint: _fingerprint, startedAt: _started, ...run } = snapshot.runs[0]!;
  const owner = chat.ownerScope;
  try {
    await repository.bootstrap();
    if (migrate) await sql`ALTER TABLE chat_runs DROP COLUMN IF EXISTS follow_up_filtering`.execute(repository.kysely);
    await repository.create(owner, { id: chat.id, title: "Interrupted reply", clientRequestId: "req_recover_follow_up" });
    await repository.admitTurn(owner, {
      chatId: chat.id, baseRevision: 0, message: snapshot.messages[0]!,
      turn: { ...snapshot.turns[0]!, status: "accepted" },
      run: { ...run, status: "accepted" },
    });
    await repository.markRunRunning(owner, {
      chatId: chat.id, runId: run.id, startedAt: timestamp, ...(filtering ? { followUpFiltering: true } : {}),
    });
    await repository.updateAdapterState(owner, {
      chatId: chat.id, runId: run.id, driverKind: run.driverKind, instanceId: run.instanceId,
      schemaVersion: 1, state: { sessionId: "interrupted" },
    });

    if (migrate) await repository.bootstrap();
    // A repeated start must keep the projection the original dispatch chose.
    await repository.markRunRunning(owner, {
      chatId: chat.id, runId: run.id, startedAt: timestamp, ...(!filtering ? { followUpFiltering: true } : {}),
    });
    const providerEvents = (async function* () {
      if (earlier) yield { type: "assistant.delta" as const, messageId: earlierMessageId, delta: earlier };
      for (const delta of live) yield { type: "assistant.delta" as const, messageId: providerMessageId, delta };
    })();
    const events = filtering ? createChatFollowUpEventFilter([]).filter(providerEvents) : providerEvents;
    for await (const event of events) {
      if (event.type === "assistant.delta") {
        await repository.appendAssistantDelta(owner, {
          chatId: chat.id, runId: run.id, messageId: event.messageId!, delta: event.delta, createdAt: timestamp,
        });
      }
    }

    const persisted = await repository.exportChat(owner, chat.id);
    expect(persisted?.messages.at(-1)?.parts).toEqual([{ type: "text", text: expected }]);

    const recover = (outcome: "completed" | "pending", text: string) => recoverOrphanedRun({
      owner, run, repository, completedAt: timestamp, messageId: (_runId, providerId) => providerId!,
      adapter: {
        ...adapter(async function* () { throw new Error("Recovery must not start a turn"); }),
        recover: async () => ({
          outcome,
          messages: [
            ...(earlier ? [{ messageId: earlierMessageId, text: earlier }] : []),
            { messageId: providerMessageId, text },
          ],
        }),
      },
    });
    if (pending) {
      expect(await recover("pending", pending)).toBe("pending");
      const stored = await repository.exportChat(owner, chat.id);
      if (earlier) expect(stored?.messages.find(message => message.id === earlierMessageId)?.parts).toEqual([{ type: "text", text: earlier }]);
      expect(stored?.messages.at(-1)?.parts).toEqual([{ type: "text", text: expected }]);
    }

    expect(await recover("completed", recovered ?? live.join(""))).toBe(true);
    const stored = await repository.exportChat(owner, chat.id);
    expect(stored?.runs[0]?.status).toBe("completed");
    expect(stored?.messages.at(-1)?.parts).toEqual([{ type: "text", text: expected }]);
  } finally {
    await repository.kysely.destroy();
  }
});
