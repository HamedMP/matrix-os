// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import { useComputerBinding } from "@matrix-os/ui/computers";
import { afterEach, expect, it, vi } from "vitest";
import {
  WebComputerBindingProvider, useWebHostedComputerBindingFactory,
} from "../../shell/src/components/settings/sections/WebComputerBindingProvider";
import { useWebTerminalBinding } from "../../shell/src/lib/web-terminal-binding";
import { useCanonicalChatState } from "../../shell/src/hooks/useCanonicalChatState";
import { WebChatSurface } from "../../shell/src/components/studio/WebChatSurface";
import { createBoundCanonicalShellChatReader } from "../../shell/src/lib/canonical-chat-bound-reader";

vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ connected: true }) }));
vi.mock("@/components/ChatApp", () => ({ ChatApp: () => <div>Ordinary Chat</div> }));

const main = { handle: "alice", runtimeSlot: "primary", machineId: "main-machine" };
const laptop = { handle: "alice", runtimeSlot: "owned-aabbccdd", machineId: "laptop-machine" };
const inventory = {
  handle: main.handle, runtimeSlot: main.runtimeSlot, gatewayPath: "/vm/alice",
  kind: "customer", label: "Main Computer", availability: "available", capabilities: [],
};
const documentRoute = "/vm/alice/~runtime/owned-aabbccdd";
const mainRoute = "/vm/alice/~runtime/primary";
const href = window.location.href;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", href);
});

function fixture() {
  window.history.replaceState(null, "", "/vm/alice?runtime=owned-aabbccdd");
  let mainIdentity: typeof main | { handle: string; runtimeSlot: string; machineId: null } = main;
  let mainInventory = inventory;
  let listMain = async () => Response.json({ entries: ["main-folder"] });
  let chatRead = async (_path: string) => new Response(null, { status: 404 });
  let ambientNavigation = async () => new Response(null, { status: 404 });
  let probeMain = async () => Response.json({ runtime: mainIdentity });
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) => {
    const path = new URL(url, window.location.origin).pathname;
    if (path === "/api/auth/computers") return Response.json({ items: [mainInventory], selectedSlot: null, hasMore: false, limit: 20 });
    if (path === documentRoute + "/api/system/info") return Response.json({ runtime: laptop });
    if (path === documentRoute + "/api/files/list") return Response.json({ entries: ["laptop-folder"] });
    if (path === mainRoute + "/api/system/info") return probeMain();
    if (path === mainRoute + "/api/files/list") return listMain();
    if (path.startsWith(mainRoute + "/api/chat")) return chatRead(path.slice(mainRoute.length));
    if (path.endsWith("/api/chat-navigation")) return ambientNavigation();
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  const session = { key: "owner-session", isCurrent: vi.fn(() => true), token: vi.fn(async () => "owner-token") };
  let factory: ReturnType<typeof useWebHostedComputerBindingFactory> = null;
  let displayed: ReturnType<typeof useComputerBinding>;
  let terminal: ReturnType<typeof useWebTerminalBinding> = null;
  function Consumer() {
    factory = useWebHostedComputerBindingFactory();
    displayed = useComputerBinding();
    terminal = useWebTerminalBinding();
    return null;
  }
  const page = (enabled = true) => <WebComputerBindingProvider enabled={enabled}
    gatewayUrl={window.location.origin + documentRoute} ownerId="owner-a" session={session}><Consumer /></WebComputerBindingProvider>;
  const view = render(page());
  return {
    fetcher, session, view, page, factory: () => factory, displayed: () => displayed, terminal: () => terminal,
    setMainIdentity: (identity: typeof mainIdentity) => { mainIdentity = identity; },
    setMainInventory: (record: typeof inventory) => { mainInventory = record; },
    setMainList: (list: typeof listMain) => { listMain = list; },
    setChatRead: (read: typeof chatRead) => { chatRead = read; },
    setAmbientNavigation: (navigation: typeof ambientNavigation) => { ambientNavigation = navigation; },
    setMainProbe: (probe: typeof probeMain) => { probeMain = probe; },
  };
}

function mountChatSurface() {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  let state: ReturnType<typeof useCanonicalChatState>;
  function Surface() {
    state = useCanonicalChatState();
    return <WebChatSurface chat={state} active visible windowId="bound-window" />;
  }
  render(<Surface />);
  return () => state;
}

