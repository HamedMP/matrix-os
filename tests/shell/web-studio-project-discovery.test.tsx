// @vitest-environment jsdom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useWebStudioTerminals } from "../../shell/src/components/studio/use-web-studio-terminals";
import { useWebProjectDiscovery } from "../../shell/src/components/studio/use-web-project-discovery";
import type { WebTerminalSession } from "../../shell/src/components/studio/web-studio-terminals";
import type { HostedWebTerminalBinding } from "../../shell/src/lib/web-terminal-binding";

afterEach(cleanup);

it("registers only exact live terminal births on the bound computer and rereads its Project inventory", async () => {
  const workspaceId = `tws_${"1".repeat(32)}`;
  const tabId = `tt_${"1".repeat(32)}`;
  const incarnation = `ti_${"1".repeat(32)}`;
  const project = { id: "proj_fixture", slug: "release", name: "Release" };
  let registered = false;
  const request = vi.fn(async (path: string) => {
    if (path === "/api/terminal/workspaces?cwd=live") return Response.json({ workspaces: [{ id: workspaceId, tabs: [
      { id: tabId, incarnation, name: "Terminal", status: "running", accessScope: "owner" },
      { id: `tt_${"2".repeat(32)}`, name: "Legacy shell", status: "running" },
      { id: `tt_${"3".repeat(32)}`, name: "Finished shell", status: "exited", incarnation },
      { id: `tt_${"4".repeat(32)}`, name: "Chat shell", status: "running", incarnation, accessScope: "chat" },
    ] }] });
    if (path === "/api/workspace/projects") return Response.json({ projects: registered ? [project] : [] });
    return new Response(null, { status: 404 });
  });
  const requestWhen = vi.fn<HostedWebTerminalBinding["requestWhen"]>(async (_path, _init, current) => {
    if (!current()) return null;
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
  await waitFor(() => expect(hook.result.current.projects).toEqual([project]));
  expect(requestWhen).toHaveBeenCalledOnce();
  const [path, init] = requestWhen.mock.calls[0]!;
  expect(path).toBe("/api/projects/terminal-discovery");
  expect(init.method).toBe("POST");
  expect(init.body).toEqual({ terminals: [{ workspaceId, tabId, incarnation }] });
  expect(request.mock.calls.filter(([url]) => url === "/api/workspace/projects")).toHaveLength(2);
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
