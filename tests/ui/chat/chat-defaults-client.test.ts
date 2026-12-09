// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { createChatDefaultsClient } from "../../../packages/ui/src/chat/chat-defaults-client.js";
import { useChatDefaults } from "../../../packages/ui/src/chat/use-chat-defaults.js";
import { createWs5TestApp } from "../../gateway/ws5/ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
beforeEach(async () => { h = await createWs5TestApp(); });
afterEach(async () => {
  await h?.destroy();
  vi.restoreAllMocks();
});

const opus = { instanceId: "claude_default", model: "claude-opus-5", options: [{ id: "effort", value: "high" }],
  interactionMode: "plan", permissionMode: "supervised" };
const sol = { instanceId: "codex_default", model: "gpt-5.6-sol" };

// Fault: the client sends a body the real routes refuse, or drops the revision Settings needs for its next write.
it("reads, sets and clears owner and project defaults through the real routes", async () => {
  const client = createChatDefaultsClient(h.request);
  expect(await client.get()).toEqual({ revision: 0, newChat: null, projects: {} });
  expect(await client.setNewChat(0, opus)).toEqual({ revision: 1, newChat: opus, projects: {} });
  expect(await client.setProject("proj_a", 1, sol)).toEqual({ revision: 2, newChat: opus,
    projects: { proj_a: { selection: sol, source: "setting" } } });
  expect(await client.setProject("proj_a", 2, null)).toEqual({ revision: 3, newChat: opus, projects: {} });
  expect(await client.setNewChat(3, null)).toEqual({ revision: 4, newChat: null, projects: {} });
  expect(await client.get()).toEqual({ revision: 4, newChat: null, projects: {} });
});

// Fault: a write from a stale Settings view overwrites a newer default instead of surfacing the conflict.
it("surfaces a stale revision as the transport's 409 refusal", async () => {
  const client = createChatDefaultsClient(h.request);
  await client.setNewChat(0, sol);
  await expect(client.setNewChat(0, opus)).rejects.toMatchObject({ status: 409 });
  expect((await client.get()).newChat).toEqual(sol);
});

// Fault (WS-15 D61 R4): the SDK drops a guarded write's target, so the gateway writes without checking the computer.
it("sends a guarded write's target, and a gateway that cannot verify it writes nothing", async () => {
  const client = createChatDefaultsClient(h.request);
  const target = { ownerId: "user_ws5_owner", machineId: "machine_alpha", runtimeSlot: "primary" };
  await expect(client.setNewChat(0, sol, target)).rejects.toMatchObject({ status: 503 });
  await expect(client.setProject("proj_guard", 0, sol, target)).rejects.toMatchObject({ status: 503 });
  expect(await client.get()).toEqual({ revision: 0, newChat: null, projects: {} });
  await expect(client.setNewChat(0, sol, { ...target, extra: 1 } as never)).rejects.toThrow();
});

// Fault: a malformed project id or selection reaches the gateway, or a malformed reply reaches the composer.
it("validates input before sending and the reply before returning it", async () => {
  const request = vi.fn(async () => ({ revision: 1, newChat: { instanceId: "../x", model: "m" }, projects: {} }));
  const client = createChatDefaultsClient(request);
  await expect(client.setProject("../escape", 0, sol)).rejects.toThrow();
  await expect(client.setNewChat(-1, sol)).rejects.toThrow();
  await expect(client.setNewChat(0, { instanceId: "", model: "m" })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  await expect(client.get()).rejects.toThrow();
});

// Fault: the composer hook requests defaults while the feature is off, keeps another owner's defaults, or shows a
// raw server error.
it("loads defaults only while enabled, per scope, and fails closed to none", async () => {
  await createChatDefaultsClient(h.request).setNewChat(0, sol);
  const client = createChatDefaultsClient(h.request);
  const get = vi.spyOn(client, "get");
  const off = renderHook(() => useChatDefaults(client, false, "owner_a"));
  expect(off.result.current).toBeNull();
  expect(get).not.toHaveBeenCalled();
  off.unmount();

  const { result, rerender } = renderHook(({ scope }) => useChatDefaults(client, true, scope), { initialProps: { scope: "owner_a" } });
  await waitFor(() => expect(result.current?.newChat).toEqual(sol));
  h.actAs("user_other_owner");
  rerender({ scope: "owner_b" });
  expect(result.current).toBeNull();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current).toEqual({ revision: 0, newChat: null, projects: {} }));

  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const failing = { get: vi.fn(async () => { throw new Error("postgres password authentication failed at /srv/db"); }) };
  const failed = renderHook(() => useChatDefaults(failing, true, "owner_c"));
  await waitFor(() => expect(failing.get).toHaveBeenCalled());
  await waitFor(() => expect(warn).toHaveBeenCalled());
  expect(failed.result.current).toBeNull();
  expect(JSON.stringify(warn.mock.calls)).not.toContain("postgres");
});

