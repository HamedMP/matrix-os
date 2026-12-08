// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChatDefaultsClient } from "@matrix-os/ui";
import { useChatProviderState } from "../../shell/src/components/chat-app-provider-setup";
import { createWs5TestApp } from "../gateway/ws5/ws5-test-app.js";
import { ChatDefaultsRepository } from "../../packages/gateway/src/chat/chat-defaults-repository.js";
import { chatDefaultsCatalog, opusDefault, solDefault, sonnetDefault } from "../ui/chat/chat-defaults-fixtures.js";

vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => true }));

const STORAGE_KEY = "matrix:canonical-chat-provider-selection";
let h: Awaited<ReturnType<typeof createWs5TestApp>>;
const defaultReads = vi.fn();

beforeEach(async () => {
  h = await createWs5TestApp();
  defaultReads.mockClear();
  // This browser last chose Codex.
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ key: "codex_fixture:gpt-5.6-sol" }));
  // Same-origin gateway: the catalog, and the real WS-5 defaults routes. Web reads the owner's defaults from the gateway.
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith("/api/chat/defaults")) {
      defaultReads(url.pathname);
      return h.app.request(url.pathname, init);
    }
    return Response.json(chatDefaultsCatalog());
  }));
});
afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  await h?.destroy();
});

const owner = () => createChatDefaultsClient(h.request);
const draft = (projectId: string | null) => renderHook(() => useChatProviderState(undefined, undefined, { scopeKey: "owner", projectId }));

// Fault: Web ignores the project's default and starts a project draft from this browser's last choice.
it("starts a new project draft from the project's default", async () => {
  await owner().setProject("proj_a", 0, opusDefault);
  const { result } = draft("proj_a");
  await waitFor(() => expect(result.current.selected?.modelId).toBe("claude-opus-5"));
  expect(result.current.selected).toMatchObject({ instanceId: "claude_fixture", interactionMode: "plan", permissionMode: "full_access",
    selectedOptions: [{ id: "effort", value: "high" }] });
  expect(result.current.selectionAvailable).toBe(true);
  expect(defaultReads).toHaveBeenCalledWith("/api/chat/defaults");
});

// Fault: the owner's New chats default set on Electron Desktop does not reach Web's new Chats.
it("starts a new chat from the owner's New chats default instead of this browser's last choice", async () => {
  await owner().setNewChat(0, sonnetDefault);
  const { result } = draft(null);
  await waitFor(() => expect(result.current.selected?.modelId).toBe("claude-sonnet-5"));
  expect(result.current.selected?.selectedOptions).toEqual([{ id: "effort", value: "low" }]);
});

// Fault: a stored default the catalog cannot run is selected anyway, so the first send fails. (The route was valid when
// saved and its model was retired since; the gateway refuses new writes of it, so the row is seeded directly.)
it("skips a default that cannot run to this browser's last choice", async () => {
  await new ChatDefaultsRepository(h.fixture.db as never).setNewChat({ type: "personal", ownerId: "user_ws5_owner" },
    { baseRevision: 0, selection: { ...opusDefault, model: "claude-retired" } });
  const { result } = draft(null);
  await waitFor(() => expect(defaultReads).toHaveBeenCalled());
  await waitFor(() => expect(result.current.selected?.instanceId).toBe("codex_fixture"));
  expect(result.current.selected?.modelId).toBe("gpt-5.6-sol");
});

// Fault: defaults rebind an existing Chat to another harness or model.
it("keeps an existing chat's saved selection", async () => {
  await owner().setNewChat(0, opusDefault);
  const { result } = renderHook(() => useChatProviderState(solDefault, undefined, { chatId: "chat_existing", scopeKey: "owner", projectId: "proj_a" }));
  await waitFor(() => expect(defaultReads).toHaveBeenCalled());
  await waitFor(() => expect(result.current.selected?.instanceId).toBe("codex_fixture"));
});

// Fault: the owner default overrides the model the owner just picked in this draft.
it("keeps the owner's pick in the draft and stores it as this browser's last choice", async () => {
  await owner().setNewChat(0, opusDefault);
  const { result } = draft(null);
  await waitFor(() => expect(result.current.selected?.modelId).toBe("claude-opus-5"));
  const codex = result.current.choices.find(choice => choice.instanceId === "codex_fixture")!;
  act(() => result.current.select(codex));
  expect(result.current.selected?.instanceId).toBe("codex_fixture");
  expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!).key).toBe("codex_fixture:gpt-5.6-sol");
});

const reads = () => defaultReads.mock.calls.filter(([path]) => path === "/api/chat/defaults").length;

// Fault: Settings saves a new default while Chat is open, and the untouched draft keeps the old record.
it("moves an untouched draft to a default Settings saves after the composer mounted", async () => {
  const { result } = draft(null);
  await waitFor(() => expect(reads()).toBe(1));
  await waitFor(() => expect(result.current.selected?.instanceId).toBe("codex_fixture"));
  await owner().setNewChat(0, sonnetDefault);
  await waitFor(() => expect(result.current.selected?.modelId).toBe("claude-sonnet-5"));
  expect(result.current.selected?.instanceId).toBe("claude_fixture");
});

// Fault: a default saved on another device never reaches a new Chat started in this already-open tab.
it("starts the next new chat from a default saved elsewhere while a chat was open", async () => {
  const { result, rerender } = renderHook(({ chatId }: { chatId?: string }) => useChatProviderState(chatId ? solDefault : undefined,
    undefined, { chatId, scopeKey: "owner", projectId: null }), { initialProps: { chatId: "chat_existing" as string | undefined } });
  await waitFor(() => expect(reads()).toBe(1));
  await waitFor(() => expect(result.current.selected?.instanceId).toBe("codex_fixture"));
  // Another device saves; nothing in this tab is told.
  await h.request("/api/chat/defaults/new-chat", "PUT", { baseRevision: 0, selection: sonnetDefault });
  rerender({ chatId: undefined });
  await waitFor(() => expect(result.current.selected?.modelId).toBe("claude-sonnet-5"));
  expect(reads()).toBe(2);
});

// Fault: a default saved after the owner picked in this draft replaces the pick.
it("keeps the owner's draft pick when Settings saves a new default", async () => {
  const { result } = draft(null);
  await waitFor(() => expect(result.current.selected?.instanceId).toBe("codex_fixture"));
  const opus = result.current.choices.find(choice => choice.instanceId === "claude_fixture" && choice.modelId === "claude-opus-5")!;
  act(() => result.current.select(opus));
  await owner().setNewChat(0, sonnetDefault);
  await waitFor(() => expect(reads()).toBe(2));
  await act(async () => { await Promise.resolve(); });
  expect(result.current.selected).toMatchObject({ instanceId: "claude_fixture", modelId: "claude-opus-5" });
});

// Fault: a default saved while a Chat is open rebinds that Chat.
it("keeps an existing chat's selection when Settings saves a new default", async () => {
  const { result } = renderHook(() => useChatProviderState(solDefault, undefined, { chatId: "chat_existing", scopeKey: "owner", projectId: "proj_a" }));
  await waitFor(() => expect(result.current.selected?.instanceId).toBe("codex_fixture"));
  await owner().setProject("proj_a", 0, opusDefault);
  await waitFor(() => expect(reads()).toBe(2));
  await act(async () => { await Promise.resolve(); });
  expect(result.current.selected).toMatchObject({ instanceId: "codex_fixture", modelId: "gpt-5.6-sol" });
});
