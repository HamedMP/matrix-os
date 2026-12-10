// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";

// WS-2 3g.19 wire on Electron Desktop (parity with Web): diagnostics on list, built-ins load and switch on the
// session's computer, Turn off patches at the current revision and a stale revision refreshes the list.
// Faults: Electron missing the built-ins Web has; a 409 that leaves the old card with no refresh.
const list = vi.fn();
vi.mock("../../desktop/src/renderer/src/lib/matrix-client", () => ({
  matrixClientFor: () => ({ mcp: { servers: { list, retry: vi.fn() } } }),
  useDesktopStudioFlag: () => true,
}));

const failed = { id: "pg", name: "postgres", host: null, status: "unavailable", enabled: true, toolCount: null, reason: "unreachable", attempts: 2 };
const builtin = (id: string, enabled = true) => ({ id, name: id, description: `${id} tools`, enabled, toolCount: enabled ? 4 : 0, status: enabled ? "ready" : "disabled" });

afterEach(() => {
  cleanup();
  useConnection.setState(useConnection.getInitialState(), true);
  vi.clearAllMocks();
});

it("shows the built-ins, switches one and refreshes after a stale Turn off", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  list.mockResolvedValue({ items: [failed] });
  const send = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/studio/mcp/builtins") return Response.json({ items: ["matrix-core", "matrix-agents", "matrix-browser", "matrix-memory"].map((id) => builtin(id)) });
    if (path.startsWith("/api/studio/mcp/builtins/")) return Response.json({ server: builtin(path.split("/").pop()!, JSON.parse(String(init?.body)).enabled) });
    if (path === "/api/mcp-servers/pg" && init?.method === "PATCH") return Response.json({ error: "revision_conflict" }, { status: 409 });
    if (path === "/api/mcp-servers/pg") return Response.json({ id: "pg", revision: 4 });
    return new Response(null, { status: 404 });
  });
  const api = createApiClient({ baseUrl: "https://computer.example", getRuntimeSlot: () => "primary", fetchFn: send });
  useConnection.setState({ api, status: "signed-in" });
  const { McpStatusPanel } = await import("../../desktop/src/renderer/src/features/plugins/McpStatusPanel");
  render(<McpStatusPanel />);
  expect(await screen.findByRole("region", { name: "postgres stopped after 2 tries" })).toBeTruthy();
  expect(list).toHaveBeenCalledWith({ includeDiagnostics: true });
  fireEvent.click(await screen.findByRole("switch", { name: "matrix-agents" }));
  await waitFor(() => expect(screen.getByRole("switch", { name: "matrix-agents" }).getAttribute("aria-checked")).toBe("false"));
  fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(send.mock.calls.some(([url, init]) => new URL(url).pathname === "/api/mcp-servers/pg" && init?.method === "PATCH"
    && init.body === JSON.stringify({ revision: 4, enabled: false }))).toBe(true);
});
