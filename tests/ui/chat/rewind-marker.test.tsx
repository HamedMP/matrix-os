// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "kysely";
import { RewindMarker } from "../../../packages/ui/src/chat/RewindMarker.js";
import { UNDO_EXPIRED, useChatBranching } from "../../../packages/ui/src/chat/use-chat-branching.js";
import { createWs5ChatClient } from "../../../packages/ui/src/chat/ws5-chat-client.js";
import { createWs5TestApp, seedChatMessages } from "../../gateway/ws5/ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let ids: string[];
const chatId = "chat_ui_rewind";
beforeEach(async () => {
  h = await createWs5TestApp();
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_ui_rewind", title: "Ship it" });
  ids = await seedChatMessages(h.fixture.db, chatId, 8);
});
afterEach(async () => { cleanup(); await h?.destroy(); });

const visible = async () => (await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE chat_id=${chatId} AND rewound_by IS NULL`.execute(h.fixture.db)).rows[0]?.count;

it("labels the marker and offers Undo", () => {
  const onUndo = vi.fn();
  render(<RewindMarker hiddenMessages={1} onUndo={onUndo} />);
  expect(screen.getByRole("status").textContent).toContain("Rewound 1 message");
  fireEvent.click(screen.getByText("Undo"));
  expect(onUndo).toHaveBeenCalledOnce();
  cleanup();
  render(<RewindMarker hiddenMessages={4} />);
  expect(screen.getByRole("status").textContent).toContain("Rewound 4 messages");
  expect(screen.queryByText("Undo")).toBeNull();
});

// Fault: the marker or its Undo is lost on reload, or Undo does not bring the messages back.
it("rewinds through the real routes, keeps Undo across a reload, and Undo restores the messages", async () => {
  const client = createWs5ChatClient(h.request);
  const changed = vi.fn();
  const first = renderHook(() => useChatBranching({ client, chatId, onTranscriptChanged: changed }));
  await waitFor(() => expect(first.result.current.rewind).toBeNull());
  await act(async () => { await first.result.current.rewindTo(ids[3]!); });
  expect(first.result.current.rewind).toMatchObject({ hiddenMessages: 4, throughMessageId: ids[3] });
  expect(changed).toHaveBeenCalledTimes(1);
  expect(await visible()).toBe("4");
  first.unmount();
  const reloaded = renderHook(() => useChatBranching({ client, chatId, onTranscriptChanged: changed }));
  await waitFor(() => expect(reloaded.result.current.rewind?.throughMessageId).toBe(ids[3]));
  await act(async () => { await reloaded.result.current.undoRewind(); });
  expect(reloaded.result.current.rewind).toBeNull();
  expect(await visible()).toBe("8");
});

// Fault: a failed Undo or a rewind during a run shows raw errors, or keeps a dead Undo on screen.
it("explains an expired Undo with allowlisted copy and asks before rewinding a running chat", async () => {
  // The seeded run has a placeholder capability snapshot the detail read rejects, so read the revision directly;
  // the rewind itself still goes through the real route, which decides "busy".
  const client = { ...createWs5ChatClient(h.request), revision: async () => (await h.chats.get(h.owner(), chatId))!.chat.revision };
  const { result } = renderHook(() => useChatBranching({ client, chatId }));
  await act(async () => { await result.current.rewindTo(ids[1]!); });
  const superseding = await client.rewind(chatId, {
    clientRequestId: "req_ui_rewind_superseding", baseRevision: await client.revision(chatId), throughMessageId: ids[0]!,
  });
  await client.undoRewind(chatId, superseding.rewind.id, superseding.rewind.revisionAfter);
  await act(async () => { await result.current.undoRewind(); });
  expect(result.current.rewind).toBeNull();
  expect(result.current.errorFor(ids[1]!)).toBe(UNDO_EXPIRED);
  await h.fixture.db.insertInto("chat_runs").values({
    id: "run_busy_x", chat_id: chatId, turn_id: `cturn_seed_${chatId.slice(5)}_1`, client_request_id: "req_run_busy", attempt: 1,
    driver_kind: "claude-code", instance_id: "inst_claude", selection: sql`'{"instanceId":"inst_claude","model":"claude-opus-5"}'::jsonb`,
    interaction_mode: "default", permission_mode: "supervised", status: "running", history_boundary_seq: 0,
    capability_snapshot: sql`'{}'::jsonb`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  } as never).execute();
  await act(async () => { await result.current.rewindTo(ids[0]!); });
  // A running reply is not an error: the hook asks first (covered in rewind-confirm.test.tsx).
  expect(result.current.pendingRewindConfirm).toEqual({ messageId: ids[0] });
  expect(result.current.errorFor(ids[0]!)).toBeNull();
});

// Fault: an expired Undo stays offered after the next send; a late Undo for chat A clears chat B's Undo.
it("rereads the rewind when the transcript changes and ignores a late Undo from another chat", async () => {
  const client = createWs5ChatClient(h.request);
  const hook = renderHook(({ key, id }) => useChatBranching({ client, chatId: id, transcriptKey: key }), { initialProps: { key: 8, id: chatId } });
  await act(async () => { await hook.result.current.rewindTo(ids[3]!); });
  expect(hook.result.current.rewind).not.toBeNull();
  const superseding = await client.rewind(chatId, {
    clientRequestId: "req_ui_rewind_superseding", baseRevision: await client.revision(chatId), throughMessageId: ids[0]!,
  });
  await client.undoRewind(chatId, superseding.rewind.id, superseding.rewind.revisionAfter);
  hook.rerender({ key: 9, id: chatId });
  await waitFor(() => expect(hook.result.current.rewind).toBeNull());
  hook.unmount();

  const other = "chat_ui_rewind_b";
  await h.chats.create(h.owner(), { id: other, clientRequestId: "req_ui_rewind_b", title: "Other" });
  const otherIds = await seedChatMessages(h.fixture.db, other, 4);
  await createWs5ChatClient(h.request).rewind(other, { clientRequestId: "req_rwd_other_one", baseRevision: (await h.chats.get(h.owner(), other))!.chat.revision, throughMessageId: otherIds[1]! });
  let release!: () => void;
  const slow = { ...client, undoRewind: async (...args: Parameters<typeof client.undoRewind>) => { await new Promise<void>((resolve) => { release = resolve; }); return client.undoRewind(...args); } };
  const first = renderHook(({ id }) => useChatBranching({ client: slow, chatId: id }), { initialProps: { id: chatId } });
  await act(async () => { await first.result.current.rewindTo(ids[1]!); });
  let pending!: Promise<void>;
  act(() => { pending = first.result.current.undoRewind(); });
  first.rerender({ id: other });
  await waitFor(() => expect(first.result.current.rewind?.throughMessageId).toBe(otherIds[1]));
  await act(async () => { release(); await pending; });
  expect(first.result.current.rewind?.throughMessageId).toBe(otherIds[1]);
});

// Fault (Codex P1-12): a rewind that committed but lost its response was retried with a new request id and reported
// a conflict instead of the committed rewind.
it("retries a lost rewind with the same request id and gets the committed rewind back", async () => {
  const real = createWs5ChatClient(h.request);
  const requestIds: string[] = [];
  let lose = true;
  const client = { ...real, rewind: async (...args: Parameters<typeof real.rewind>) => {
    requestIds.push(args[1].clientRequestId);
    const committed = await real.rewind(...args);
    if (lose) { lose = false; throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }
    return committed;
  } };
  const { result } = renderHook(() => useChatBranching({ client, chatId }));
  await act(async () => { await result.current.rewindTo(ids[3]!); });
  expect(result.current.rewind).toBeNull();
  await act(async () => { await result.current.rewindTo(ids[3]!); });
  expect(requestIds).toHaveLength(2);
  expect(requestIds[1]).toBe(requestIds[0]);
  expect(result.current.rewind).toMatchObject({ hiddenMessages: 4 });
});

// Fault: a timeout during Undo hides the marker although nothing changed on the server, so Undo cannot be retried.
it("keeps the Undo marker after a temporary Undo failure", async () => {
  const real = createWs5ChatClient(h.request);
  let fail = true;
  const client = { ...real, undoRewind: async (...args: Parameters<typeof real.undoRewind>) => { if (fail) { fail = false; throw Object.assign(new Error("timeout"), { status: 503 }); } return real.undoRewind(...args); } };
  const { result } = renderHook(() => useChatBranching({ client, chatId }));
  await act(async () => { await result.current.rewindTo(ids[3]!); });
  await act(async () => { await result.current.undoRewind(); });
  expect(result.current.rewind).not.toBeNull();
  await act(async () => { await result.current.undoRewind(); });
  expect(result.current.rewind).toBeNull();
  expect(await visible()).toBe("8");
});

// Fault (Greptile #4153): a rewind-state read that started before the rewind resolved after it with "no rewind" and
// cleared the fresh Undo marker.
it("keeps a fresh rewind's Undo when an older rewind read resolves after it", async () => {
  const real = createWs5ChatClient(h.request);
  let releaseRead!: () => void;
  const readStarted = new Promise<void>((resolve) => { releaseRead = resolve; });
  let firstRead = true;
  const client = { ...real, latestRewind: async (id: string) => {
    if (firstRead) { firstRead = false; const before = await real.latestRewind(id); await readStarted; return before; }
    return real.latestRewind(id);
  } };
  const { result } = renderHook(() => useChatBranching({ client, chatId }));
  await act(async () => { await result.current.rewindTo(ids[3]!); });
  expect(result.current.rewind).toMatchObject({ hiddenMessages: 4 });
  await act(async () => { releaseRead(); await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(result.current.rewind).toMatchObject({ hiddenMessages: 4 });
});
