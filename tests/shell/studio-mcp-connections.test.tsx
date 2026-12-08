// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../../shell/src/components/Settings.js";

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "owner" }),
  useUser: () => ({ isLoaded: true, user: { id: "owner" } }),
}));
vi.mock("@/hooks/useMatrixBillingAccess", () => ({
  useMatrixBillingAccess: () => ({ active: true, entitlement: null, accessReason: null }),
}));
vi.mock("@/components/UserButton", () => ({ UserButton: () => null }));
vi.mock("@/lib/websocket-auth", () => ({ buildAuthenticatedWebSocketUrl: async () => "ws://gateway.test/ws" }));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const services = [{ id: "google_drive", name: "Google Drive", description: "Files", icon: "drive" }];
const connections = [{
  id: "account-1", service: "google_drive", account_label: "Work Drive",
  account_email: "ada@example.com", status: "active", connected_at: "2026-12-08T10:00:00Z",
}];

function mockGateway(readConnections: () => Promise<Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/integrations/available")) return json({ services });
    if (url.endsWith("/api/integrations")) return readConnections();
    if (url.endsWith("/api/integrations/sync")) return json({ services: connections });
    if (url.endsWith("/api/mcp-servers/catalog")) return json({ presets: [] });
    if (url.endsWith("/api/mcp-servers")) return json([]);
    if (url.endsWith("/external-approvals")) return json({ approvals: [] });
    return json({});
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("Studio Settings connected services", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "all"));
  afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("shows the named connected account on MCP and reuses the reads in Connect apps", async () => {
    const fetchMock = mockGateway(async () => json({ connections }));
    render(<Settings open defaultSection="mcp" onOpenChange={vi.fn()} />);
    expect(await screen.findByText("Google Drive")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: /^Connected services/ })).toBeTruthy();
    expect(screen.getByText(/Work Drive/)).toBeTruthy();

    const nav = screen.getByRole("navigation", { name: "Settings" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Connect\s*\d/ }));
    fireEvent.click(within(nav).getByRole("button", { name: "Connect apps" }));
    expect(await screen.findByRole("heading", { name: "Connect Apps" })).toBeTruthy();
    expect(await screen.findByText(/ada@example.com/)).toBeTruthy();
    for (const endpoint of ["/api/integrations", "/api/integrations/available"]) {
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith(endpoint))).toHaveLength(1);
    }
  });

  it("shows the integrations loading state while the connection request is pending", async () => {
    const response = Promise.withResolvers<Response>();
    mockGateway(() => response.promise);
    render(<Settings open defaultSection="mcp" onOpenChange={vi.fn()} />);
    expect(await screen.findByText("Loading...")).toBeTruthy();
    await act(async () => { response.resolve(json({ connections })); });
    expect(await screen.findByText("Google Drive")).toBeTruthy();
  });

  it("shows the integrations error on MCP while preserving the server panel", async () => {
    mockGateway(async () => json({}, 500));
    render(<Settings open defaultSection="mcp" onOpenChange={vi.fn()} />);
    expect(await screen.findByText("Failed to load integrations")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "MCP servers" })).toBeTruthy();
  });
});
