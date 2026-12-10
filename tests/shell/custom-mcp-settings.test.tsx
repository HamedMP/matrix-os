// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CustomMcpServersPanel } from "../../shell/src/components/settings/sections/CustomMcpServersPanel";

/** Connected MCP rows keep their tools collapsed; open every row before touching tool policy or diagnostics. */
async function expandTools(): Promise<void> {
  for (const toggle of await screen.findAllByRole("button", { name: /^\d+ tools? for / })) {
    if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  }
}

describe("Canvas Custom MCP management", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows unavailable and retries without discarding the form", async () => {
    const listResponses = [Response.json({ error: "custom_mcp_unavailable" }, { status: 503 }), Response.json([])];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => String(input).endsWith("/api/mcp-servers/catalog")
      ? Response.json({ presets: [] })
      : listResponses.shift()!);
    render(<CustomMcpServersPanel />);
    fireEvent.change(screen.getByLabelText("MCP server name"), { target: { value: "Research" } });
    fireEvent.change(screen.getByLabelText("MCP server URL"), { target: { value: "https://example.com/mcp" } });
    // Lead 3g.19: one outage reads one way across the MCP page ("… are unavailable right now." + Retry).
    expect((await screen.findByRole("alert")).textContent).toContain("MCP servers are unavailable right now.");
    expect(screen.getByRole("button", { name: "Add MCP server" }).matches(":disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect((screen.getByLabelText("MCP server name") as HTMLInputElement).value).toBe("Research");
    expect(screen.getByRole("button", { name: "Add MCP server" }).matches(":disabled")).toBe(false);
  });

  it("fails safely when the server list response is malformed", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ servers: [] }));

    render(<CustomMcpServersPanel />);

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not load Custom MCP servers.",
    );
  });

  it("serializes rapid tool edits onto the latest optimistic revision", async () => {
    let releaseFirstPatch!: () => void;
    const firstPatchGate = new Promise<void>((resolve) => { releaseFirstPatch = resolve; });
    let revision = 1;
    let server = {
      id: "6bc45f4b-cf18-43ac-a424-c199a43511f4",
      name: "Research",
      url: "https://mcp.acme.tools/mcp",
      authMode: "none",
      status: "disabled",
      enabled: false,
      revision,
      tools: [
        { name: "search", description: "", inputSchema: {}, approval: "always_ask", enabled: false },
        { name: "summarize", description: "", inputSchema: {}, approval: "always_ask", enabled: false },
      ],
    };
    const requests: Array<{ method: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const method = init?.method ?? "GET";
      if (method === "GET") return Response.json([server]);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ method, body });
      if (requests.length === 1) await firstPatchGate;
      revision += 1;
      server = { ...server, ...body, revision } as typeof server;
      return Response.json(server);
    });
    render(<CustomMcpServersPanel />);
    const checkboxes = (await expandTools(), await screen.findAllByRole("checkbox"));

    fireEvent.click(checkboxes[0]!);
    fireEvent.click(checkboxes[1]!);
    releaseFirstPatch();

    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]?.body).toMatchObject({
      revision: 2,
      tools: [
        { name: "search", enabled: true },
        { name: "summarize", enabled: true },
      ],
    });
  });

  it("rebases local policy edits after a revision conflict and retries once", async () => {
    let server = {
      id: "6bc45f4b-cf18-43ac-a424-c199a43511f4",
      name: "Research",
      url: "https://mcp.acme.tools/mcp",
      authMode: "none",
      status: "disabled",
      enabled: false,
      revision: 1,
      tools: [{ name: "search", description: "", inputSchema: {}, approval: "always_ask", enabled: false }],
    };
    let getCount = 0;
    const patchBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const method = init?.method ?? "GET";
      if (method === "GET") {
        getCount += 1;
        if (getCount === 2) server = { ...server, revision: 2 };
        return Response.json([server]);
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      patchBodies.push(body);
      if (patchBodies.length === 1) return Response.json({ error: "Revision conflict" }, { status: 409 });
      server = { ...server, ...body, revision: 3 } as typeof server;
      return Response.json(server);
    });
    render(<CustomMcpServersPanel />);

    fireEvent.click((await expandTools(), await screen.findAllByRole("checkbox"))[0]!);

    await waitFor(() => expect(patchBodies).toHaveLength(2));
    expect(patchBodies[1]).toMatchObject({
      revision: 2,
      tools: [{ name: "search", enabled: true, approval: "always_ask" }],
    });
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("persists a newer edit queued while a rebased retry fails", async () => {
    let releaseRetry!: () => void;
    const retryGate = new Promise<void>((resolve) => { releaseRetry = resolve; });
    let server = {
      id: "6bc45f4b-cf18-43ac-a424-c199a43511f4",
      name: "Research",
      url: "https://mcp.acme.tools/mcp",
      authMode: "none",
      status: "disabled",
      enabled: false,
      revision: 1,
      tools: [{ name: "search", description: "", inputSchema: {}, approval: "always_ask", enabled: false }],
    };
    let getCount = 0;
    const patchBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const method = init?.method ?? "GET";
      if (method === "GET") {
        getCount += 1;
        if (getCount === 2) server = { ...server, revision: 2 };
        return Response.json([server]);
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      patchBodies.push(body);
      if (patchBodies.length === 1) return Response.json({ error: "Revision conflict" }, { status: 409 });
      if (patchBodies.length === 2) {
        await retryGate;
        return Response.json({ error: "Temporary failure" }, { status: 503 });
      }
      server = { ...server, ...body, revision: 3 } as typeof server;
      return Response.json(server);
    });
    render(<CustomMcpServersPanel />);

    fireEvent.click((await expandTools(), await screen.findAllByRole("checkbox"))[0]!);
    await waitFor(() => expect(patchBodies).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("search approval"), { target: { value: "allow" } });
    releaseRetry();

    await waitFor(() => expect(patchBodies).toHaveLength(3));
    expect(patchBodies[2]).toMatchObject({
      revision: 2,
      tools: [{ name: "search", enabled: true, approval: "allow" }],
    });
  });
});

