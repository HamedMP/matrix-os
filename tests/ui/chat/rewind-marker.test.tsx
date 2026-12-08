// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "kysely";
import { RewindMarker } from "../../../packages/ui/src/chat/RewindMarker.js";
import { REWIND_BUSY, UNDO_EXPIRED, useChatBranching } from "../../../packages/ui/src/chat/use-chat-branching.js";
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
it("explains a run in progress and an expired Undo with allowlisted copy", async () => {
  // The seeded run has a placeholder capability snapshot the detail read rejects, so read the revision directly;
  // the rewind itself still goes through the real route, which decides "busy".
  const client = { ...createWs5ChatClient(h.request), revision: async () => (await h.chats.get(h.owner(), chatId))!.chat.revision };
  const { result } = renderHook(() => useChatBranching({ client, chatId }));
  await act(async () => { await result.current.rewindTo(ids[1]!); });
  await sql`UPDATE chats SET revision = revision + 1 WHERE id = ${chatId}`.execute(h.fixture.db);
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
  expect(result.current.errorFor(ids[0]!)).toBe(REWIND_BUSY);
});