it.each(["catalog", "detail"] as const)("discards the decoded canonical %s after same-slot replacement", async read => {
  const f = fixture();
  await waitFor(() => expect(f.displayed()).toMatchObject({ status: "bound" }));
  const binding = await f.factory()!("primary", new AbortController().signal);
  const reader = createBoundCanonicalShellChatReader(binding!);
  const chat = { id: "chat_space_exact", ownerScope: { type: "personal", ownerId: "owner-a" }, title: "Exact Chat",
    lifecycle: "active", attention: "none", revision: 1, messageCount: 0,
    createdAt: "2026-12-13T10:00:00Z", updatedAt: "2026-12-13T10:00:00Z" };
  const { ownerScope: _ownerScope, ...catalogChat } = chat;
  const snapshot = { version: 1, truncated: false, items: [{ chat: catalogChat,
    readState: { unread: false, markedUnread: false, version: 0, latestIncomingSeq: 0, readThroughSeq: 0 },
    classification: { kind: "ordinary" }, persistence: "personal" }] };
  const detail = { record: { chat }, messages: [], activities: [], turns: [], runs: [] };
  const detailPath = `/api/chats/${chat.id}`;
  f.setChatRead(async path => Response.json(path === detailPath ? detail : snapshot));
  await expect(reader.navigation()).resolves.toEqual(snapshot);
  await expect(reader.detail(chat.id)).resolves.toMatchObject({ record: { chat: { id: chat.id } } });
  const chatCalls = () => f.fetcher.mock.calls.filter(([url]) => url.includes(mainRoute + "/api/chat"));
  for (const [, init] of chatCalls()) {
    const headers = new Headers(init?.headers);
    expect(parseChatExpectedTargetHeader(headers.get("x-matrix-expected-target") ?? undefined))
      .toEqual({ status: "present", target: binding!.target });
    expect(headers.get("authorization")).toBe("Bearer owner-token");
    expect(init?.credentials).toBe("omit");
  }
  const release = Promise.withResolvers<void>();
  function heldBody(value: object) {
    return new Response(new ReadableStream({ async start(controller) {
      await release.promise;
      controller.enqueue(new TextEncoder().encode(JSON.stringify(value)));
      controller.close();
    } }), { headers: { "content-type": "application/json" } });
  }
  const response = heldBody(read === "catalog" ? snapshot : detail);
  const decode = vi.spyOn(response, read === "catalog" ? "text" : "json");
  f.setChatRead(async () => response);
  const pending = read === "catalog" ? reader.navigation() : reader.detail(chat.id);
  const rejected = expect(pending).rejects.toThrow();
  await waitFor(() => expect(decode).toHaveBeenCalled());
  expect(binding!.signal.aborted).toBe(false);
  f.setMainIdentity({ ...main, machineId: "main-replaced" });
  release.resolve();
  await rejected;
  expect(binding!.signal.aborted).toBe(true);
  await expect(reader.detail(chat.id)).rejects.toThrow();
  expect(chatCalls()).toHaveLength(3);
});

it("retires the reader when the gateway sees replacement between probe and dispatch", async () => {
  const f = fixture();
  await waitFor(() => expect(f.displayed()).toMatchObject({ status: "bound" }));
  const binding = await f.factory()!("primary", new AbortController().signal);
  const reader = createBoundCanonicalShellChatReader(binding!);
  f.setChatRead(async () => {
    f.setMainIdentity({ ...main, machineId: "replacement-before-dispatch" });
    return Response.json({ error: "Connection changed" }, { status: 409 });
  });
  await expect(reader.navigation()).rejects.toThrow();
  expect(reader.signal.aborted).toBe(true);
});

