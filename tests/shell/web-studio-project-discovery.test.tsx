// @vitest-environment jsdom
import React from "react";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useWebStudioTerminals } from "../../shell/src/components/studio/use-web-studio-terminals";
import { useWebProjectDiscovery } from "../../shell/src/components/studio/use-web-project-discovery";
import type { WebTerminalSession } from "../../shell/src/components/studio/web-studio-terminals";
import type { HostedWebTerminalBinding } from "../../shell/src/lib/web-terminal-binding";

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

it("discovers a Project after Git is initialized in the same live terminal and folder", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"] });
  // Isolate the explicit discovery refresh from the inventory's background poll.
  focusManager.setFocused(false);
  const workspaceId = `tws_${"1".repeat(32)}`;
  const tabId = `tt_${"1".repeat(32)}`;
  const incarnation = `ti_${"1".repeat(32)}`;
  const project = { id: "proj_fixture", slug: "release", name: "Release" };
  let gitInitialized = false;
  let registered = false;
  const request = vi.fn(async (path: string) => {
    if (path === "/api/terminal/workspaces?cwd=live") return Response.json({ workspaces: [{ id: workspaceId, tabs: [
      { id: tabId, incarnation, name: "Terminal", cwd: "work/release", status: "running", accessScope: "owner" },
      { id: `tt_${"2".repeat(32)}`, name: "Legacy shell", status: "running" },
      { id: `tt_${"3".repeat(32)}`, name: "Finished shell", status: "exited", incarnation },
      { id: `tt_${"4".repeat(32)}`, name: "Chat shell", status: "running", incarnation, accessScope: "chat" },
    ] }] });
    if (path === "/api/workspace/projects") return Response.json({ projects: registered ? [project] : [] });
    return new Response(null, { status: 404 });
  });
  const requestWhen = vi.fn<HostedWebTerminalBinding["requestWhen"]>(async (_path, _init, current) => {
    if (!current()) return null;
    if (!gitInitialized) return Response.json({ projects: [] });
    registered = true;
    return Response.json({ projects: [{ path: "work/release", projectId: project.id, projectSlug: project.slug }] });
  });
  const binding: HostedWebTerminalBinding = {
    computerId: "computer:laptop", kind: "hosted", generation: 1,
    documentGatewayUrl: "https://fixture.invalid", gatewayUrl: "https://fixture.invalid/vm/owner/~runtime/laptop",
    signal: new AbortController().signal, target: { ownerId: "owner", machineId: "fixture-laptop", runtimeSlot: "laptop" }, request, requestWhen,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const hook = renderHook(() => useWebStudioTerminals(binding, true), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(requestWhen).toHaveBeenCalledOnce();
  const [path, init] = requestWhen.mock.calls[0]!;
  expect(path).toBe("/api/projects/terminal-discovery");
  expect(init.method).toBe("POST");
  expect(init.body).toEqual({ terminals: [{ workspaceId, tabId, incarnation }] });
  expect(hook.result.current.projects).toEqual([]);
  expect(request.mock.calls.filter(([url]) => url === "/api/workspace/projects")).toHaveLength(1);

  gitInitialized = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(hook.result.current.projects).toEqual([project]);
  expect(requestWhen).toHaveBeenCalledTimes(2);
  expect(requestWhen.mock.calls[1]?.[1].body).toEqual(init.body);
  expect(request.mock.calls.filter(([url]) => url === "/api/workspace/projects")).toHaveLength(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(requestWhen).toHaveBeenCalledTimes(2);
});

it("lets other batches run while a partial discovery reply waits to retry", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  const workspaceId = `tws_${"1".repeat(32)}`;
  const incarnation = `ti_${"1".repeat(32)}`;
  const refs = Array.from({ length: 25 }, (_, index) => ({
    workspaceId, tabId: `tt_${index.toString(16).padStart(32, "0")}`, incarnation,
  }));
  const sessions: WebTerminalSession[] = refs.map((ref) => ({
    name: `${ref.workspaceId}:${ref.tabId}`, title: "Shell", incarnation, status: "active",
  }));
  const refresh = vi.fn();
  const requestWhen = vi.fn<HostedWebTerminalBinding["requestWhen"]>(async () => Response.json({ projects: [] }));
  requestWhen.mockResolvedValueOnce(Response.json({ projects: [{
    path: "work/release", projectId: "proj_release", projectSlug: "release",
  }] }));
  const binding: HostedWebTerminalBinding = {
    computerId: "computer:laptop", kind: "hosted", generation: 1,
    documentGatewayUrl: "https://fixture.invalid", gatewayUrl: "https://fixture.invalid/vm/owner/~runtime/laptop",
    signal: new AbortController().signal, target: { ownerId: "owner", machineId: "fixture-laptop", runtimeSlot: "laptop" }, request: vi.fn(), requestWhen,
  };
  renderHook(() => useWebProjectDiscovery(binding, sessions, true, refresh));
  await act(async () => { await vi.advanceTimersByTimeAsync(55_000); });
  expect(requestWhen.mock.calls.map(([, init]) => init.body)).toEqual([
    { terminals: refs.slice(0, 12) }, { terminals: refs.slice(12, 24) }, { terminals: refs.slice(24) },
  ]);
  expect(refresh).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(requestWhen).toHaveBeenCalledTimes(4);
  expect(requestWhen.mock.calls[3]?.[1].body).toEqual({ terminals: refs.slice(0, 12) });
});

it("bounds a discovery batch and drops it when a terminal birth changes during preflight", async () => {
  const preflight = Promise.withResolvers<void>();
  const dispatched = vi.fn();
  const refresh = vi.fn();
  const requestWhen = vi.fn<HostedWebTerminalBinding["requestWhen"]>(async (_path, init, current) => {
    await preflight.promise;
    if (!current()) return null;
    dispatched(init.body);
    return Response.json({ projects: [{ projectId: "proj_missing" }] });
  });
  const binding: HostedWebTerminalBinding = {
    computerId: "computer:laptop", kind: "hosted", generation: 1,
    documentGatewayUrl: "https://fixture.invalid", gatewayUrl: "https://fixture.invalid/vm/owner/~runtime/laptop",
    signal: new AbortController().signal, target: { ownerId: "owner", machineId: "fixture-laptop", runtimeSlot: "laptop" }, request: vi.fn(), requestWhen,
  };
  const sessions: WebTerminalSession[] = Array.from({ length: 20 }, (_, index) => ({
    name: `tws_${"1".repeat(32)}:tt_${index.toString(16).padStart(32, "0")}`,
    title: "Shell", incarnation: `ti_${"1".repeat(32)}`, status: "active",
  }));
  const hook = renderHook(({ inventory }) => useWebProjectDiscovery(binding, inventory, true, refresh), { initialProps: { inventory: sessions } });
  await waitFor(() => expect(requestWhen).toHaveBeenCalledOnce());
  expect(requestWhen.mock.calls[0]?.[1].body).toHaveProperty("terminals.length", 12);
  hook.rerender({ inventory: [{ ...sessions[0]!, incarnation: `ti_${"2".repeat(32)}` }, ...sessions.slice(1)] });
  await act(async () => { preflight.resolve(); });
  expect(dispatched).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});