// Fault: Settings saves a new default while a composer is mounted, and the composer keeps the old record.
it("refreshes every mounted composer after a write through any defaults client", async () => {
  const composer = createChatDefaultsClient(h.request);
  const { result, unmount } = renderHook(() => useChatDefaults(composer, true, "owner"));
  await waitFor(() => expect(result.current).toEqual({ revision: 0, newChat: null, projects: {} }));

  const settings = createChatDefaultsClient(h.request);
  await settings.setNewChat(0, sol);
  await waitFor(() => expect(result.current).toEqual({ revision: 1, newChat: sol, projects: {} }));
  await settings.setProject("proj_a", 1, opus);
  await waitFor(() => expect(result.current?.projects).toEqual({ proj_a: { selection: opus, source: "setting" } }));

  // An unmounted composer stops listening.
  unmount();
  const get = vi.spyOn(composer, "get");
  await settings.setNewChat(2, null);
  expect(get).not.toHaveBeenCalled();
});

// Fault: a default saved on another device never reaches a fresh draft on an already-mounted surface, or every render
// of the same draft (and every open conversation) re-reads the owner's record.
it("re-reads when a fresh draft starts, not for the same draft or a conversation", async () => {
  const client = createChatDefaultsClient(h.request);
  const get = vi.spyOn(client, "get");
  const { result, rerender } = renderHook(({ draftKey }: { draftKey: string | null }) => useChatDefaults(client, true, "owner", draftKey),
    { initialProps: { draftKey: "draft_1" as string | null } });
  await waitFor(() => expect(result.current?.revision).toBe(0));
  expect(get).toHaveBeenCalledTimes(1);

  // Another device saves; nothing in this window is told.
  await h.request("/api/chat/defaults/new-chat", "PUT", { baseRevision: 0, selection: sol });
  rerender({ draftKey: "draft_1" });
  rerender({ draftKey: null });
  await Promise.resolve();
  expect(get).toHaveBeenCalledTimes(1);
  expect(result.current?.revision).toBe(0);

  rerender({ draftKey: "draft_2" });
  await waitFor(() => expect(result.current).toEqual({ revision: 1, newChat: sol, projects: {} }));
  expect(get).toHaveBeenCalledTimes(2);

  // Leaving for a conversation and starting a new draft again counts as fresh, even under the same key.
  await h.request("/api/chat/defaults/new-chat", "PUT", { baseRevision: 1, selection: opus });
  rerender({ draftKey: null });
  rerender({ draftKey: "draft_2" });
  await waitFor(() => expect(result.current?.newChat).toEqual(opus));
  expect(get).toHaveBeenCalledTimes(3);
});

// Fault: refreshes pile up concurrent reads, an older reply overwrites a newer one, or a failed refresh blanks the
// defaults the composer already had.
it("serialises refreshes, ends on the newest record, and keeps the last record on failure", async () => {
  const records = [
    { revision: 1, newChat: sol, projects: {} },
    { revision: 2, newChat: opus, projects: {} },
  ];
  let release: (() => void) | undefined;
  const get = vi.fn()
    .mockImplementationOnce(async () => records[0])
    .mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(records[0]); }))
    .mockImplementationOnce(async () => records[1])
    .mockImplementationOnce(async () => { throw new Error("postgres connection refused at 10.0.0.5"); });
  const client = { get };
  const { result } = renderHook(() => useChatDefaults(client, true, "owner"));
  await waitFor(() => expect(result.current?.revision).toBe(1));

  const writer = createChatDefaultsClient(vi.fn(async () => records[1]));
  await writer.setNewChat(1, opus);
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  // Two more saves land while the read is in flight: one follow-up read covers both, and none starts concurrently.
  await writer.setNewChat(1, opus);
  await writer.setProject("proj_a", 1, sol);
  expect(get).toHaveBeenCalledTimes(2);
  release!();
  await waitFor(() => expect(result.current?.revision).toBe(2));
  expect(get).toHaveBeenCalledTimes(3);

  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await writer.setNewChat(2, sol);
  await waitFor(() => expect(warn).toHaveBeenCalled());
  expect(get).toHaveBeenCalledTimes(4);
  expect(result.current).toEqual(records[1]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("postgres");
});
