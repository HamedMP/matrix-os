// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// WS-2 3g.19 wire on Web (requests/ws2-fid-settings-mcp-controls.md, merged c3b802b71d): connected servers list and
// retry with diagnostics; the built-ins load and switch on the gateway; Turn off patches the server and refreshes.
// Faults: diagnostics never requested (no attempt count); built-ins never shown; Turn off without a refresh.
const list = vi.fn();
const retry = vi.fn();
vi.mock("@/lib/matrix-client", () => ({
  getShellMatrixClient: () => ({ mcp: { servers: { list, retry } } }),
  useStudioFlag: () => true,
}));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "https://computer.example" }));

const failed = { id: "pg", name: "postgres", host: null, status: "unavailable", enabled: true, toolCount: null, reason: "unreachable", attempts: 3 };
const builtin = (id: string, enabled = true) => ({ id, name: id, description: `${id} tools`, enabled, toolCount: enabled ? 4 : 0, status: enabled ? "ready" : "disabled" });
const fetchMock = vi.fn();

beforeEach(() => {
  list.mockResolvedValue({ items: [failed] });
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/studio/mcp/builtins") return Response.json({ items: ["matrix-core", "matrix-agents", "matrix-browser", "matrix-memory"].map((id) => builtin(id)) });
    if (path.startsWith("/api/studio/mcp/builtins/")) return Response.json({ server: builtin(path.split("/").pop()!, JSON.parse(String(init?.body)).enabled) });
    if (path === "/api/mcp-servers/pg" && init?.method === "PATCH") return Response.json({ id: "pg", revision: 5 });
    if (path === "/api/mcp-servers/pg") return Response.json({ id: "pg", revision: 4 });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("asks for diagnostics, shows the built-ins with switches and turns a failed server off", async () => {
  const { McpStatusPanel } = await import("../../shell/src/components/settings/sections/McpStatusPanel");
  render(<McpStatusPanel />);
  expect(await screen.findByRole("region", { name: "postgres stopped after 3 tries" })).toBeTruthy();
  expect(list).toHaveBeenCalledWith({ includeDiagnostics: true });
  const memory = await screen.findByRole("switch", { name: "matrix-memory" });
  fireEvent.click(memory);
  await waitFor(() => expect(screen.getByRole("switch", { name: "matrix-memory" }).getAttribute("aria-checked")).toBe("false"));
  expect(fetchMock).toHaveBeenCalledWith("https://computer.example/api/studio/mcp/builtins/matrix-memory", expect.objectContaining({ method: "PUT", body: JSON.stringify({ enabled: false }) }));
  list.mockResolvedValue({ items: [] });
  fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: /postgres stopped/ })).toBeNull());
  expect(fetchMock).toHaveBeenCalledWith("https://computer.example/api/mcp-servers/pg", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ revision: 4, enabled: false }) }));
  expect(list).toHaveBeenCalledTimes(2);
});

it("retries with diagnostics too", async () => {
  retry.mockResolvedValue({ server: { ...failed, status: "ready", toolCount: 6, reason: null, attempts: 1 } });
  const { McpStatusPanel } = await import("../../shell/src/components/settings/sections/McpStatusPanel");
  render(<McpStatusPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(retry).toHaveBeenCalledWith({ serverId: "pg", includeDiagnostics: true }));
});
