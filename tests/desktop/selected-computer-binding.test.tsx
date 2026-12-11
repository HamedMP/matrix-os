// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { useComputerClient, type ComputerBinding } from "@matrix-os/ui/computers";
import { createBoundProviderSettingsTransport } from "@matrix-os/ui/provider-settings-transport";
import { disconnectedSnapshot } from "../ui/chat-provider-settings-fixture";
import { DesktopComputerBindingProvider } from "../../desktop/src/renderer/src/features/settings/DesktopComputerBindingProvider";
import { useStudioTarget } from "../../desktop/src/renderer/src/features/studio/studio-actions";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { createApiClient, type ApiClient } from "../../desktop/src/renderer/src/lib/api";
import { TabPane } from "../../desktop/src/renderer/src/features/mission-control/TabContent";
import { useTabs } from "../../desktop/src/renderer/src/stores/tabs";
import { openDesktopStudioChatRef } from "../../desktop/src/renderer/src/features/chat/studio-chat-ref";
import { closeApp } from "../../desktop/src/renderer/src/features/desktop-shell/app-switching";
import { useChatProviderCatalog } from "../../desktop/src/renderer/src/features/chat/chat-provider-catalog";
import { startDesktopProviderCatalogCoordinator, stopDesktopProviderCatalogCoordinator } from "../../desktop/src/renderer/src/features/chat/provider-catalog-coordinator";
import { DESKTOP_REQUEST_SESSION_HEADER } from "../../desktop/src/shared/request-session";
import { createCanonicalProviderCatalogFixture } from "../contracts/fixtures/canonical-chat";

const opened = vi.hoisted(() => ({ api: null as ApiClient | null, observeCatalog: false }));
const catalogFixture = createCanonicalProviderCatalogFixture();
vi.mock("../../desktop/src/renderer/src/features/work/WorkTab", () => ({
  default: ({ initialChatId, boundApi }: { initialChatId: string; boundApi?: ApiClient }) => {
    opened.api = boundApi ?? null;
    const catalog = useChatProviderCatalog(catalogFixture, { api: boundApi, active: opened.observeCatalog });
    return <><span>Mounted {initialChatId}</span>{opened.observeCatalog && <span data-testid="row-catalog">{catalog.catalog.revision}</span>}</>;
  },
}));

afterEach(() => {
  cleanup();
  stopDesktopProviderCatalogCoordinator();
  useStudioTarget.setState(useStudioTarget.getInitialState(), true);
  useConnection.setState(useConnection.getInitialState(), true);
  useTabs.setState(useTabs.getInitialState(), true);
  vi.unstubAllGlobals();
  opened.api = null;
  opened.observeCatalog = false;
});

it("keeps an exact Chat row unavailable until its own hosted slot is verified", async () => {
  let slot = "primary";
  const lateDetail = Promise.withResolvers<Response>();
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.includes("/api/system/info")) return Response.json({ runtime: { machineId: `${slot}-machine`, runtimeSlot: slot } });
    if (url.includes("/api/chats/events")) return new Response("data: {}\n\n");
    if (new URL(url).pathname.endsWith("/api/chats/chat_exact")) return lateDetail.promise;
    return Response.json({ ok: true });
  });
  vi.stubGlobal("fetch", fetcher);
  const api = createApiClient({ baseUrl: "https://app.example.test", getRuntimeSlot: () => slot });
  useConnection.setState({ status: "signed-in", userId: "owner-a", runtimeSlot: slot, authGeneration: 3, api });
  const ref = { kind: "chat", computerId: "computer:owned-02c10001", chatId: "chat_exact" } as const;
  openDesktopStudioChatRef(ref, "Exact Chat");
  openDesktopStudioChatRef(ref, "Exact Chat");
  expect(useTabs.getState().tabs).toHaveLength(1);
  const [tab] = useTabs.getState().tabs;
  expect(tab?.studioRef).toEqual(ref);
  const view = render(<DesktopComputerBindingProvider enabled><TabPane tab={tab!} active /></DesktopComputerBindingProvider>);
  expect(screen.queryByText("Mounted chat_exact")).toBeNull();
  expect(screen.getByText("Chat unavailable")).toBeVisible();
  expect(fetcher.mock.calls.filter(([url]) => url.includes("/api/chats"))).toHaveLength(0);

  slot = "owned-02c10001";
  act(() => useConnection.setState({ runtimeSlot: slot, authGeneration: 4 }));
  expect(await screen.findByText("Mounted chat_exact")).toBeVisible();
  const bound = opened.api!;
  expect(() => bound.forSession({ runtimeSlot: slot, authGeneration: 3 })).toThrow();
  await bound.post("/api/chats/chat_exact/turns", {});
  await bound.openStream("/api/chats/events", { accept: "text/event-stream", headers: { "Last-Event-ID": "12" } });
  const [, write] = fetcher.mock.calls.find(([url]) => url.includes("/api/chats/chat_exact/turns"))!;
  expect(new Headers(write?.headers).get(CHAT_EXPECTED_TARGET_HEADER)).toBe(encodeChatExpectedTargetHeader({ ownerId: "owner-a", machineId: `${slot}-machine`, runtimeSlot: slot }));
  const [, stream] = fetcher.mock.calls.find(([url, init]) => url.includes("/api/chats/events") && new Headers(init?.headers).get("last-event-id") === "12")!;
  expect(new Headers(stream?.headers).get("last-event-id")).toBe("12");

  const pendingDetail = bound.get("/api/chats/chat_exact");
  slot = "primary";
  act(() => useConnection.setState({ runtimeSlot: slot, authGeneration: 5 }));
  expect(screen.getByText("Chat unavailable")).toBeVisible();
  const before = fetcher.mock.calls.filter(([url]) => url.includes("/api/chats")).length;
  await expect(bound.post("/api/chats/chat_exact/turns", {})).rejects.toMatchObject({ name: "AbortError" });
  lateDetail.resolve(Response.json({ ok: true }));
  await expect(pendingDetail).rejects.toMatchObject({ name: "AbortError" });
  expect(fetcher.mock.calls.filter(([url]) => url.includes("/api/chats"))).toHaveLength(before);

  view.unmount();
  closeApp(tab!);
  expect(useTabs.getState().tabs).toHaveLength(0);
  openDesktopStudioChatRef(ref, "Exact Chat");
  expect(useTabs.getState().tabs[0]?.studioRef).toEqual(ref);
  expect(fetcher.mock.calls.filter(([url]) => url.includes("/api/chats"))).toHaveLength(before);
});

