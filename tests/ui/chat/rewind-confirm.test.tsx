// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "kysely";
import { RewindConfirm } from "../../../packages/ui/src/chat/RewindMarker.js";
import { REWIND_BUSY, useChatBranching, ws5ErrorCode, ws5HttpStatus } from "../../../packages/ui/src/chat/use-chat-branching.js";
import { createApiClient } from "../../../desktop/src/renderer/src/lib/api.js";
import { webWs5Request } from "../../../shell/src/components/chat/web-ws5-chat-client.js";
import { createWs5ChatClient } from "../../../packages/ui/src/chat/ws5-chat-client.js";
import { createWs5TestApp, seedChatMessages } from "../../gateway/ws5/ws5-test-app.js";
import { AppError, classifyHttpStatus } from "../../../desktop/src/shared/app-error.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let ids: string[];
/** Whether the stand-in cancel path stops the run; the real cancel path is covered in the gateway suite. */
let runStops = true;
const chatId = "chat_ui_rewind_busy";
beforeEach(async () => {
  runStops = true;
  h = await createWs5TestApp("user_ws5_owner", {
    orchestrator: (chats) => ({
      cancelRun: async (_owner, chat, runId) => {
        if (runStops) await sql`UPDATE chat_runs SET status='aborted' WHERE id=${runId} AND chat_id=${chat}`.execute(chats.kysely);
        return undefined as never;
      },
    }),
  });
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_ui_rewind_busy", title: "Ship it" });
  ids = await seedChatMessages(h.fixture.db, chatId, 8);
  await h.fixture.db.insertInto("chat_runs").values({
    id: "run_busy_x", chat_id: chatId, turn_id: `cturn_seed_${chatId.slice(5)}_1`, client_request_id: "req_run_busy", attempt: 1,
    driver_kind: "claude-code", instance_id: "inst_claude", selection: sql`'{"instanceId":"inst_claude","model":"claude-opus-5"}'::jsonb`,
    interaction_mode: "default", permission_mode: "supervised", status: "running", history_boundary_seq: 0,
    capability_snapshot: sql`'{}'::jsonb`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  } as never).execute();
});
afterEach(async () => { cleanup(); await h?.destroy(); });

