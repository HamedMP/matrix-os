// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import { useComputerBinding } from "@matrix-os/ui/computers";
import { afterEach, expect, it, vi } from "vitest";
import {
  WebComputerBindingProvider, useWebHostedComputerBindingFactory,
} from "../../shell/src/components/settings/sections/WebComputerBindingProvider";
import { useWebTerminalBinding } from "../../shell/src/lib/web-terminal-binding";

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
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) => {
    const path = new URL(url, window.location.origin).pathname;
    if (path === "/api/v1/computers.get") return Response.json({ ok: true, result: mainInventory });
    if (path === documentRoute + "/api/system/info") return Response.json({ runtime: laptop });
    if (path === documentRoute + "/api/files/list") return Response.json({ entries: ["laptop-folder"] });
    if (path === mainRoute + "/api/system/info") return Response.json({ runtime: mainIdentity });
    if (path === mainRoute + "/api/files/list") return listMain();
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
  };
}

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
  const lookup = calls.find(call => call.path === "/api/v1/computers.get")!;
  expect(JSON.parse(String(lookup.init?.body))).toEqual({ computer: "primary" });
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
  expect(f.fetcher.mock.lastCall?.[1]?.credentials).toBe("same-origin");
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
