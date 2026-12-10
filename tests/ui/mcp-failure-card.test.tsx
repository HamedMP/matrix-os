// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpServerSummarySchema, type McpServerSummary } from "@matrix-os/contracts/public-api/mcp";
import { McpServerStatus, redactLogLine } from "../../packages/ui/src/mcp-settings";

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