const visible = async () => (await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE chat_id=${chatId} AND rewound_by IS NULL`.execute(h.fixture.db)).rows[0]?.count;
const runStatus = async () => (await sql<{ status: string }>`SELECT status FROM chat_runs WHERE id='run_busy_x'`.execute(h.fixture.db)).rows[0]?.status;

/** The real client over the real routes, recording each rewind request it sends. */
function recordingClient(transport: "fixture" | "web" | "desktop" = "fixture") {
  const fetchFn = (url: string, init?: RequestInit) => h.app.request(url, init);
  const api = createApiClient({ baseUrl: "https://fixture.test", getRuntimeSlot: () => "primary", fetchFn });
  const request = transport === "web" ? webWs5Request(fetchFn as typeof fetch, "https://fixture.test")
    : transport === "desktop" ? (path: string, method: string, body?: unknown) => method === "GET" ? api.get(path) : api.post(path, body)
    : h.request;
  const real = createWs5ChatClient(request);
  const sent: Array<Parameters<typeof real.rewind>[1]> = [];
  // The seeded run has a placeholder capability snapshot the detail read rejects, so read the revision directly.
  const revision = vi.fn(async () => (await h.chats.get(h.owner(), chatId))!.chat.revision);
  const client = { ...real, revision,
    rewind: async (...args: Parameters<typeof real.rewind>) => { sent.push(args[1]); return real.rewind(...args); } };
  return { client, sent };
}

it("asks in plain words and offers both choices", () => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(<RewindConfirm onConfirm={onConfirm} onCancel={onCancel} />);
  expect(screen.getByRole("alert").textContent).toContain("A reply is still running. Stop it and rewind?");
  fireEvent.click(screen.getByRole("button", { name: "Stop and rewind" }));
  fireEvent.click(screen.getByRole("button", { name: "Keep running" }));
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(onCancel).toHaveBeenCalledOnce();
});

// Fault (Codex P1-6): rewinding during a run only says "stop the run first", or it stops the run without asking.
it("asks before stopping a running reply, and Keep running leaves the run alone", async () => {
  const { client, sent } = recordingClient();
  const { result } = renderHook(() => useChatBranching({ client, chatId }));
  await act(async () => { await result.current.rewindTo(ids[1]!); });
  expect(result.current.pendingRewindConfirm).toEqual({ messageId: ids[1] });
  expect(result.current.errorFor(ids[1]!)).toBeNull();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.cancelRunId).toBeUndefined();
  act(() => { result.current.cancelRewindConfirm(); });
  expect(result.current.pendingRewindConfirm).toBeNull();
  expect(sent).toHaveLength(1);
  expect(await runStatus()).toBe("running");
  expect(await visible()).toBe("8");
});

// Fault: the confirmed rewind uses a new request id (a lost response then conflicts), or never asks the server to stop.
it.each(["web", "desktop"] as const)("on Stop and rewind reuses the initial run, revision and request ID (%s)", async (transport) => {
  const { client, sent } = recordingClient(transport);
  const changed = vi.fn();
  const { result } = renderHook(() => useChatBranching({ client, chatId, onTranscriptChanged: changed }));
  await act(async () => { await result.current.rewindTo(ids[1]!); });
  await act(async () => { await result.current.confirmRewind(); });
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({
    cancelRunId: "run_busy_x", throughMessageId: ids[1], clientRequestId: sent[0]!.clientRequestId, baseRevision: sent[0]!.baseRevision,
  });
  expect(client.revision).toHaveBeenCalledOnce();
  expect(result.current.pendingRewindConfirm).toBeNull();
  expect(result.current.rewind).toMatchObject({ hiddenMessages: 6, throughMessageId: ids[1] });
  expect(changed).toHaveBeenCalledTimes(1);
  expect(await runStatus()).toBe("aborted");
  expect(await visible()).toBe("2");
});

// Fault: a run that would not stop loops the confirmation forever or shows a raw error.
it("says so with allowlisted copy when the run does not stop", async () => {
  runStops = false;
  const { client } = recordingClient();
  const { result } = renderHook(() => useChatBranching({ client, chatId }));
  await act(async () => { await result.current.rewindTo(ids[1]!); });
  await act(async () => { await result.current.confirmRewind(); });
  expect(result.current.pendingRewindConfirm).toBeNull();
  expect(result.current.errorFor(ids[1]!)).toBe(REWIND_BUSY);
  expect(await visible()).toBe("8");
});

// Fault (Codex P1-4, stack #4227): Electron's API client carries the gateway code in AppError.detail, so a busy chat
// showed the generic conflict and never offered "Stop and rewind".
it("asks before stopping the run when the Electron client reports the busy chat", async () => {
  const { client, sent } = recordingClient();
  // Shaped exactly as desktop/src/renderer/src/lib/api.ts throws for a non-OK response.
  const electron = { ...client, rewind: async (...args: Parameters<typeof client.rewind>) => {
    try { return await client.rewind(...args); } catch (cause: unknown) {
      const status = ws5HttpStatus(cause) ?? 500;
      throw new AppError(classifyHttpStatus(status), { detail: ws5ErrorCode(cause), httpStatus: status });
    }
  } };
  const { result } = renderHook(() => useChatBranching({ client: electron, chatId }));
  await act(async () => { await result.current.rewindTo(ids[1]!); });
  expect(result.current.pendingRewindConfirm).toEqual({ messageId: ids[1] });
  expect(result.current.errorFor(ids[1]!)).toBeNull();
  expect(sent).toHaveLength(1);
});