// Figma 3g.19 `3062:18339` (lead 21:45): Studio's MCP page has Core MCP / Connectors tabs. Core MCP shows your
// servers and "Add MCP by URL"; the "Your Matrix MCP" endpoint card and the preset gallery are on Connectors.
// Fault: the promo card and gallery crowding the core view.
describe("Studio MCP views", () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  const fetchEmpty = () => vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
    String(input).endsWith("/api/mcp-servers/catalog") ? Response.json({ presets: [] }) : Response.json([]));

  it("core: servers and Add MCP by URL, no endpoint card", async () => {
    fetchEmpty();
    render(<CustomMcpServersPanel view="core" />);
    expect(await screen.findByRole("heading", { name: "Add MCP by URL" })).toBeTruthy();
    expect(screen.getByLabelText("MCP server URL")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Your Matrix MCP" })).toBeNull();
  });

  it("opens on Core MCP and switches to Connectors", async () => {
    const { McpStudioPage } = await import("../../shell/src/components/settings/sections/McpStudioPage");
    render(<McpStudioPage core={<p>core view</p>} connectors={<p>connectors view</p>} />);
    expect(screen.getByRole("tab", { name: "Core MCP" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("core view")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Connectors" }));
    expect(screen.getByText("connectors view")).toBeTruthy();
    expect(screen.queryByText("core view")).toBeNull();
  });

  it("connectors: the endpoint card, no URL form", async () => {
    fetchEmpty();
    render(<CustomMcpServersPanel view="connectors" />);
    expect(await screen.findByRole("region", { name: "Your Matrix MCP" })).toBeTruthy();
    expect(screen.queryByLabelText("MCP server URL")).toBeNull();
  });
});
