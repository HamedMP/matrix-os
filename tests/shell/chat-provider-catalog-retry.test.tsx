// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useChatProviderState } from "../../shell/src/components/chat-app-provider-setup";
import { chatDefaultsCatalog } from "../ui/chat/chat-defaults-fixtures.js";

vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => false }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

// Fault: the first catalog read fails (the gateway is restarting), nothing retries it, and the new Chat sits on
// "Choose model" with Send disabled until the window happens to regain focus.
it("retries a failed first catalog read so a new chat still gets a route", async () => {
  vi.useFakeTimers();
  let reads = 0;
  vi.stubGlobal("fetch", vi.fn(async () => {
    reads += 1;
    if (reads === 1) throw new TypeError("Failed to fetch");
    return Response.json(chatDefaultsCatalog());
  }));
  const { result } = renderHook(() => useChatProviderState(undefined, undefined, { scopeKey: "owner", projectId: null }));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(result.current.selected).toBeNull();
  expect(reads).toBe(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(reads).toBe(2);
  expect(result.current.selected).not.toBeNull();
  expect(result.current.selectionAvailable).toBe(true);
});

// Fault: an unreachable gateway is polled in a tight loop.
it("backs off between failed catalog reads", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
  vi.stubGlobal("fetch", fetcher);
  renderHook(() => useChatProviderState(undefined, undefined, { scopeKey: "owner", projectId: null }));
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(fetcher.mock.calls.length).toBeGreaterThan(1);
  expect(fetcher.mock.calls.length).toBeLessThanOrEqual(6);
});
