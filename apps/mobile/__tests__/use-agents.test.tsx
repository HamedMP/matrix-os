import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider, notifyManager, useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";

import { useAgents, useArchiveAgent, useEnsureAgentChat } from "../lib/queries/use-agents";
import { AgentRequestError, ensureAgentDirectChat } from "../lib/requests/bots";
import { useActiveGateway } from "../lib/queries/use-active-gateway";
import { useSavedAgentChat } from "../components/agents/use-saved-agent-chat";
import { mobileQueryKeys } from "../lib/requests/query-keys";
import { disposeTestQueryClient } from "./query-test-cleanup";

const mockFetchActiveComputer = jest.fn();
const mockFetchAgents = jest.fn();
const mockEnsureAgentDirectChat = jest.fn();
const mockArchiveAgent = jest.fn();
let mockSession: { isSignedIn: boolean; userId: string | null; token: string | null };

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: mockSession.isSignedIn,
    userId: mockSession.userId,
    getToken: mockGetToken,
  }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
jest.mock("@/lib/requests", () => ({
  mobileQueryKeys: jest.requireActual("@/lib/requests/query-keys").mobileQueryKeys,
  AgentRequestError: jest.requireActual("@/lib/requests/bots").AgentRequestError,
  fetchActiveComputer: (...args: unknown[]) => mockFetchActiveComputer(...args),
  fetchAgents: (...args: unknown[]) => mockFetchAgents(...args),
  ensureAgentDirectChat: (...args: unknown[]) => mockEnsureAgentDirectChat(...args),
  archiveAgent: (...args: unknown[]) => mockArchiveAgent(...args),
}));

const gatewayUrl = "https://app.matrix-os.com/vm/alice";
const mockGetToken = async () => mockSession.token;
/** A request got a getter that reads the account's current Clerk token, not a token read earlier. */
async function expectClerkGetter(getter: unknown) {
  expect(typeof getter).toBe("function");
  await expect((getter as () => Promise<string | null>)()).resolves.toBe(mockSession.token);
}
const inbox = { id: "bot_inbox001", name: "Inbox helper", revision: 3, archived: false };
const brief = { id: "bot_brief001", name: "Daily brief", revision: 1, archived: false };

notifyManager.setNotifyFunction((notify) => {
  act(notify);
});

const mounted: (() => void)[] = [];
const clients: QueryClient[] = [];

// A mutation keeps a timer until it is collected, long after its test. Left
// alone, those timers keep the test process from exiting.
function testQueryClient(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  return client;
}
const readChats = jest.fn();

function renderAgents() {
  const client = testQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(() => {
    // Stand-in for the chat list, which gains a chat when an agent's is created.
    const chats = useQuery({
      queryKey: mobileQueryKeys.canonicalChats("user_a", "alice:primary"),
      queryFn: () => readChats(),
    });
    return { list: useAgents(), ensure: useEnsureAgentChat(), archive: useArchiveAgent(), chats: chats.data };
  }, { wrapper });
  mounted.push(rendered.unmount);
  return rendered;
}

function mockWakeWithTokenExpiry(successBody: unknown) {
  const wakeBody = JSON.stringify({ runtimeState: "waking" });
  const fetchMock = jest.spyOn(global, "fetch");
  fetchMock.mockImplementationOnce(async () => {
    mockSession.token = "renewed-token";
    return {
      ok: false, status: 503,
      headers: { get: () => "1" },
      clone: () => ({ text: async () => wakeBody }),
    } as unknown as Response;
  });
  fetchMock.mockImplementation(async (_url, init) => {
    const renewed = (init?.headers as Record<string, string>).Authorization === "Bearer renewed-token";
    return { ok: renewed, status: renewed ? 200 : 401, json: async () => renewed ? successBody : {} } as Response;
  });
  return fetchMock;
}

/** The archive action alone, as on a screen that does not itself show the list. */
async function renderArchiveOnly() {
  const client = testQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(() => useArchiveAgent(), { wrapper });
  mounted.push(rendered.unmount);
  await waitFor(() => expect(client.getQueryData(mobileQueryKeys.activeComputer("user_a"))).toBeTruthy());
  return { ...rendered, client };
}

const names = (result: { current: { list: { agents: { name: string }[] } } }) =>
  result.current.list.agents.map((agent) => agent.name);

