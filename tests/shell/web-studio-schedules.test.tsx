// @vitest-environment jsdom
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { registerStudioBuiltins, studioHost } from "@matrix-os/ui/studio";
import { CommandPalette } from "@/components/CommandPalette";
import { registerSchedulesWebStudio } from "@/components/schedules/schedules-studio";
import { WebViewHost } from "@/components/studio/WebViewHost";
import { resetWindowManagerLayoutPersistenceForTests, useWindowManager } from "@/hooks/useWindowManager";
import type { ChatState } from "@/hooks/useChatState";
import { getGatewayUrl } from "@/lib/gateway";
import { useDesktopMode } from "@/stores/desktop-mode";
import { useWebStudioView } from "@/stores/studio/studio-shell";

const clerk = vi.hoisted(() => ({
  user: { id: "alice-user" },
  session: { id: "alice-session", getToken: async () => "test-owner-bearer" },
}));
vi.mock("@clerk/nextjs", () => ({
  useClerk: () => clerk,
  useAuth: () => ({ userId: clerk.user.id }),
  useUser: () => ({ user: null }),
  useOrganization: () => ({ organization: null }),
  useOrganizationList: () => ({ isLoaded: false }),
}));
const explicitFactoryCalls = vi.hoisted(() => vi.fn());
vi.mock("@/components/settings/sections/WebComputerBindingProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/settings/sections/WebComputerBindingProvider")>();
  const { useMemo } = await import("react");
  return {
    ...actual,
    useWebHostedComputerBindingFactory() {
      const bind = actual.useWebHostedComputerBindingFactory();
      return useMemo(() => bind && ((...args: Parameters<typeof bind>) => {
        explicitFactoryCalls(args[0]);
        return bind(...args);
      }), [bind]);
    },
  };
});
vi.mock("@/lib/posthog-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/posthog-client")>(),
  getShellFeatureFlagSource: () => ({ subscribe(key: string, set: (value: boolean) => void) {
    set(["studio_v2", "studio_v2_shell", "studio_v2_schedules"].includes(key));
    return () => undefined;
  } }),
}));
vi.mock("@/components/Desktop", () => ({ Desktop: () => null }));
vi.mock("@/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/ChatApp", () => ({ ChatApp: () => null }));
vi.mock("@/components/studio/use-web-studio-startup", () => ({ useWebStudioStartup: () => undefined }));

const secondary = "owned-aabbccdd";
const primary = "primary";
const machine = (slot: string) => `machine-${slot}`;
const explicit = (slot: string) => `/vm/alice/~runtime/${slot}`;
const inventory = {
  items: [
    { handle: "alice", runtimeSlot: primary, gatewayPath: "/vm/alice", kind: "customer", label: "Main Computer", availability: "available", capabilities: [] },
    { handle: "alice", runtimeSlot: secondary, gatewayPath: `/vm/alice?runtime=${secondary}`, kind: "owned", label: "Build laptop", availability: "available", capabilities: [] },
  ],
  limit: 20, hasMore: false, selectedSlot: primary,
};
const cron = { id: "daily", name: "Daily check", message: "Read status",
  schedule: { type: "cron", cron: "0 9 * * *" }, createdAt: "2026-12-11T09:00:00Z" };
const run = { runId: "cr_1", scheduleId: cron.id, startedAt: "2026-12-11T09:00:00Z", durationMs: 2000,
  status: "succeeded", summary: "Verified run", exitCode: null, open: "chat", chatId: "chat_daily_run" };
const listPath = "/api/cron/for-computer";
const historyPath = "/api/cron/daily/runs-for-computer";
let unregister: () => void;
let query: QueryClient;

