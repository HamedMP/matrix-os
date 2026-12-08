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
