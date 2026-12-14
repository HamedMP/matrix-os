// @vitest-environment jsdom
// Lead nit (3b.1, QA 74ef1ae420): a pane made by a split was titled "Terminal" until the 5 s sessions poll learned
// its generated name. A split announces the terminal it made, and the sidebar list refreshes at once.
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://gw" }));
import { useWebStudioTerminals } from "../../shell/src/components/studio/use-web-studio-terminals";
import { announceStudioTerminalCreated } from "../../shell/src/components/terminal/studio-client-panes";

afterEach(() => { vi.unstubAllGlobals(); });

describe("terminals list refresh after a split", () => {
  it("refetches the terminal list when a split announces a new terminal", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ workspaces: [], projects: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderHook(() => useWebStudioTerminals(), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    const workspaceCalls = () => fetchMock.mock.calls.filter(([url]) =>
      new URL(String(url), window.location.origin).pathname === "/api/terminal/workspaces").length;
    await waitFor(() => expect(workspaceCalls()).toBe(1));
    act(() => announceStudioTerminalCreated());
    await waitFor(() => expect(workspaceCalls()).toBe(2));
  });
});