function mountDocument(documentPath: string, slot: string, pendingProof?: Promise<void>) {
  window.history.replaceState(null, "", documentPath);
  let currentSlot = slot;
  let currentMachine = machine(slot);
  let heldHistory: Promise<Response> | undefined;
  const scheduleReads: { path: string; target: string | null }[] = [];
  const authorizedRuntime = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(input, window.location.origin);
    const headers = new Headers(init?.headers);
    if (pathname === "/api/auth/computers") return Response.json(inventory);
    if (pathname.endsWith("/api/system/info")) {
      // Root is cookie-routed. Explicit requests reach the slot from the gateway prefix.
      const serverSlot = pathname.match(/\/~runtime\/([^/]+)/)?.[1] ?? currentSlot;
      const machineId = serverSlot === currentSlot ? currentMachine : machine(serverSlot);
      if (headers.has("authorization")) {
        await pendingProof;
        authorizedRuntime(serverSlot, machineId);
      }
      return Response.json({ runtime: { handle: "alice", runtimeSlot: serverSlot, machineId } });
    }
    if (pathname.includes("/api/cron") || pathname.includes("/api/bot-routines")) {
      scheduleReads.push({ path: pathname, target: headers.get(CHAT_EXPECTED_TARGET_HEADER) });
      if (pathname.endsWith(historyPath)) return heldHistory ?? Response.json({ runs: [run] });
      if (pathname.endsWith(listPath)) return Response.json([cron]);
      if (pathname.endsWith("/api/bot-routines")) return Response.json({ items: [], pending: [], nextCursor: null });
    }
    return Response.json({});
  }));
  const switchConversation = vi.fn();
  const chat = { connected: true, conversations: [], switchConversation } as unknown as ChatState;
  function Host() {
    const [paletteOpen, setPaletteOpen] = useState(false);
    return <>
      <WebViewHost computerOwnerId={clerk.user.id} computerGatewayUrl={getGatewayUrl()} sessionId={clerk.session.id}
        chat={chat} onOpenCommandPalette={() => setPaletteOpen(true)} />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </>;
  }
  render(<QueryClientProvider client={query}><Host /></QueryClientProvider>);
  fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
  return { scheduleReads, authorizedRuntime, switchConversation,
    holdHistory(response?: Promise<Response>) { heldHistory = response; },
    replaceRuntime(nextSlot: string, nextMachine: string) { currentSlot = nextSlot; currentMachine = nextMachine; } };
}

async function openSchedules(entry: string) {
  if (entry === "palette") {
    fireEvent.click(await screen.findByRole("button", { name: /command palette/i }));
    fireEvent.click(await screen.findByText("Open Schedules"));
  } else {
    fireEvent.click(await screen.findByRole("button", { name: "Schedules" }));
  }
}

