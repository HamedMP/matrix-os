// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  api: { get: vi.fn(), baseUrl: "https://gateway-stage.example.com" },
  userId: "synthetic-owner",
  authGeneration: 2,
  platformHost: "https://messaging-stage.example.com",
  runtimeSlot: "review",
}));
const owner = vi.hoisted(() => ({ listeners: new Set<(frame: unknown) => void>(), epoch: 1 }));
const ownerSubscribe = (listener: (frame: unknown) => void) => {
  owner.listeners.add(listener);
  return () => owner.listeners.delete(listener);
};
vi.mock("../../desktop/src/renderer/src/stores/connection", () => ({ useConnection: (select: (value: typeof state) => unknown) => select(state) }));
vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../desktop/src/renderer/src/lib/kernel-wiring", () => ({
  getKernelSocket: () => ({ subscribe: ownerSubscribe, state: "connected", onStateChange: () => () => {} }),
}));
vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ subscribe: ownerSubscribe, connected: true, connectionEpoch: owner.epoch }) }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "synthetic-owner", sessionId: "synthetic-session", getToken: async () => "synthetic-token" }) }));
vi.mock("@/lib/self-host-mode", () => ({ isSelfHostedRuntime: () => false }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  owner.listeners.clear();
});

const notEnabled = { availability: "not_enabled", networks: [] };
const ready = { availability: "ready", networks: [{ network: "whatsapp", accounts: [] }] };

function gatewayFetch() {
  let statusReads = 0;
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes("/api/whatsapp/settings")) return Response.json({ connected: false, admission: "public" });
    if (url.includes("/api/messages/bridge/status")) {
      statusReads += 1;
      return Response.json(statusReads === 1 ? notEnabled : ready);
    }
    return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

async function expectSharedPanelWithLiveUpdates() {
  expect(await screen.findByText("Not available yet")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Your chat apps" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "WhatsApp" })).toBeTruthy();
  expect(owner.listeners.size).toBeGreaterThan(0);
  act(() => {
    for (const listener of owner.listeners) listener({ type: "messages:changed", scope: "accounts", updatedAt: "2026-11-22T10:00:00.000Z" });
  });
  expect(await screen.findByRole("button", { name: "Connect WhatsApp" })).toBeTruthy();
}

it("Web Desktop and Web Canvas Settings mount Your chat apps with bearer auth and the owner socket", async () => {
  const fetcher = gatewayFetch();
  const { MessagingSection } = await import("../../shell/src/components/settings/sections/MessagingSection");
  render(<MessagingSection />);
  await expectSharedPanelWithLiveUpdates();
  const [, init] = fetcher.mock.calls.find(([url]) => url === `${window.location.origin}/api/messages/bridge/status`)!;
  expect(new Headers((init as RequestInit).headers).get("authorization")).toBe("Bearer synthetic-token");
  expect((init as RequestInit).redirect).toBe("error");
  expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
});

it("Web Desktop and Web Canvas under /vm/<handle> send Your chat apps requests to that computer", async () => {
  const fetcher = gatewayFetch();
  window.history.pushState({}, "", "/vm/alice/?runtime=review");
  try {
    const { MessagingSection } = await import("../../shell/src/components/settings/sections/MessagingSection");
    render(<MessagingSection />);
    expect(await screen.findByText("Not available yet")).toBeTruthy();
    const bridgeUrls = fetcher.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/api/messages/"));
    expect(bridgeUrls.length).toBeGreaterThan(0);
    expect(bridgeUrls.every((url) => url.startsWith(`${window.location.origin}/vm/alice/~runtime/review/api/messages/`))).toBe(true);
  } finally {
    window.history.pushState({}, "", "/");
  }
});

it("Web Desktop and Web Canvas at /?runtime=<slot> send every Your chat apps request to that computer", async () => {
  const fetcher = gatewayFetch();
  window.history.pushState({}, "", "/?runtime=review");
  try {
    const { MessagingSection } = await import("../../shell/src/components/settings/sections/MessagingSection");
    render(<MessagingSection />);
    expect(await screen.findByText("Not available yet")).toBeTruthy();
    const bridgeUrls = fetcher.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/api/messages/"));
    expect(bridgeUrls.length).toBeGreaterThan(0);
    for (const url of bridgeUrls) {
      const parsed = new URL(url);
      expect(parsed.pathname.startsWith("/api/messages/")).toBe(true);
      expect(parsed.searchParams.getAll("runtime")).toEqual(["review"]);
    }
  } finally {
    window.history.pushState({}, "", "/");
  }
});

it("Web Desktop and Web Canvas at /?runtime=<slot> show the error state once that computer is removed", async () => {
  // The platform's answer when the named computer is gone (tests/platform/explicit-runtime-query-routing.test.ts).
  const fetcher = vi.fn(async () => Response.json({ error: "Matrix computer unavailable", code: "machine_unavailable" }, { status: 410 }));
  vi.stubGlobal("fetch", fetcher);
  window.history.pushState({}, "", "/?runtime=review");
  try {
    const { MessagingSection } = await import("../../shell/src/components/settings/sections/MessagingSection");
    render(<MessagingSection />);
    expect(await screen.findByText("Something went wrong. Try again.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect WhatsApp" })).toBeNull();
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("/api/messages/bridge/status?runtime=review"))).toBe(true);
  } finally {
    window.history.pushState({}, "", "/");
  }
});

