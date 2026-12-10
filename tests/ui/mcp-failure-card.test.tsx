// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpServerSummarySchema, type McpServerSummary } from "@matrix-os/contracts/public-api/mcp";
import { McpServerStatus, redactLogLine, type McpBuiltin } from "../../packages/ui/src/mcp-settings";

afterEach(cleanup);
const server = (over: Partial<McpServerSummary> = {}): McpServerSummary => McpServerSummarySchema.parse({
  id: "srv_1", name: "Linear", host: "mcp.linear.app", status: "ready", enabled: true, toolCount: 4, reason: null, ...over,
});

describe("MCP status and failure card (A5)", () => {
  // Fault: an unreachable server reads "0 tools" and looks healthy-but-empty.
  it("shows a failed server as unavailable, never as 0 tools", () => {
    render(<McpServerStatus coreToolCount={31} servers={[server(), server({ id: "srv_2", name: "Notes", status: "unavailable", toolCount: null, reason: "unreachable" })]} onRetry={vi.fn()} />);
    expect(screen.getByText("31 tools")).toBeTruthy();
    expect(screen.getByText("4 tools")).toBeTruthy();
    const card = screen.getByTestId("mcp-server-srv_2");
    expect(card.textContent).toContain("Failed");
    expect(card.textContent).not.toMatch(/\b0 tools\b/);
    // Lead 3g.19: Figma's voice ("Exited: … Tools paused."), generic to any server.
    expect(card.textContent).toContain("Exited: Matrix can't reach the server. Tools paused.");
  });

  // Lead 3g.19 (gallery c9de78e566): a failed server is its own card (title, Failed pill, reason, log with the error
  // line in red, Retry filled, Copy log), outside the Matrix MCP list. Edit config / Turn off show only when the host
  // can do them. Fault: the failure buried as a row inside the built-in card.
  it("draws a failed server as its own card with its log and actions", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const onTurnOff = vi.fn();
    render(<McpServerStatus coreToolCount={19} onTurnOff={onTurnOff}
      servers={[server(), server({ id: "pg", name: "postgres", host: null, status: "unavailable", toolCount: null, reason: "unreachable" })]}
      logs={{ pg: ["14:02:11 starting mcp-postgres (stdio)", "14:02:12 connect ECONNREFUSED 127.0.0.1:5432", "14:02:12 exited with code 1 · retry 3/3"] }} onRetry={vi.fn()} />);
    const failure = screen.getByRole("region", { name: "postgres stopped" });
    expect(screen.getByRole("region", { name: "Matrix MCP" }).contains(failure)).toBe(false);
    expect(failure.querySelector(".st-pill")?.textContent).toBe("Failed");
    // Lead nit: only the error line is red, not the exit line that follows it.
    const red = [...failure.querySelectorAll(".mx-mcp-failure__log-error")].map((line) => line.textContent);
    expect(red).toEqual([expect.stringContaining("ECONNREFUSED")]);
    expect(screen.getByRole("button", { name: "Retry" }).closest(".st-btn")?.getAttribute("data-variant")).toBe("primary");
    fireEvent.click(screen.getByRole("button", { name: "Copy log" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("ECONNREFUSED")));
    expect(screen.queryByRole("button", { name: "Edit config" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect(onTurnOff).toHaveBeenCalledWith("pg");
  });

  // Fault: a key or a home path from a server log reaches the screen.
  it("redacts keys, bearer tokens and home paths in log lines", () => {
    render(<McpServerStatus coreToolCount={null} servers={[server({ status: "unavailable", toolCount: null, reason: "unreachable" })]}
      logs={{ srv_1: ["spawn /home/hamed/.local/bin/mcp failed", "auth with sk-live-abcdef123456 refused", "Authorization: Bearer eyJhbGciOi.x.y"] }} onRetry={vi.fn()} />);
    const log = screen.getByLabelText("Recent log").textContent ?? "";
    expect(log).not.toContain("sk-live-abcdef123456");
    expect(log).not.toContain("/home/hamed");
    expect(log).not.toContain("eyJhbGciOi");
    expect(log).toContain("[key]");
    expect(log).toContain("[path]");
    expect(redactLogLine("C:\\Users\\nima\\secrets.txt")).toBe("[path]");
  });

  it("Retry calls mcp.servers.retry and shows the new state", async () => {
    const onRetry = vi.fn().mockResolvedValue(server({ toolCount: 7 }));
    render(<McpServerStatus coreToolCount={31} servers={[server({ status: "unavailable", toolCount: null, reason: "unreachable" })]} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledWith("srv_1");
    await waitFor(() => expect(screen.getByText("7 tools")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("offers no Retry where retrying cannot help", () => {
    render(<McpServerStatus coreToolCount={31} servers={[server({ status: "auth_required", reason: "auth_expired" })]} onRetry={vi.fn()} />);
    expect(screen.getByText("Sign-in expired")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

// WS-2 proposal (requests/ws2-fid-settings-mcp-controls.md, Figma 3g.19): the four built-in servers are rows of the
// Matrix MCP card with an on/off switch (idempotent set); an unavailable one can't be switched; a failed set rolls
// back and says so. The failure title counts attempts when the gateway reports them.
// Faults: a toggle that keeps its optimistic state after a failed save; an unavailable server offered as switchable.
describe("Built-in MCP servers and diagnostics (3g.19)", () => {
  const builtin = (id: McpBuiltin["id"], over: Partial<McpBuiltin> = {}): McpBuiltin => ({
    id, name: id, description: `${id} tools`, enabled: true, toolCount: 5, status: "ready", ...over,
  });

  it("lists the built-ins with switches and saves an idempotent set", async () => {
    const onToggle = vi.fn(async (id: McpBuiltin["id"], enabled: boolean) => builtin(id, { enabled, status: enabled ? "ready" : "disabled" }));
    render(<McpServerStatus coreToolCount={19} servers={[]} onRetry={vi.fn()} builtins={{
      items: [builtin("matrix-core", { toolCount: 19 }), builtin("matrix-browser"), builtin("matrix-memory", { status: "unavailable", toolCount: null, enabled: false })],
      onToggle,
    }} />);
    const card = screen.getByRole("region", { name: "Matrix MCP" });
    expect(card.textContent).toContain("19 tools");
    const browser = screen.getByRole("switch", { name: "matrix-browser" });
    expect(browser.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: "matrix-memory" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(browser);
    await waitFor(() => expect(onToggle).toHaveBeenCalledWith("matrix-browser", false));
    await waitFor(() => expect(screen.getByRole("switch", { name: "matrix-browser" }).getAttribute("aria-checked")).toBe("false"));
  });

  it("rolls a failed toggle back and says it couldn't save", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<McpServerStatus coreToolCount={19} servers={[]} onRetry={vi.fn()} builtins={{
      items: [builtin("matrix-agents")], onToggle: vi.fn(async () => { throw new Error("down"); }),
    }} />);
    fireEvent.click(screen.getByRole("switch", { name: "matrix-agents" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Couldn't save. Try again.");
    expect(screen.getByRole("switch", { name: "matrix-agents" }).getAttribute("aria-checked")).toBe("true");
  });

  // Fault: Turn off fails (stale revision, offline) and the card looks as if nothing was asked.
  it("says so when Turn off doesn't go through, and keeps the button usable", async () => {
    const onTurnOff = vi.fn(async () => { throw new Error("down"); });
    render(<McpServerStatus coreToolCount={19} onRetry={vi.fn()} onTurnOff={onTurnOff}
      servers={[server({ id: "pg", name: "postgres", status: "unavailable", toolCount: null, reason: "unreachable" })]} />);
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't turn it off. Try again.");
    expect(screen.getByRole("button", { name: "Turn off" }).hasAttribute("disabled")).toBe(false);
  });

  it("counts attempts in the failure title when the gateway reports them", () => {
    render(<McpServerStatus coreToolCount={19} onRetry={vi.fn()}
      servers={[{ ...server({ id: "pg", name: "postgres", status: "unavailable", toolCount: null, reason: "unreachable" }), attempts: 3 } as McpServerSummary]} />);
    expect(screen.getByRole("region", { name: "postgres stopped after 3 tries" })).toBeTruthy();
  });
});

describe("MCP status list refresh", () => {
  // Fault: after a Retry, a refreshed list keeps showing the old retry result.
  it("replaces a row's retry result when a new list arrives", async () => {
    const failed = server({ status: "unavailable", toolCount: null, reason: "unreachable" });
    const onRetry = vi.fn().mockResolvedValue(server({ toolCount: 7 }));
    const { rerender } = render(<McpServerStatus coreToolCount={31} servers={[failed]} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText("7 tools")).toBeTruthy());
    rerender(<McpServerStatus coreToolCount={31} servers={[{ ...failed }]} onRetry={onRetry} />);
    expect(screen.queryByText("7 tools")).toBeNull();
    expect(screen.getByTestId("mcp-server-srv_1").textContent).toContain("Failed");
  });
});

// Figma 12.1 `3077:28359`: Core MCP is a built-in row that reads Running; a failed list of connected servers is a
// quiet line inside the card. Fault: the list error sat in red under a healthy Core MCP card, reading as Core down.
describe("Matrix MCP card", () => {
  it("keeps Core MCP Running and scopes a list failure to connected servers", () => {
    render(<McpServerStatus coreToolCount={19} servers={null} error="This is unavailable right now" onRetry={vi.fn()} />);
    const card = screen.getByRole("region", { name: "Matrix MCP" });
    expect(card.textContent).toContain("matrix-core");
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("19 tools")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Connected servers are unavailable right now.");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