it("keeps a refused reader retired across a matching identity probe and a held catalog", async () => {
  const f = fixture();
  await waitFor(() => expect(f.displayed()).toMatchObject({ status: "bound" }));
  const binding = await f.factory()!("primary", new AbortController().signal);
  const reader = createBoundCanonicalShellChatReader(binding!);
  const release = Promise.withResolvers<void>();
  const held = new Response(new ReadableStream({ async start(controller) {
    await release.promise;
    controller.enqueue(new TextEncoder().encode(JSON.stringify({ version: 1, items: [], truncated: false })));
    controller.close();
  } }));
  const decode = vi.spyOn(held, "text");
  const chatCalls = () => f.fetcher.mock.calls.filter(([url]) => url.includes(mainRoute + "/api/chat"));
  const identityCalls = () => f.fetcher.mock.calls.filter(([url]) => url.includes(mainRoute + "/api/system/info"));
  const releaseProbe = Promise.withResolvers<void>();
  const matchingProbe = vi.fn(async () => {
    await releaseProbe.promise;
    return Response.json({ runtime: main });
  });
  f.setChatRead(async path => {
    if (path === "/api/chat-navigation") return held;
    f.setMainProbe(matchingProbe);
    return Response.json({ error: {
      code: "chat_unavailable", safeMessage: "This computer connection changed.", retryable: false,
    } }, { status: 409 });
  });
  const catalog = reader.navigation();
  const settled = catalog.then(() => "published", () => "retired");
  await waitFor(() => expect(decode).toHaveBeenCalled());
  const probesBeforeRefusal = identityCalls().length;
  const refusal = expect(reader.detail("chat_space_refused")).rejects.toThrow();
  await waitFor(() => expect(matchingProbe).toHaveBeenCalledOnce());
  const retiredBeforeProbe = reader.signal.aborted;
  release.resolve();
  releaseProbe.resolve();
  await refusal;
  await expect(settled).resolves.toBe("retired");
  expect(retiredBeforeProbe).toBe(true);
  expect(reader.signal.aborted).toBe(true);
  expect(binding!.signal.aborted).toBe(false);
  expect(identityCalls()).toHaveLength(probesBeforeRefusal + 2);
  await expect(reader.detail("chat_space_refused")).rejects.toThrow();
  expect(chatCalls()).toHaveLength(2);
});

it("keeps the mounted bound transcript unavailable when ambient navigation authority is revoked", async () => {
  const f = fixture();
  await waitFor(() => expect(f.displayed()).toMatchObject({ status: "bound" }));
  const binding = await f.factory()!("primary", new AbortController().signal);
  const reader = createBoundCanonicalShellChatReader(binding!);
  const ambient = Promise.withResolvers<Response>();
  const requested = Promise.withResolvers<void>();
  f.setAmbientNavigation(async () => { requested.resolve(); return ambient.promise; });
  f.setChatRead(async () => Response.json({ record: { chat: {
    id: "chat_space_mounted", title: "Bound conversation", ownerScope: { type: "personal", ownerId: "owner-a" },
    lifecycle: "active", attention: "none", revision: 1, messageCount: 0,
    createdAt: "2026-12-13T10:00:00Z", updatedAt: "2026-12-13T10:00:00Z",
  } }, messages: [], activities: [], turns: [], runs: [] }));
  const state = mountChatSurface();
  await requested.promise;
  const priorAuthority = state().authorityKey;
  await act(async () => {
    expect(await state().openBoundConversation!(reader, "chat_space_mounted")).toBe(true);
  });
  expect(screen.getByRole("heading", { name: "Bound conversation" })).toBeTruthy();
  await act(async () => { ambient.resolve(new Response(null, { status: 403 })); });
  await waitFor(() => expect(state().authorityKey).not.toBe(priorAuthority));
  expect(screen.queryByText("Ordinary Chat")).toBeNull();
  expect(screen.getByText("Chat is unavailable on this computer.")).toBeTruthy();
  expect(screen.queryByText("Bound conversation")).toBeNull();
  expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  expect(reader.signal.aborted).toBe(false);
  await act(async () => { await state().refreshBoundConversation?.(); });
  expect(f.fetcher.mock.calls.filter(([url]) => url.includes("/api/chats/chat_space_mounted"))).toHaveLength(1);
  act(() => state().closeBoundConversation?.(state().boundConversation!.key));
  expect(screen.getByText("Ordinary Chat")).toBeTruthy();
});