it("Web Desktop and Web Canvas at /?runtime=<slot> keep polling instead of trusting the primary computer's socket", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const fetcher = gatewayFetch();
  window.history.pushState({}, "", "/?runtime=review");
  try {
    const { MessagingSection } = await import("../../shell/src/components/settings/sections/MessagingSection");
    render(<MessagingSection />);
    expect(await screen.findByText("Not available yet")).toBeTruthy();
    expect(owner.listeners.size).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(await screen.findByRole("button", { name: "Connect WhatsApp" })).toBeTruthy();
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/api/messages/bridge/status"))).toHaveLength(2);
  } finally {
    vi.useRealTimers();
    window.history.pushState({}, "", "/");
  }
});

it("Web Desktop and Web Canvas refetch Your chat apps for the newly selected runtime", async () => {
  const fetcher = gatewayFetch();
  window.history.pushState({}, "", "/?runtime=review");
  try {
    const { MessagingSection } = await import("../../shell/src/components/settings/sections/MessagingSection");
    const view = render(<MessagingSection />);
    expect(await screen.findByText("Not available yet")).toBeTruthy();
    window.history.pushState({}, "", "/?runtime=staging");
    view.rerender(<MessagingSection />);
    await waitFor(() => {
      const statusUrls = fetcher.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/api/messages/bridge/status"));
      expect(statusUrls.some((url) => new URL(url).searchParams.get("runtime") === "staging")).toBe(true);
    });
  } finally {
    window.history.pushState({}, "", "/");
  }
});

it("Electron Desktop Settings mount Your chat apps against the selected runtime and the kernel socket", async () => {
  const fetcher = gatewayFetch();
  const { default: MessagingSection } = await import("../../desktop/src/renderer/src/features/settings/sections/MessagingSection");
  render(<MessagingSection />);
  await expectSharedPanelWithLiveUpdates();
  await waitFor(() =>
    expect(fetcher.mock.calls.map(([url]) => url)).toContain("https://gateway-stage.example.com/api/messages/bridge/status?runtime=review"),
  );
});

it("Electron Desktop cancels a queued Your chat apps request once the trusted core switches computers", async () => {
  const { installHeaderInjection } = await import("../../desktop/src/main/auth/header-injection");
  let current = { authGeneration: state.authGeneration, runtimeSlot: state.runtimeSlot };
  type Listener = (details: { url: string; requestHeaders: Record<string, string> }, callback: (decision: { requestHeaders: Record<string, string>; cancel?: boolean }) => void) => void;
  let listener!: Listener;
  installHeaderInjection(
    { webRequest: { onBeforeSendHeaders: (value: Listener) => { listener = value; }, onHeadersReceived: () => {} } },
    () => `fixture-owner-${current.authGeneration}`,
    () => state.api.baseUrl,
    "null",
    () => current,
  );
  const forwarded: Array<{ url: string; authorization?: string }> = [];
  const canceled: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    let decision!: { requestHeaders: Record<string, string>; cancel?: boolean };
    listener({ url, requestHeaders: Object.fromEntries(new Headers(init?.headers)) }, (result) => { decision = result; });
    if (decision.cancel) {
      canceled.push(url);
      throw new DOMException("Canceled", "AbortError");
    }
    forwarded.push({ url, authorization: decision.requestHeaders.authorization ?? decision.requestHeaders.Authorization });
    return Response.json(url.includes("/api/messages/bridge/status") ? ready : { items: [] });
  }));
  const { default: MessagingSection } = await import("../../desktop/src/renderer/src/features/settings/sections/MessagingSection");
  render(<MessagingSection />);
  expect(await screen.findByRole("button", { name: "Connect WhatsApp" })).toBeTruthy();
  expect(forwarded.find(({ url }) => url.includes("/api/messages/bridge/status"))?.authorization).toBe("Bearer fixture-owner-2");

  // The trusted core switched to another computer before this view re-rendered with the new session.
  current = { authGeneration: 3, runtimeSlot: "other" };
  const before = forwarded.length;
  act(() => {
    for (const listen of owner.listeners) listen({ type: "messages:changed", scope: "accounts", updatedAt: "2026-11-22T10:00:00.000Z" });
  });
  await waitFor(() => expect(canceled.some((url) => url.includes("/api/messages/bridge/status"))).toBe(true));
  expect(forwarded.slice(before).filter(({ url }) => url.includes("/api/messages/"))).toEqual([]);
});

function statusReads(fetcher: ReturnType<typeof gatewayFetch>) {
  return fetcher.mock.calls.filter(([url]) => String(url).includes("/api/messages/bridge/status")).length;
}

it("Web Desktop and Web Canvas refresh Your chat apps after the owner socket reopens", async () => {
  const fetcher = gatewayFetch();
  const { MessagingSection } = await import("../../shell/src/components/settings/sections/MessagingSection");
  const view = render(<MessagingSection />);
  expect(await screen.findByText("Not available yet")).toBeTruthy();
  const before = statusReads(fetcher);
  owner.epoch += 1;
  view.rerender(<MessagingSection />);
  await waitFor(() => expect(statusReads(fetcher)).toBe(before + 1));
});

it("Electron Desktop refreshes Your chat apps after the kernel socket reconnects", async () => {
  const fetcher = gatewayFetch();
  const { default: MessagingSection } = await import("../../desktop/src/renderer/src/features/settings/sections/MessagingSection");
  render(<MessagingSection />);
  expect(await screen.findByText("Not available yet")).toBeTruthy();
  const before = statusReads(fetcher);
  act(() => { window.dispatchEvent(new Event("matrix:runtime-reconnected")); });
  await waitFor(() => expect(statusReads(fetcher)).toBe(before + 1));
});