it("keeps the mounted Chat catalog on a fresh machine binding while the app-owned catalog remains active", async () => {
  opened.observeCatalog = true;
  const lateCatalog = Promise.withResolvers<Response>();
  const catalog = (revision: string) => Response.json({ ...catalogFixture, revision,
    instances: catalogFixture.instances.map(instance => ({ ...instance, catalogRevision: revision })) });
  let machineId = "first-machine";
  const boundCalls: AbortSignal[] = [];
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/api/system/info")) return Response.json({ runtime: { machineId, runtimeSlot: "primary" } });
    if (url.includes("/api/chat-providers")) {
      if (!new Headers(init?.headers).has(DESKTOP_REQUEST_SESSION_HEADER)) return catalog("global-route");
      boundCalls.push(init?.signal as AbortSignal);
      return machineId === "first-machine" ? lateCatalog.promise : catalog("replacement-catalog");
    }
    return new Response("data: {}\n\n");
  });
  vi.stubGlobal("fetch", fetcher);
  const connect = () => createApiClient({ baseUrl: "https://app.example.test", getRuntimeSlot: () => "primary" });
  useConnection.setState({ status: "signed-in", userId: "owner-a", runtimeSlot: "primary", authGeneration: 3, api: connect() });
  startDesktopProviderCatalogCoordinator();
  openDesktopStudioChatRef({ kind: "chat", computerId: "computer:primary", chatId: "chat_exact" }, "Exact Chat");
  render(<DesktopComputerBindingProvider enabled><TabPane tab={useTabs.getState().tabs[0]!} active /></DesktopComputerBindingProvider>);
  await waitFor(() => expect(boundCalls).toHaveLength(1));
  expect(screen.getByTestId("row-catalog")).not.toHaveTextContent("global-route");

  machineId = "replacement-machine";
  act(() => useConnection.setState({ api: connect() }));
  await waitFor(() => expect(screen.getByTestId("row-catalog")).toHaveTextContent("replacement-catalog"));
  expect(boundCalls[0]?.aborted).toBe(true);
  await act(async () => lateCatalog.resolve(catalog("retired-catalog")));
  expect(screen.getByTestId("row-catalog")).toHaveTextContent("replacement-catalog");
});

it("aborts a hosted read and refuses further writes when This Mac has only a terminal", async () => {
  let machineId = "main-machine";
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/api/system/info")) return Response.json({ runtime: { machineId, runtimeSlot: "primary" } });
    if (machineId === "replacement" && init?.method === "GET") return Response.json(disconnectedSnapshot());
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const baseUrl = "https://app.example.test";
  useConnection.setState({ status: "signed-in", userId: "a", runtimeSlot: "primary", authGeneration: 3,
    api: createApiClient({ baseUrl, getRuntimeSlot: () => "primary" }) });
  const bind = (value: ComputerBinding) => value;
  let binding: ComputerBinding | null = null;
  type Settings = ReturnType<typeof createBoundProviderSettingsTransport>;
  let settings: Settings | null = null;
  function Consumer() {
    binding = useComputerClient("chat", bind);
    settings = useComputerClient("provider-settings-v3", createBoundProviderSettingsTransport);
    return null;
  }
  render(<DesktopComputerBindingProvider enabled><Consumer /></DesktopComputerBindingProvider>);
  await waitFor(() => expect(binding?.target.machineId).toBe("main-machine"));
  const hosted = binding! as ComputerBinding;
  const first = settings! as Settings;
  const pending = first.getSnapshot().catch(() => "aborted");
  await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url.includes("/api/ai/provider-settings?"))).toBe(true));
  act(() => useStudioTarget.getState().setSelection("local"));
  expect(binding).toBeNull();
  expect(settings).toBeNull();
  await expect(pending).resolves.toBe("aborted");
  const calls = fetcher.mock.calls.length;
  await expect(hosted.request("/api/ai/provider-settings/actions", { method: "POST", body: {} })).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(calls);
  machineId = "replacement";
  act(() => useStudioTarget.getState().setSelection("all"));
  await waitFor(() => expect(binding?.target.machineId).toBe("replacement"));
  const second = settings! as Settings;
  expect(second).not.toBe(first);
  await expect(second.getSnapshot()).resolves.toMatchObject({ revision: 1 });
  act(() => useConnection.setState({ status: "signed-out" }));
  const afterSignOut = fetcher.mock.calls.length;
  await expect(second.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_pi",
    enabled: true, expectedRevision: 1, idempotencyKey: "test-after-disconnect" })).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(afterSignOut);
});