it("admits Open through the bound reader and refreshes it after the origin closes", async () => {
  const f = fixture();
  await waitFor(() => expect(f.displayed()).toMatchObject({ status: "bound" }));
  const binding = await f.factory()!("primary", new AbortController().signal);
  const reader = createBoundCanonicalShellChatReader(binding!);
  const state = mountChatSurface();
  const chat = { id: "chat_space_selected", ownerScope: { type: "personal", ownerId: "owner-a" }, title: "Initial title",
    lifecycle: "active", attention: "none", revision: 1, messageCount: 0,
    createdAt: "2026-12-13T10:00:00Z", updatedAt: "2026-12-13T10:00:00Z" };
  const snapshot = () => Response.json({ record: { chat }, messages: [], activities: [], turns: [], runs: [] });
  const route = `/api/chats/${chat.id}`;
  f.setChatRead(async path => path === route ? snapshot() : new Response(null, { status: 404 }));
  const origin = new AbortController();
  const cancelled = new AbortController();
  const held = Promise.withResolvers<Response>();
  const dispatched = Promise.withResolvers<void>();
  expect(screen.getByText("Ordinary Chat")).toBeTruthy();
  f.setChatRead(async () => { dispatched.resolve(); return held.promise; });
  await act(async () => {
    const pending = state().openBoundConversation!(reader, chat.id, { signal: cancelled.signal });
    await dispatched.promise;
    cancelled.abort();
    held.resolve(snapshot());
    expect(await pending).toBe(false);
  });
  expect(screen.getByText("Ordinary Chat")).toBeTruthy();
  f.setChatRead(async path => path === route ? snapshot() : new Response(null, { status: 404 }));
  await act(async () => {
    expect(await state().openBoundConversation!(reader, chat.id, { signal: origin.signal })).toBe(true);
  });
  expect(screen.getByRole("heading", { name: "Initial title" })).toBeTruthy();
  expect(screen.queryByText("Ordinary Chat")).toBeNull();
  origin.abort();
  chat.title = "Refreshed title";
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByRole("heading", { name: "Refreshed title" })).toBeTruthy();
  f.setMainIdentity({ ...main, machineId: "new-physical-machine" });
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText("Chat is unavailable on this computer.")).toBeTruthy();
  expect(screen.queryByText("Ordinary Chat")).toBeNull();
  expect(binding!.signal.aborted).toBe(true);
  await expect(state().openBoundConversation!(reader, chat.id)).resolves.toBe(false);
  const detailCalls = f.fetcher.mock.calls.filter(([url]) => url.includes(route));
  expect(detailCalls).toHaveLength(3);
  expect(detailCalls.every(([url]) => url.includes(mainRoute + route))).toBe(true);
});

it("binds Main through the authenticated inventory without switching the Laptop document", async () => {
  const f = fixture();
  await waitFor(() => expect(f.displayed()).toMatchObject({ status: "bound", binding: { target: { machineId: laptop.machineId } } }));
  const binding = await f.factory()!("primary", new AbortController().signal);
  expect(binding).toMatchObject({ computerId: "computer:primary", target: { ownerId: "owner-a", machineId: main.machineId, runtimeSlot: "primary" } });
  const result = await binding!.request("/api/files/list?view=folders", { expectedTarget: true });
  expect(await result.json()).toEqual({ entries: ["main-folder"] });
  expect(f.displayed()).toMatchObject({ binding: { target: { machineId: laptop.machineId } } });
  expect(window.location.search).toBe("?runtime=owned-aabbccdd");

  const calls = f.fetcher.mock.calls.map(([url, init]) => ({ path: new URL(url, window.location.origin).pathname, init }));
  const lookup = calls.find(call => call.path === "/api/auth/computers")!;
  expect(lookup.init?.method ?? "GET").toBe("GET");
  const explicit = calls.filter(call => call.path.startsWith(mainRoute + "/"));
  expect(explicit.map(call => call.path)).toEqual([
    mainRoute + "/api/system/info", mainRoute + "/api/system/info", mainRoute + "/api/files/list",
  ]);
  for (const { init } of [lookup, ...explicit]) {
    expect(init).toMatchObject({ credentials: "omit", redirect: "error", signal: expect.any(AbortSignal) });
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer owner-token");
  }
  const readHeaders = new Headers(explicit.at(-1)?.init?.headers);
  expect(parseChatExpectedTargetHeader(readHeaders.get("x-matrix-expected-target") ?? undefined))
    .toEqual({ status: "present", target: binding!.target });
});

