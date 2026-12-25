import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { chatReadAction } from "@/lib/shared-chat-state";
import { useArchivedChats } from "@/lib/queries/use-archived-chats";
import { useCanonicalChatPages } from "@/lib/queries/use-canonical-chats";
import { useChatChanges } from "@/lib/queries/use-chat-changes";
import { useChatSearch } from "@/lib/queries/use-chat-search";
import { useProjectChats } from "@/lib/queries/use-project-chats";
import { mobileQueryKeys } from "@/lib/requests/query-keys";

import { PROJECT, chatComputer, chatRecord } from "./chat-computer-test-utils";
import { disposeTestQueryClient } from "./query-test-cleanup";

let mockToken: string | null = "session-token";

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => mockToken }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
jest.mock("@/lib/requests/computers", () => ({
  fetchActiveComputer: async () => ({ handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice" }),
}));

notifyManager.setNotifyFunction((notify) => { act(notify); });

let client: QueryClient;
let unmount: (() => void) | null = null;
let server: ReturnType<typeof chatComputer>;

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  mockToken = "session-token";
  server = chatComputer();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  unmount?.();
  unmount = null;
  await disposeTestQueryClient(client);
});

async function openLists() {
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const rendered = renderHook(() => ({
    chats: useCanonicalChatPages().chats,
    project: useProjectChats(PROJECT).chats,
    found: useChatSearch("plan").results,
    archived: useArchivedChats("").chats,
    ...useChatChanges(),
  }), { wrapper });
  unmount = rendered.unmount;
  await waitFor(() => expect(rendered.result.current.found).toHaveLength(3));
  await waitFor(() => expect(rendered.result.current.project).toHaveLength(3));
  const { result } = rendered;
  const ids = (list: "chats" | "project" | "found" | "archived") => result.current[list].map(({ chat }) => chat.id);
  const chat = (id: string) => result.current.chats.find((record) => record.chat.id === id)!;
  return { result, ids, chat };
}

function held() {
  let open!: () => void;
  server.gate = new Promise((resolve) => { open = resolve; });
  return async () => { await act(async () => { open(); await server.gate; }); };
}

const ALL = ["chat_c", "chat_b", "chat_a"];
const WITHOUT_B = ["chat_c", "chat_a"];

it("takes an archived chat out of every list before the server answers, and keeps it out after", async () => {
  const { result, ids, chat } = await openLists();
  const release = held();

  let done!: Promise<unknown>;
  act(() => { done = result.current.changeChat({ type: "archive", record: chat("chat_b") }); });

  await waitFor(() => expect(ids("chats")).toEqual(WITHOUT_B));
  expect(ids("project")).toEqual(WITHOUT_B);
  expect(ids("found")).toEqual(WITHOUT_B);
  expect(server.chats).toHaveLength(3);
  expect(server.chats[1]!.chat.lifecycle).toBe("active");

  await release();
  await act(async () => { await expect(done).resolves.toMatchObject({ ok: true }); });

  await waitFor(() => expect(ids("archived")).toEqual(["chat_b"]));
  expect(ids("chats")).toEqual(WITHOUT_B);
  expect(ids("project")).toEqual(WITHOUT_B);
  expect(ids("found")).toEqual(WITHOUT_B);
});

it.each([
  ["503", { status: 503 }, "unavailable"],
  ["a run that has started", { status: 409, code: "chat_busy" }, "busy"],
  ["no connection", { status: 0 }, "offline"],
])("puts the chat back where it was after %s, and says why", async (_name, refuse, reason) => {
  const { result, ids, chat } = await openLists();
  server.refuse = refuse;
  const release = held();
  let done!: Promise<unknown>;
  act(() => { done = result.current.changeChat({ type: "archive", record: chat("chat_b") }); });
  await waitFor(() => expect(ids("chats")).toEqual(WITHOUT_B));

  await release();
  await act(async () => { await expect(done).resolves.toMatchObject({ ok: false, error: { reason } }); });

  await waitFor(() => expect(ids("chats")).toEqual(ALL));
  expect(ids("project")).toEqual(ALL);
  expect(ids("found")).toEqual(ALL);
});

it("does not wait for a connection when the sign-in cannot be renewed", async () => {
  const { result, chat } = await openLists();
  mockToken = null;

  await act(async () => {
    await expect(result.current.changeChat({ type: "pin", record: chat("chat_b"), pinned: true }))
      .resolves.toMatchObject({ ok: false, error: { reason: "offline" } });
  });
  expect(server.changes).toEqual([]);
});

it("sends one request for a double tap, and still lets another chat change meanwhile", async () => {
  const { result, chat } = await openLists();
  const release = held();
  const record = chat("chat_b");
  let done!: Promise<unknown[]>;

  act(() => {
    done = Promise.all([
      result.current.changeChat({ type: "archive", record }),
      result.current.changeChat({ type: "archive", record }),
      result.current.changeChat({ type: "pin", record: chat("chat_a"), pinned: true }),
    ]);
  });
  await release();

  await act(async () => {
    await expect(done).resolves.toEqual([expect.objectContaining({ ok: true }), null, expect.objectContaining({ ok: true })]);
  });
  // Archiving first asks whose chat it is, so the other chat's change can arrive before it.
  expect([...server.changes].sort()).toEqual(["PATCH lifecycle chat_b", "PATCH user-state chat_a"]);
});

