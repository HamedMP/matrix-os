import { mkdir, mkdtemp, open, realpath, lstat, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CanonicalChatMessagePart } from "@matrix-os/contracts";
import { prepareBotInputs } from "../../../packages/gateway/src/bots/admitted-input.js";
import { createBotInputHistoryReader } from "../../../packages/gateway/src/bots/historical-input.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import type { ChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { createCanonicalChatFixture } from "../../contracts/fixtures/canonical-chat.js";
import { createBotStateDatabase } from "./bot-state-support.js";

// Observe the real filesystem boundary; these spies still perform actual I/O.
vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open), realpath: vi.fn(fs.realpath), lstat: vi.fn(fs.lstat) };
});

const actor = { type: "personal" as const, ownerId: "user_preview_collaborator" };
const chatId = "chat_preview_inputs";
const route = { api: "openai-responses" as const, modelId: "gpt-6.1-sol", input: ["text", "image"] as ("text" | "image")[], contextWindow: 128000, maxOutputTokens: 8192 };
let home: string;
let repository: ChatRepository;
let destroy: () => Promise<void>;

beforeEach(async () => {
  const database = await createBotStateDatabase({ migrate: false, routineAuthority: false });
  destroy = database.destroy;
  repository = new ChatRepository(database.db as unknown as Kysely<ChatDatabase>);
  await repository.create(actor, { id: chatId, clientRequestId: "req_preview_inputs", title: "Preview inputs" });
  home = await mkdtemp(join(tmpdir(), "preview-input-history-"));
  await mkdir(join(home, "temporary/desktop-chat"), { recursive: true });
});
afterEach(async () => { await destroy(); await rm(home, { recursive: true, force: true }); });

async function admit(suffix: string, parts: CanonicalChatMessagePart[]) {
  const current = (await repository.get(actor, chatId))!;
  const { snapshot } = createCanonicalChatFixture("accepted");
  const turnId = `cturn_${suffix}`, runId = `run_${suffix}`, messageId = `msg_${suffix}`;
  const boundary = current.chat.messageCount;
  const { executionRoot: _root, executionRootFingerprint: _fingerprint, ...fixtureRun } = snapshot.runs[0]!;
  await repository.admitTurn(actor, {
    chatId, baseRevision: current.chat.revision,
    message: { ...snapshot.messages[0]!, id: messageId, chatId, seq: boundary + 1, actorId: actor.ownerId, turnId, parts },
    turn: { ...snapshot.turns[0]!, id: turnId, chatId, clientRequestId: `req_${suffix}`, baseMessageSeq: boundary, inputMessageId: messageId },
    run: { ...fixtureRun, id: runId, chatId, turnId, driverKind: "matrix_pi", instanceId: "matrix_pi_default",
      selection: { instanceId: "matrix_pi_default", model: route.modelId }, historyBoundarySeq: boundary },
  });
  return runId;
}

function prepare(runId: string, overrides: Partial<Parameters<typeof prepareBotInputs>[0]> = {}) {
  return prepareBotInputs({ homePath: home, expectedOwnerId: "user_host_owner", ownerId: actor.ownerId, chatId, runId,
    parts: [{ type: "text", text: "Continue this Chat" }], route, history: createBotInputHistoryReader(repository),
    signal: new AbortController().signal, assertActive: () => undefined, ...overrides });
}

function expectNoHomeRead() {
  for (const fn of [open, realpath, lstat]) {
    expect(vi.mocked(fn).mock.calls.filter(call => String(call[0]).startsWith(home))).toEqual([]);
  }
}

it.each(["file", "image"] as const)("keeps non-host %s history unavailable without reading host bytes", async kind => {
  const filename = kind === "image" ? "private.png" : "private.txt";
  const bytes = kind === "image"
    ? Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==", "base64")
    : Buffer.from("HOST_PRIVATE_INPUT_CANARY");
  await writeFile(join(home, "temporary/desktop-chat", filename), bytes);
  const part: CanonicalChatMessagePart = { type: "attachment_reference", attachmentId: "att_history", kind,
    label: filename, mimeType: kind === "image" ? "image/png" : "text/plain", ownerReference: `temporary/desktop-chat/${filename}` };
  const previous = await admit("previous", [{ type: "text", text: "Earlier upload" }, part]);
  await repository.finishRun(actor, { chatId, runId: previous, outcome: "completed", completedAt: new Date().toISOString() });
  const runId = await admit("current", [{ type: "text", text: "Continue this Chat" }]);
  const prepared = await prepare(runId);
  try {
    expect(prepared.imageCount).toBe(0);
    expect(prepared.fileAliases).toEqual([]);
    expect(prepared.prompt("Continue this Chat")).toContain(`history sequence 1, "${filename}": unavailable for this request.`);
    expect(prepared.prompt("Continue this Chat")).not.toContain("HOST_PRIVATE_INPUT_CANARY");
    expectNoHomeRead();
    await prepared.revalidate();
  } finally { prepared.dispose(); }
});

it("still denies a non-host current upload before any home read", async () => {
  const runId = await admit("current", [{ type: "text", text: "Read upload" }]);
  await expect(prepare(runId, { parts: [{ type: "attachment_reference", attachmentId: "att_current", kind: "file", label: "private",
    mimeType: "text/plain", ownerReference: "temporary/desktop-chat/private.txt" }] })).rejects.toMatchObject({ code: "stale_generation" });
  expectNoHomeRead();
});

it("keeps real repository owner, Chat and active-run validation on metadata-only input", async () => {
  const runId = await admit("current", [{ type: "text", text: "Hello" }]);
  await expect(prepare(runId, { ownerId: "user_foreign" })).rejects.toMatchObject({ code: "stale_generation" });
  await expect(prepare(runId, { chatId: "chat_other" })).rejects.toMatchObject({ code: "stale_generation" });
  await expect(prepare("run_other")).rejects.toMatchObject({ code: "stale_generation" });
  expectNoHomeRead();
});

it("revokes metadata-only inputs when the canonical run finishes or its boundary changes", async () => {
  const runId = await admit("current", [{ type: "text", text: "Hello" }]);
  const prepared = await prepare(runId);
  try {
    await repository.kysely.updateTable("chat_runs").set({ history_boundary_seq: 1 }).where("id", "=", runId).execute();
    await expect(prepared.revalidate()).rejects.toMatchObject({ code: "stale_generation" });
    await repository.kysely.updateTable("chat_runs").set({ history_boundary_seq: 0 }).where("id", "=", runId).execute();
    await repository.finishRun(actor, { chatId, runId, outcome: "completed", completedAt: new Date().toISOString() });
    await expect(prepared.revalidate()).rejects.toMatchObject({ code: "stale_generation" });
    expectNoHomeRead();
  } finally { prepared.dispose(); }
});
