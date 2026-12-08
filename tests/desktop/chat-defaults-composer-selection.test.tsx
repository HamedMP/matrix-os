// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChatDefaultsClient } from "@matrix-os/ui";
import { useCanonicalComposerSelection } from "@desktop/renderer/src/features/chat/use-canonical-composer-selection";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import type { ApiClient } from "@desktop/renderer/src/lib/api";
import { resetProviderPreferences } from "./provider-preferences-test-utils";
import { createWs5TestApp } from "../gateway/ws5/ws5-test-app.js";
import { ChatDefaultsRepository } from "../../packages/gateway/src/chat/chat-defaults-repository.js";
import { chatDefaultsCatalog, opusDefault, solDefault, sonnetDefault } from "../ui/chat/chat-defaults-fixtures.js";

vi.mock("@desktop/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
const reads = vi.fn();

beforeEach(async () => {
  h = await createWs5TestApp();
  reads.mockClear();
  // The Electron API client over the real WS-5 routes: Electron reads the owner's defaults from the gateway.
  const api = {
    get: (path: string) => { reads(path); return h.request(path, "GET"); },
    put: (path: string, body: unknown) => h.request(path, "PUT", body),
  } as unknown as ApiClient;
  useConnection.setState({ ...useConnection.getInitialState(), api }, true);
  // This device last chose Codex.
  resetProviderPreferences({ hydrated: true, lastComposerInstanceId: "codex_fixture",
    composerSelections: { codex_fixture: { model: "gpt-5.6-sol", options: [], permissionMode: "supervised" } } });
  window.operator = { invoke: vi.fn(async () => ({ ok: true })), on: vi.fn(() => () => undefined) };
});
afterEach(async () => {
  cleanup();
  await h?.destroy();
});

const owner = () => createChatDefaultsClient(h.request);
function draft(projectId: string | null, catalog = chatDefaultsCatalog()) {
  return renderHook(() => useCanonicalComposerSelection({ catalog, catalogReady: true, initializeImmediately: true, chatId: null, projectId }));
}

// Fault: Electron Desktop ignores the project's default and starts a project draft from this device's last choice.
it("starts a new project draft from the project's default", async () => {
  await owner().setProject("proj_a", 0, opusDefault);
  const { result } = draft("proj_a");
  await waitFor(() => expect(result.current.selection).toEqual({ instanceId: "claude_fixture", model: "claude-opus-5",
    options: [{ id: "effort", value: "high" }], interactionMode: "plan", permissionMode: "full_access" }));
  expect(reads).toHaveBeenCalledWith("/api/chat/defaults");
});

// Fault: the owner's New chats default set on another computer does not reach Electron's new Chats.
it("starts a new chat from the owner's New chats default instead of this device's last choice", async () => {
  await owner().setNewChat(0, sonnetDefault);
  const { result } = draft(null);
  await waitFor(() => expect(result.current.selection?.model).toBe("claude-sonnet-5"));
  expect(result.current.selection).toMatchObject({ instanceId: "claude_fixture", options: [{ id: "effort", value: "low" }] });
});

// Fault: a stored default the catalog cannot run is selected anyway, so the first send fails. (The route was valid when
// saved and its model was retired since; the gateway refuses new writes of it, so the row is seeded directly.)
it("skips a default that cannot run to this device's last choice", async () => {
  await new ChatDefaultsRepository(h.fixture.db as never).setNewChat({ type: "personal", ownerId: "user_ws5_owner" },
    { baseRevision: 0, selection: { ...opusDefault, model: "claude-retired" } });
  const { result } = draft(null);
  await waitFor(() => expect(reads).toHaveBeenCalled());
  await waitFor(() => expect(result.current.selection?.instanceId).toBe("codex_fixture"));
  expect(result.current.selection?.model).toBe("gpt-5.6-sol");
});

// Fault: defaults rebind an existing Chat to another harness or model.
it("keeps an existing chat's saved selection", async () => {
  await owner().setNewChat(0, opusDefault);
  const catalog = chatDefaultsCatalog();
  const { result } = renderHook(() => useCanonicalComposerSelection({ catalog, catalogReady: true,
    initializeImmediately: true, chatId: "chat_existing", projectId: "proj_a", currentSelection: solDefault }));
  await waitFor(() => expect(reads).toHaveBeenCalled());
  await waitFor(() => expect(result.current.selection?.instanceId).toBe("codex_fixture"));
  expect(result.current.selection?.model).toBe("gpt-5.6-sol");
});

// Fault: defaults arriving after the owner picked a model in this draft replace the pick.
it("keeps the owner's pick in the draft once made", async () => {
  await owner().setNewChat(0, opusDefault);
  const { result } = draft(null);
  await waitFor(() => expect(result.current.selection?.model).toBe("claude-opus-5"));
  act(() => result.current.onSelectionChange({ instanceId: "codex_fixture", model: "gpt-5.6-sol", options: [], interactionMode: "default", permissionMode: "supervised" }));
  expect(result.current.selection?.instanceId).toBe("codex_fixture");
});

const defaultReads = () => reads.mock.calls.filter(([path]) => path === "/api/chat/defaults").length;

// Fault: Settings saves a new default while Chat is open, and the untouched draft keeps the old record.
it("moves an untouched draft to a default Settings saves after the composer mounted", async () => {
  const { result } = draft(null);
  await waitFor(() => expect(defaultReads()).toBe(1));
  await waitFor(() => expect(result.current.selection?.instanceId).toBe("codex_fixture"));
  await owner().setNewChat(0, sonnetDefault);
  await waitFor(() => expect(result.current.selection?.model).toBe("claude-sonnet-5"));
  expect(result.current.selection?.instanceId).toBe("claude_fixture");
});

// Fault: a default saved on another device never reaches a new Chat started on this already-open window.
it("starts the next new chat from a default saved elsewhere while a chat was open", async () => {
  const catalog = chatDefaultsCatalog();
  const { result, rerender } = renderHook(({ chatId }: { chatId: string | null }) => useCanonicalComposerSelection({ catalog,
    catalogReady: true, initializeImmediately: true, chatId, projectId: null, currentSelection: chatId ? solDefault : undefined }),
  { initialProps: { chatId: "chat_existing" as string | null } });
  await waitFor(() => expect(defaultReads()).toBe(1));
  // Another device saves; nothing in this renderer is told.
  await h.request("/api/chat/defaults/new-chat", "PUT", { baseRevision: 0, selection: sonnetDefault });
  expect(result.current.selection?.instanceId).toBe("codex_fixture");
  rerender({ chatId: null });
  await waitFor(() => expect(result.current.selection?.model).toBe("claude-sonnet-5"));
  expect(defaultReads()).toBe(2);
});

// Fault: a default saved after the owner picked in this draft replaces the pick.
it("keeps the owner's draft pick when Settings saves a new default", async () => {
  const { result } = draft(null);
  await waitFor(() => expect(result.current.selection?.instanceId).toBe("codex_fixture"));
  act(() => result.current.onSelectionChange({ instanceId: "claude_fixture", model: "claude-opus-5", options: [{ id: "effort", value: "low" }],
    interactionMode: "default", permissionMode: "supervised" }));
  await owner().setNewChat(0, sonnetDefault);
  await waitFor(() => expect(defaultReads()).toBe(2));
  await act(async () => { await Promise.resolve(); });
  expect(result.current.selection).toMatchObject({ instanceId: "claude_fixture", model: "claude-opus-5" });
});

// Fault: a default saved while a Chat is open rebinds that Chat.
it("keeps an existing chat's selection when Settings saves a new default", async () => {
  const catalog = chatDefaultsCatalog();
  const { result } = renderHook(() => useCanonicalComposerSelection({ catalog, catalogReady: true,
    initializeImmediately: true, chatId: "chat_existing", projectId: "proj_a", currentSelection: solDefault }));
  await waitFor(() => expect(result.current.selection?.instanceId).toBe("codex_fixture"));
  await owner().setProject("proj_a", 0, opusDefault);
  await waitFor(() => expect(defaultReads()).toBe(2));
  await act(async () => { await Promise.resolve(); });
  expect(result.current.selection).toMatchObject({ instanceId: "codex_fixture", model: "gpt-5.6-sol" });
});