describe("agent hooks", () => {
  // What the server would list right now; every request below moves it.
  let serverAgents: typeof inbox[];

  beforeEach(() => {
    jest.resetAllMocks();
    mockSession = { isSignedIn: true, userId: "user_a", token: "session-token" };
    serverAgents = [inbox, brief];
    mockFetchActiveComputer.mockResolvedValue({ handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice" });
    mockFetchAgents.mockImplementation(async () => ({ enabled: true, agents: serverAgents }));
    readChats.mockResolvedValue("chats v1");
  });

  afterEach(async () => {
    while (mounted.length > 0) mounted.pop()!();
    await Promise.all(clients.splice(0).map(disposeTestQueryClient));
  });

  describe("useAgents", () => {
    it("lists the agents of the active computer", async () => {
      const { result } = renderAgents();

      expect(result.current.list.isPending).toBe(true);
      expect(result.current.list.agentsEnabled).toBeNull();
      await waitFor(() => expect(names(result)).toEqual(["Inbox helper", "Daily brief"]));
      expect(result.current.list.agentsEnabled).toBe(true);
      expect(result.current.list.isPending).toBe(false);
      expect(mockFetchAgents).toHaveBeenCalledWith(expect.any(Function), gatewayUrl);
    });

    it("says so when agents are switched off on this computer", async () => {
      mockFetchAgents.mockResolvedValue({ enabled: false, agents: [] });
      const { result } = renderAgents();

      await waitFor(() => expect(result.current.list.agentsEnabled).toBe(false));
      expect(result.current.list.agents).toEqual([]);
      expect(result.current.list.isError).toBe(false);
    });

    it("reads the list again when asked, as a screen does on focus", async () => {
      const { result } = renderAgents();
      await waitFor(() => expect(names(result)).toEqual(["Inbox helper", "Daily brief"]));
      serverAgents = [brief];

      await act(async () => {
        await result.current.list.refetch();
      });

      await waitFor(() => expect(names(result)).toEqual(["Daily brief"]));
    });

    it("reports a list that cannot be loaded", async () => {
      mockFetchAgents.mockRejectedValue(new Error("Agents unavailable. Try again."));
      const { result } = renderAgents();

      await waitFor(() => expect(result.current.list.isError).toBe(true));
      expect(result.current.list.agents).toEqual([]);
    });

    it("stays idle without a signed-in account", () => {
      mockSession = { isSignedIn: false, userId: null, token: null };
      const { result } = renderAgents();

      expect(result.current.list.isPending).toBe(false);
      expect(mockFetchAgents).not.toHaveBeenCalled();
    });
  });

  describe("useEnsureAgentChat", () => {
    it("returns the agent's chat and reads the chat list again, since the chat may be new", async () => {
      mockEnsureAgentDirectChat.mockResolvedValue("chat_inbox");
      const { result } = renderAgents();
      await waitFor(() => expect(result.current.chats).toBe("chats v1"));
      await waitFor(() => expect(names(result)).toHaveLength(2));
      readChats.mockResolvedValue("chats v2");

      await act(async () => {
        await expect(result.current.ensure.mutateAsync("bot_inbox001")).resolves.toBe("chat_inbox");
      });

      expect(mockEnsureAgentDirectChat).toHaveBeenCalledWith(expect.any(Function), gatewayUrl, "bot_inbox001");
      await expectClerkGetter(mockEnsureAgentDirectChat.mock.calls[0][0]);
      await waitFor(() => expect(result.current.chats).toBe("chats v2"));
    });

    it("reads the agents' chats again, so that a new one is not listed as the person's own", async () => {
      mockEnsureAgentDirectChat.mockResolvedValue("chat_inbox");
      const { result } = renderAgents();
      await waitFor(() => expect(names(result)).toHaveLength(2));
      const client = clients[clients.length - 1]!;
      const statusesKey = mobileQueryKeys.agentStatuses("user_a", "alice:primary", "bot_inbox001!");
      client.setQueryData(statusesKey, { bot_inbox001: { chatId: null } });

      await act(async () => { await result.current.ensure.mutateAsync("bot_inbox001"); });

      expect(client.getQueryState(statusesKey)?.isInvalidated).toBe(true);
    });

    it("passes on why a chat could not be opened", async () => {
      mockEnsureAgentDirectChat.mockRejectedValue(new AgentRequestError("not_found"));
      const { result } = renderAgents();
      await waitFor(() => expect(names(result)).toHaveLength(2));

      await act(async () => {
        await expect(result.current.ensure.mutateAsync("bot_inbox001")).rejects.toMatchObject({ reason: "not_found" });
      });
    });

    it("does not call the server when the session has no token", async () => {
      const { result } = renderAgents();
      await waitFor(() => expect(names(result)).toHaveLength(2));
      mockSession.token = null;

      await act(async () => {
        await expect(result.current.ensure.mutateAsync("bot_inbox001")).rejects.toMatchObject({ reason: "unavailable" });
      });

      expect(mockEnsureAgentDirectChat).not.toHaveBeenCalled();
    });

    it("renews the bearer before retrying a wake refusal to open the agent's chat", async () => {
      mockEnsureAgentDirectChat.mockImplementation(ensureAgentDirectChat);
      const { result } = renderAgents();
      await waitFor(() => expect(names(result)).toHaveLength(2));
      const fetchMock = mockWakeWithTokenExpiry({ chatId: "chat_inbox" });
      try {
        await act(async () => {
          await expect(result.current.ensure.mutateAsync(inbox.id)).resolves.toBe("chat_inbox");
        });
        const url = `${gatewayUrl}/api/chat-agents/${inbox.id}/direct-chat`;
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock).toHaveBeenNthCalledWith(1, url, expect.objectContaining({
          method: "POST", headers: expect.objectContaining({ Authorization: "Bearer session-token" }),
        }));
        expect(fetchMock).toHaveBeenNthCalledWith(2, url, expect.objectContaining({
          method: "POST", headers: expect.objectContaining({ Authorization: "Bearer renewed-token" }),
        }));
      } finally {
        fetchMock.mockRestore();
      }
    });
  });

  describe("useSavedAgentChat", () => {
    it("renews the bearer before retrying a wake refusal to read scheduled history", async () => {
      const client = testQueryClient();
      client.setQueryData(mobileQueryKeys.activeComputer("user_a"), {
        handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice",
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      const fetchMock = mockWakeWithTokenExpiry({ agentId: inbox.id });
      try {
        const target = { chatId: "chat_inbox", scope: "user_a:alice:primary" };
        const { result, unmount } = renderHook(() => useSavedAgentChat(inbox.id, target, useActiveGateway()), { wrapper });
        mounted.push(unmount);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 3_000 });
        const url = `${gatewayUrl}/api/chats/chat_inbox/bot`;
        expect(fetchMock).toHaveBeenNthCalledWith(1, url, expect.objectContaining({
          headers: { Authorization: "Bearer session-token" }, method: undefined,
        }));
        expect(fetchMock).toHaveBeenNthCalledWith(2, url, expect.objectContaining({
          headers: { Authorization: "Bearer renewed-token" }, method: undefined,
        }));
        await waitFor(() => expect(result.current).toMatchObject({ chatId: "chat_inbox", failed: false }));
      } finally {
        fetchMock.mockRestore();
      }
    });
  });

  describe("useArchiveAgent", () => {
    it("removes the agent from the list only once the server has archived it", async () => {
      let confirm!: (value: unknown) => void;
      mockArchiveAgent.mockReturnValue(new Promise((resolve) => { confirm = resolve; }));
      const { result } = renderAgents();
      await waitFor(() => expect(names(result)).toEqual(["Inbox helper", "Daily brief"]));

      let request!: Promise<unknown>;
      act(() => { request = result.current.archive.mutateAsync({ agentId: "bot_inbox001", baseRevision: 3 }); });
      await waitFor(() => expect(result.current.archive.isPending).toBe(true));
      expect(names(result)).toEqual(["Inbox helper", "Daily brief"]);

      await act(async () => {
        serverAgents = [brief];
        confirm({ ...inbox, revision: 4, archived: true });
        await request;
      });

      await waitFor(() => expect(names(result)).toEqual(["Daily brief"]));
      expect(mockArchiveAgent).toHaveBeenCalledWith(expect.any(Function), gatewayUrl, "bot_inbox001", 3);
      await expectClerkGetter(mockArchiveAgent.mock.calls[0][0]);
    });

    it("shows the agent gone before the list has been read again", async () => {
      mockArchiveAgent.mockResolvedValue({ ...inbox, revision: 4, archived: true });
      const { result } = renderAgents();
      await waitFor(() => expect(names(result)).toEqual(["Inbox helper", "Daily brief"]));
      // The re-read after the request never answers in this test.
      mockFetchAgents.mockReturnValue(new Promise(() => {}));

      await act(async () => {
        await result.current.archive.mutateAsync({ agentId: "bot_inbox001", baseRevision: 3 });
      });

      await waitFor(() => expect(names(result)).toEqual(["Daily brief"]));
      expect(result.current.list.agentsEnabled).toBe(true);
    });

    it("keeps the agent on a revision conflict and loads its current revision for the next try", async () => {
      mockArchiveAgent.mockRejectedValue(new AgentRequestError("conflict"));
      const { result } = renderAgents();
      await waitFor(() => expect(names(result)).toEqual(["Inbox helper", "Daily brief"]));
      // Someone renamed the agent elsewhere, which moved its revision on.
      serverAgents = [{ ...inbox, name: "Inbox triage", revision: 4 }, brief];

      await act(async () => {
        await expect(result.current.archive.mutateAsync({ agentId: "bot_inbox001", baseRevision: 3 }))
          .rejects.toMatchObject({ reason: "conflict" });
      });

      await waitFor(() => expect(names(result)).toEqual(["Inbox triage", "Daily brief"]));
      expect(result.current.list.agents[0]!.revision).toBe(4);
      await waitFor(() => expect(result.current.archive.error).toMatchObject({ reason: "conflict" }));
    });

    it("does not let a list read that was already in flight bring the agent back", async () => {
      let answerEarlierRead!: (value: unknown) => void;
      mockFetchAgents
        .mockResolvedValueOnce({ enabled: true, agents: [inbox, brief] })
        .mockReturnValueOnce(new Promise((resolve) => { answerEarlierRead = resolve; }));
      mockArchiveAgent.mockImplementation(async () => {
        serverAgents = [brief];
        return { ...inbox, revision: 4, archived: true };
      });
      const { result } = renderAgents();
      await waitFor(() => expect(names(result)).toEqual(["Inbox helper", "Daily brief"]));
      act(() => { void result.current.list.refetch(); });
      await waitFor(() => expect(mockFetchAgents).toHaveBeenCalledTimes(2));

      await act(async () => {
        await result.current.archive.mutateAsync({ agentId: "bot_inbox001", baseRevision: 3 });
      });
      await act(async () => {
        answerEarlierRead({ enabled: true, agents: [inbox, brief] });
      });

      await waitFor(() => expect(mockFetchAgents).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(names(result)).toEqual(["Daily brief"]));
    });

    it("does not let an earlier list read bring the agent back while no screen is showing the list", async () => {
      // With nothing showing the list, nothing reads it again after the request,
      // so an older read still in flight would otherwise have the last word.
      mockArchiveAgent.mockResolvedValue({ ...inbox, revision: 4, archived: true });
      const { result, client } = await renderArchiveOnly();
      const agentsKey = mobileQueryKeys.agents("user_a", "alice:primary");
      client.setQueryData(agentsKey, { enabled: true, agents: [inbox, brief] });
      let answerEarlierRead!: (value: unknown) => void;
      const earlierRead = client.fetchQuery({
        queryKey: agentsKey,
        queryFn: () => new Promise((resolve) => { answerEarlierRead = resolve; }),
      });
      await waitFor(() => expect(client.isFetching({ queryKey: agentsKey })).toBe(1));

      await act(async () => {
        await result.current.mutateAsync({ agentId: "bot_inbox001", baseRevision: 3 });
      });
      await act(async () => {
        answerEarlierRead({ enabled: true, agents: [inbox, brief] });
      });
      // The request cancels that read, which then settles with what the list
      // held before it. Were it to fail in any other way, it would reject here.
      await earlierRead;

      expect(client.getQueryData(agentsKey)).toEqual({ enabled: true, agents: [brief] });
      // Still due a fresh read the next time a screen shows the list.
      expect(client.getQueryState(agentsKey)?.isInvalidated).toBe(true);
    });
  });
});