async function showHistory() {
  fireEvent.keyDown(await screen.findByRole("button", { name: "More actions for Daily check" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Show runs" }));
  return screen.findByRole("button", { name: "Open", exact: true });
}

function schedulesWindow() {
  return useWindowManager.getState().windows.find(({ path }) => path === "__schedules__");
}

beforeEach(() => {
  explicitFactoryCalls.mockClear();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useDesktopMode.setState({ mode: "desktop", previousMode: null, _hydrated: true });
  useWebStudioView.getState().setScope(null);
  useWindowManager.setState(useWindowManager.getInitialState(), true);
  registerStudioBuiltins();
  unregister = registerSchedulesWebStudio(studioHost.host);
});

afterEach(() => {
  cleanup();
  unregister();
  query.clear();
  resetWindowManagerLayoutPersistenceForTests();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

describe("Web Studio Schedules document identity", () => {
  it.each([
    ["cookie secondary rail", "/", secondary, "rail"],
    ["cookie secondary palette", "/", secondary, "palette"],
    ["explicit primary", "/vm/alice?runtime=primary", primary, "rail"],
    ["explicit secondary", `/vm/alice?runtime=${secondary}`, secondary, "rail"],
  ])("opens All on the verified document through %s", async (_label, path, slot, entry) => {
    const host = mountDocument(path, slot);
    await screen.findByRole("option", { name: slot === primary ? /Main Computer/ : /Build laptop/ });
    await openSchedules(entry);
    expect(schedulesWindow()?.studioBuiltinRef).toEqual({ kind: "builtin", computerId: `computer:${slot}`, path: "__schedules__" });
    fireEvent.click(await showHistory());
    await waitFor(() => expect(host.switchConversation).toHaveBeenCalledExactlyOnceWith(run.chatId));
    expect(useWindowManager.getState().windows.some(({ path }) => path === "__chat__")).toBe(true);
    const expectedTarget = encodeChatExpectedTargetHeader({ ownerId: clerk.user.id, machineId: machine(slot), runtimeSlot: slot });
    expect(host.scheduleReads.filter(({ path }) => path.endsWith(historyPath))).toHaveLength(2);
    expect(host.scheduleReads).toEqual(expect.arrayContaining([{ path: explicit(slot) + listPath, target: expectedTarget }]));
    expect(host.scheduleReads.every(({ path, target }) => path.startsWith(explicit(slot) + "/api/") && target === expectedTarget)).toBe(true);
    expect(explicitFactoryCalls).not.toHaveBeenCalled();
  });

  it("waits for verified identity before opening or restoring Schedules", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const host = mountDocument("/", secondary, pending);
    await openSchedules("rail");
    await openSchedules("palette");
    expect(schedulesWindow()).toBeUndefined();
    expect(host.scheduleReads).toEqual([]);

    act(() => { useWindowManager.getState().openWindow("Schedules", "__schedules__", 0); });
    expect(host.scheduleReads).toEqual([]);
    await act(async () => { release(); });
    expect(await screen.findByRole("row", { name: cron.name })).toBeVisible();
    expect(host.scheduleReads.every(({ path }) => path.startsWith(explicit(secondary)))).toBe(true);
    expect(explicitFactoryCalls).not.toHaveBeenCalled();
  });

  it.each([
    ["a different cookie-routed slot", primary, machine(primary)],
    ["a new machine in the same slot", secondary, "replacement-machine"],
  ])("pins a restored window after reconnecting to %s", async (_label, nextSlot, nextMachine) => {
    const host = mountDocument("/", secondary);
    act(() => { useWindowManager.getState().openWindow("Schedules", "__schedules__", 0); });
    const restored = schedulesWindow();
    expect(restored?.studioBuiltinRef).toBeUndefined();
    const open = await showHistory();
    const originalTarget = encodeChatExpectedTargetHeader({
      ownerId: clerk.user.id, machineId: machine(secondary), runtimeSlot: secondary,
    });

    let release!: (response: Response) => void;
    host.holdHistory(new Promise<Response>((resolve) => { release = resolve; }));
    fireEvent.click(open);
    await waitFor(() => expect(host.scheduleReads.filter(({ path }) => path.endsWith(historyPath))).toHaveLength(2));

    host.replaceRuntime(nextSlot, nextMachine);
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(host.authorizedRuntime).toHaveBeenCalledWith(nextSlot, nextMachine));
    await act(async () => { release(Response.json({ runs: [run] })); });
    await waitFor(() => {
      const replacementRead = host.scheduleReads.find(({ target }) => target !== originalTarget);
      expect(screen.queryByText(/this computer connection changed/i) ?? replacementRead).toBeTruthy();
    });
    expect(host.scheduleReads.filter(({ target }) => target !== originalTarget)).toEqual([]);
    expect(schedulesWindow()?.id).toBe(restored?.id);
    expect(screen.queryByRole("row", { name: cron.name })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open", exact: true })).toBeNull();
    expect(host.switchConversation).not.toHaveBeenCalled();
    expect(explicitFactoryCalls).not.toHaveBeenCalled();

    host.holdHistory();
    await openSchedules("rail");
    expect(schedulesWindow()?.studioBuiltinRef).toEqual({ kind: "builtin", path: "__schedules__", computerId: `computer:${nextSlot}` });
    fireEvent.click(await showHistory());
    await waitFor(() => expect(host.switchConversation).toHaveBeenCalledExactlyOnceWith(run.chatId));
  });

  it("pins a restored window after leaving and reentering Studio on another document runtime", async () => {
    const host = mountDocument("/", secondary);
    act(() => { useWindowManager.getState().openWindow("Schedules", "__schedules__", 0); });
    const restoredId = schedulesWindow()?.id;
    expect(await screen.findByRole("row", { name: cron.name })).toBeVisible();

    fireEvent.click(screen.getByRole("radio", { name: "Desktop" }));
    expect(screen.queryByTestId("web-studio")).toBeNull();
    host.replaceRuntime(primary, machine(primary));
    fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
    await waitFor(() => expect(host.authorizedRuntime).toHaveBeenCalledWith(primary, machine(primary)));
    await waitFor(() => {
      const replacementRead = host.scheduleReads.find(({ path }) => path.startsWith(explicit(primary)));
      expect(screen.queryByText(/this computer connection changed/i) ?? replacementRead).toBeTruthy();
    });
    expect(host.scheduleReads.filter(({ path }) => path.startsWith(explicit(primary)))).toEqual([]);
    expect(schedulesWindow()?.id).toBe(restoredId);
    expect(screen.queryByRole("row", { name: cron.name })).toBeNull();
    expect(host.switchConversation).not.toHaveBeenCalled();
    expect(explicitFactoryCalls).not.toHaveBeenCalled();
  });

  it("refuses Run Chat after a same-slot machine replacement and does not rebind the old page remotely", async () => {
    const host = mountDocument("/", secondary);
    await screen.findByRole("option", { name: /Build laptop/ });
    await openSchedules("rail");
    const open = await showHistory();
    host.replaceRuntime(secondary, "replacement-machine");
    fireEvent.click(open);
    await screen.findByText(/connect this computer to view its schedules/i);
    expect(host.switchConversation).not.toHaveBeenCalled();
    expect(host.scheduleReads.filter(({ path }) => path.endsWith(historyPath))).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Open", exact: true })).toBeNull();

    host.replaceRuntime(primary, machine(primary));
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(host.authorizedRuntime).toHaveBeenCalledWith(primary, machine(primary)));
    expect(await screen.findByText(/select this schedule’s computer/i)).toBeVisible();
    expect(explicitFactoryCalls).not.toHaveBeenCalled();
    expect(host.scheduleReads.every(({ path }) => path.startsWith(explicit(secondary)))).toBe(true);
  });
});