it("forwards the read opt-in through the existing guarded document request", async () => {
  const f = fixture();
  await waitFor(() => expect(f.terminal()).toBeTruthy());
  const terminal = f.terminal()!;
  await terminal.requestWhen("/api/files/list?view=folders", { expectedTarget: true }, () => true);
  const headers = new Headers(f.fetcher.mock.lastCall?.[1]?.headers);
  expect(parseChatExpectedTargetHeader(headers.get("x-matrix-expected-target") ?? undefined))
    .toEqual({ status: "present", target: terminal.target });
  expect(f.fetcher.mock.lastCall?.[1]?.credentials).toBe("omit");
});

it.each([
  { ...main, handle: "different-owner" },
  { ...main, runtimeSlot: laptop.runtimeSlot },
  { ...main, machineId: null },
])("refuses an unverified explicit runtime reply %#", async identity => {
  const f = fixture();
  f.setMainIdentity(identity);
  await expect(f.factory()!("primary", new AbortController().signal)).resolves.toBeNull();
  expect(f.fetcher.mock.calls.some(([url]) => url.includes("/api/files/list"))).toBe(false);
});

it("retires the binding before reads or writes after a same-slot machine replacement", async () => {
  const f = fixture();
  const binding = await f.factory()!("primary", new AbortController().signal);
  f.setMainIdentity({ ...main, machineId: "main-replaced" });
  await expect(binding!.request("/api/files/list?view=folders")).rejects.toThrow("Computer connection changed");
  expect(binding!.signal.aborted).toBe(true);
  await expect(binding!.request("/api/projects/mkdir", { method: "POST" })).rejects.toThrow();
  expect(f.fetcher.mock.calls.some(([url]) => url.includes("/api/files/list") || url.includes("/api/projects/mkdir"))).toBe(false);
});

it("keeps a shared preview out of the explicit owner binding", async () => {
  const f = fixture();
  f.setMainInventory({ ...inventory, kind: "preview", label: "Preview Computer" });
  await expect(f.factory()!("primary", new AbortController().signal)).resolves.toBeNull();
  expect(f.fetcher.mock.calls.some(([url]) => url.includes(mainRoute + "/api/system/info"))).toBe(false);
});

it("rejects a resolved binding after the caller or provider retires", async () => {
  const f = fixture();
  const caller = new AbortController();
  const binding = await f.factory()!("primary", caller.signal);
  caller.abort();
  expect(binding!.signal.aborted).toBe(true);
  await expect(binding!.request("/api/files/list")).rejects.toThrow();

  const originalFactory = f.factory()!;
  const other = await originalFactory("primary", new AbortController().signal);
  act(() => f.view.rerender(f.page(false)));
  expect(other!.signal.aborted).toBe(true);
  expect(f.factory()).toBeNull();
  await expect(originalFactory("primary", new AbortController().signal)).resolves.toBeNull();
});

it("blocks dispatch if the session retires during the bearer refresh", async () => {
  const f = fixture();
  const binding = await f.factory()!("primary", new AbortController().signal);
  f.session.token.mockImplementationOnce(async () => {
    f.session.isCurrent.mockReturnValue(false);
    return "retired-token";
  });
  await expect(binding!.request("/api/files/list")).rejects.toThrow("Computer connection changed");
  expect(binding!.signal.aborted).toBe(true);
  expect(f.fetcher.mock.calls.some(([url]) => url.includes("/api/files/list"))).toBe(false);
});

it("drops a folder list that arrives after the dialog request has been cancelled", async () => {
  const f = fixture();
  const binding = await f.factory()!("primary", new AbortController().signal);
  const action = new AbortController();
  let finish!: (response: Response) => void;
  f.setMainList(() => new Promise(resolve => { finish = resolve; }));
  const pending = binding!.request("/api/files/list?view=folders", { signal: action.signal, expectedTarget: true });
  const rejected = expect(pending).rejects.toThrow("Computer connection changed");
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  action.abort();
  finish(Response.json({ entries: ["retired"] }));
  await rejected;
  expect(binding!.signal.aborted).toBe(false);
  expect(f.displayed()).toMatchObject({ binding: { target: { machineId: laptop.machineId } } });
});