it("restores a chat to its place by activity", async () => {
  server.chats[1] = chatRecord("chat_b", 12, { lifecycle: "archived" });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, unmount: close } = renderHook(() => ({
    chats: useCanonicalChatPages().chats, archived: useArchivedChats("").chats, ...useChatChanges(),
  }), { wrapper });
  unmount = close;
  await waitFor(() => expect(result.current.archived).toHaveLength(1));
  await waitFor(() => expect(result.current.chats).toHaveLength(2));
  const release = held();

  act(() => { void result.current.changeChat({ type: "restore", record: result.current.archived[0]! }); });

  await waitFor(() => expect(result.current.chats.map(({ chat }) => chat.id)).toEqual(ALL));
  expect(result.current.archived).toHaveLength(0);
  await release();
  await waitFor(() => expect(server.chats[1]!.chat.lifecycle).toBe("active"));
  expect(result.current.chats.map(({ chat }) => chat.id)).toEqual(ALL);
});

it("does not say there are no archived chats from an answer older than the visit", async () => {
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  let shown: string[] = [];
  const visit = () => renderHook(() => {
    const { chats, isPending } = useArchivedChats("");
    shown.push(isPending ? "loading" : `${chats.length} chats`);
    return { chats, isPending };
  }, { wrapper });
  const first = visit();
  await waitFor(() => expect(first.result.current.isPending).toBe(false));
  expect(shown.at(-1)).toBe("0 chats");
  first.unmount();

  server.chats[1] = chatRecord("chat_b", 12, { lifecycle: "archived" });
  shown = [];
  const second = visit();
  unmount = second.unmount;
  await waitFor(() => expect(second.result.current.chats).toHaveLength(1));

  expect(shown).toContain("loading");
  expect(shown).not.toContain("0 chats");
});

it("shows a pin and an unread mark at once", async () => {
  const { result, chat } = await openLists();
  const release = held();

  act(() => {
    void result.current.changeChat({ type: "pin", record: chat("chat_b"), pinned: true });
    void result.current.changeChat({ type: "read", record: chat("chat_a"), request: chatReadAction(chat("chat_a")) });
  });

  await waitFor(() => expect(chat("chat_b").chat.userState?.pinned).toBe(true));
  expect(chat("chat_a").readState?.unread).toBe(true);
  await release();
  await waitFor(() => expect(server.chats[1]!.chat.userState?.pinned).toBe(true));
  expect(chat("chat_b").chat.userState?.pinned).toBe(true);
});

it("takes a chat that was deleted elsewhere out of the lists", async () => {
  const { result, ids, chat } = await openLists();
  const record = chat("chat_b");
  server.chats = server.chats.filter((entry) => entry.chat.id !== "chat_b");

  await act(async () => {
    await expect(result.current.changeChat({ type: "pin", record, pinned: true }))
      .resolves.toMatchObject({ ok: false, error: { reason: "not_found" } });
  });

  expect(ids("chats")).toEqual(WITHOUT_B);
});

it("gives the open chat its new name and the revision its next message has to name", async () => {
  const { result, chat } = await openLists();
  const detailKey = mobileQueryKeys.canonicalChatDetail("user_a", "alice:primary", "chat_b");
  const detail = { record: chat("chat_b"), messages: [], turns: [], runs: [], activities: [] } satisfies CanonicalChatDetailResponse;
  client.setQueryData(detailKey, detail);

  await act(async () => { await result.current.changeChat({ type: "rename", record: chat("chat_b"), title: "Lisbon" }); });

  const open = client.getQueryData<CanonicalChatDetailResponse>(detailKey)!;
  expect(open.record.chat).toMatchObject({ title: "Lisbon", revision: 2 });
  expect(chat("chat_b").chat.title).toBe("Lisbon");
});

it("does not take a revision for the open chat that skips messages it has not read", async () => {
  const { result, chat } = await openLists();
  const detailKey = mobileQueryKeys.canonicalChatDetail("user_a", "alice:primary", "chat_b");
  client.setQueryData(detailKey, { record: chat("chat_b"), messages: [], turns: [], runs: [], activities: [] });
  server.chats = server.chats.map((record) => (record.chat.id === "chat_b" ? chatRecord("chat_b", 12, { revision: 6 }) : record));

  await act(async () => { await result.current.changeChat({ type: "rename", record: chat("chat_b"), title: "Lisbon" }); });

  const open = client.getQueryData<CanonicalChatDetailResponse>(detailKey)!;
  expect(open.record.chat).toMatchObject({ title: "Lisbon", revision: 1 });
  expect(client.getQueryState(detailKey)?.isInvalidated).toBe(true);
});
