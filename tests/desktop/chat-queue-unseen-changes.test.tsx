// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useCanonicalChatRouteController } from "@desktop/renderer/src/features/chat/use-canonical-chat-route-controller";
import { AppError } from "@desktop/shared/app-error";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";
import { canonicalChatRecord, createCanonicalChatWorkspaceClient } from "./canonical-chat-workspace-test-utils";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const chatId = canonicalChatRecord.chat.id;
const text = (value: string) => [{ type: "text" as const, text: value }];
const queued = (id: string, position: number, value: string) => ({
  id, chatId, clientRequestId: `req_${id}`, position, parts: text(value),
  selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" },
  interactionMode: "default", permissionMode: "full_access",
  createdAt: "2026-09-10T00:00:00.000Z", updatedAt: "2026-09-10T00:00:00.000Z",
});

function detailAt(revision: number, queuedTurns: ReturnType<typeof queued>[]) {
  const { snapshot } = createCanonicalChatFixture("running");
  return {
    record: { ...canonicalChatRecord, chat: { ...canonicalChatRecord.chat, revision }, activeRun: snapshot.chat.activeRun },
    messages: snapshot.messages.map((message) => ({ ...message, chatId })),
    turns: snapshot.turns.map((turn) => ({ ...turn, chatId })),
    runs: snapshot.runs.map((run) => ({ ...run, chatId,
      capabilitySnapshot: { ...run.capabilitySnapshot, steering: "same_run" as const } })),
    activities: snapshot.activities.map((activity) => ({ ...activity, chatId })),
    queuedTurns,
  };
}

/**
 * The gateway accepts a change to one queued message although another device
 * edited a different one first. This desktop read revision 5; the phone's edit
 * of "shared" made 6, and this desktop's own change made the Chat newer still.
 */
async function openDesktopBehindPhone() {
  const client = createCanonicalChatWorkspaceClient();
  const shared = queued("qturn_shared", 1, "Text before the phone edit");
  const own = queued("qturn_own", 2, "Own message");
  let server = detailAt(5, [shared, own]);
  vi.mocked(client.getDetail).mockImplementation(async () => server);
  const phoneEdit = { ...shared, parts: text("Edited on the phone") };
  const accept = (revision: number, queuedTurns: ReturnType<typeof queued>[]) => { server = detailAt(revision, queuedTurns); };
  vi.mocked(client.cancelQueuedTurn).mockImplementation(async () => {
    accept(7, [phoneEdit]);
    return { queuedTurnId: own.id, queueDepth: 1, cancellation: "cancelled" };
  });
  vi.mocked(client.reorderQueuedTurns).mockImplementation(async () => {
    const queuedTurns = [{ ...own, position: 1 }, { ...phoneEdit, position: 2 }];
    accept(7, queuedTurns);
    return { queuedTurns };
  });
  vi.mocked(client.updateQueuedTurn).mockImplementation(async (_chatId, id, input) => {
    const queuedTurn = { ...(id === own.id ? own : phoneEdit), parts: text((input.parts[0] as { text: string }).text) };
    accept(7, id === own.id ? [phoneEdit, queuedTurn] : [queuedTurn, own]);
    return { queuedTurn };
  });
  vi.mocked(client.queueTurn).mockImplementation(async () => {
    const queuedTurn = queued("qturn_added", 3, "Added");
    accept(7, [phoneEdit, own, queuedTurn]);
    return { queuedTurn, queueDepth: 3 };
  });
  const steered = () => {
    const { snapshot } = createCanonicalChatFixture("running");
    accept(8, [phoneEdit]);
    return {
      runId: snapshot.chat.activeRun!.runId, turnId: snapshot.chat.activeRun!.turnId, steering: "accepted" as const,
      message: { ...snapshot.messages[0]!, id: "msg_steered", chatId, seq: 90, parts: text("Own message") },
    };
  };
  vi.mocked(client.steerQueuedTurn).mockImplementation(async () => steered());
  vi.mocked(client.steerRun).mockImplementation(async () => steered());
  const { result } = renderHook(() => useCanonicalChatRouteController({
    client, projectId: null, active: true, initialChatId: chatId, autoSelectFirst: false,
  }));
  await waitFor(() => expect(result.current.detail?.record.chat.revision).toBe(5));
  const change = {
    delete: () => result.current.cancelQueuedTurn(own.id),
    move: () => result.current.reorderQueuedTurns([own.id, shared.id]),
    edit: () => result.current.updateQueuedTurn(own.id, text("Own message, edited")),
    add: () => result.current.queueTurn({
      parts: text("Added"), selection: own.selection, interactionMode: "default", permissionMode: "full_access",
    }),
    "steer a queued message": () => result.current.steerQueuedTurn(own.id),
    steer: () => result.current.steerActiveRun(text("Own message")),
  };
  const sharedText = () => result.current.detail?.queuedTurns?.find((turn) => turn.id === shared.id)?.parts;
  return { client, result, shared, change, sharedText };
}

it.each(["delete", "move", "edit"] as const)("shows another device's edit after this desktop's own %s", async (kind) => {
  const { client, result, shared, change, sharedText } = await openDesktopBehindPhone();

  await act(async () => { expect(await change[kind]()).toBeTruthy(); });

  expect(sharedText()).toEqual(text("Edited on the phone"));
  // Having read that edit, this desktop may replace it at the first try.
  await act(async () => { await result.current.updateQueuedTurn(shared.id, text("Newer text")); });
  expect(client.updateQueuedTurn).toHaveBeenLastCalledWith(chatId, shared.id, expect.objectContaining({ baseRevision: 7 }));
  expect(result.current.error).toBeNull();
});

it.each(["delete", "move", "edit", "add", "steer a queued message", "steer"] as const)(
  "does not claim to have seen another device's edit after its own %s when the Chat cannot be read again",
  async (kind) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { client, result, shared, change } = await openDesktopBehindPhone();
    vi.mocked(client.getDetail).mockRejectedValue(new AppError("offline"));

    await act(async () => { expect(await change[kind]()).toBeTruthy(); });
    expect(result.current.error).toBeNull();
    await act(async () => { await result.current.updateQueuedTurn(shared.id, text("Newer text")); });

    // The gateway refuses this base, so the phone's edit is not lost.
    expect(client.updateQueuedTurn).toHaveBeenLastCalledWith(chatId, shared.id, expect.objectContaining({ baseRevision: 5 }));
  },
);

it("does not read the previous Chat again when the user switched while a queue change was saved", async () => {
  const { client, result, change } = await openDesktopBehindPhone();
  const saved = vi.mocked(client.cancelQueuedTurn).getMockImplementation()!;
  let finish!: () => void;
  vi.mocked(client.cancelQueuedTurn).mockImplementation(async (...args) => {
    await new Promise<void>((resolve) => { finish = resolve; });
    return saved(...args);
  });
  const other = { ...detailAt(1, []), record: { ...canonicalChatRecord, chat: { ...canonicalChatRecord.chat, id: "chat_other", revision: 1 } } };
  const previous = vi.mocked(client.getDetail).getMockImplementation()!;
  vi.mocked(client.getDetail).mockImplementation(async (id, ...rest) => id === "chat_other" ? other : previous(id, ...rest));

  let request!: Promise<unknown>;
  act(() => { request = change.delete(); });
  act(() => result.current.selectChat("chat_other"));
  await waitFor(() => expect(result.current.detail?.record.chat.id).toBe("chat_other"));
  await act(async () => { finish(); await request; });

  expect(result.current.detail?.record.chat.id).toBe("chat_other");
});
