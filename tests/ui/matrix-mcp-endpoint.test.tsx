// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MATRIX_MCP_ENDPOINT, matrixMcpEndpointUrl } from "../../packages/ui/src/integrations/matrix-mcp-endpoint.js";
import { MatrixMcpEndpointCard } from "../../packages/ui/src/integrations/MatrixMcpEndpointCard.js";
import { McpServiceLogo, McpServiceLogoStack } from "../../packages/ui/src/integrations/McpServiceLogo.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("matrixMcpEndpointUrl", () => {
  // Fault: a local dev, VPS, or look-alike origin ends up in the URL users paste into their MCP clients.
  it("uses the platform origin only for https Matrix hosts", () => {
    expect(matrixMcpEndpointUrl("https://app.matrix-os.com")).toBe("https://app.matrix-os.com/mcp");
    expect(matrixMcpEndpointUrl("https://preview-12.matrix-os.com/vm/alice")).toBe("https://preview-12.matrix-os.com/mcp");
    expect(matrixMcpEndpointUrl("http://app.matrix-os.com")).toBe(DEFAULT_MATRIX_MCP_ENDPOINT);
    expect(matrixMcpEndpointUrl("https://matrix-os.com.evil.example")).toBe(DEFAULT_MATRIX_MCP_ENDPOINT);
    expect(matrixMcpEndpointUrl("http://localhost:3000")).toBe(DEFAULT_MATRIX_MCP_ENDPOINT);
    expect(matrixMcpEndpointUrl("not a url")).toBe(DEFAULT_MATRIX_MCP_ENDPOINT);
    expect(matrixMcpEndpointUrl(null)).toBe(DEFAULT_MATRIX_MCP_ENDPOINT);
  });
});

describe("MatrixMcpEndpointCard", () => {
  it("copies the endpoint and shows setup for the chosen client", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    render(<MatrixMcpEndpointCard endpointUrl="https://app.matrix-os.com/mcp" connectedServices={[{ presetId: "linear", name: "Linear" }]} />);

    expect(screen.getByText("Routes to 1 MCP server")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy Matrix MCP URL" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://app.matrix-os.com/mcp"));

    expect(screen.getByRole("tabpanel").textContent).toContain("claude mcp add --transport http matrix https://app.matrix-os.com/mcp");
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByRole("tabpanel").textContent).toContain("codex mcp add matrix --url https://app.matrix-os.com/mcp");
  });

  it("uses the Studio selection fill without a ring on the active client", () => {
    render(<MatrixMcpEndpointCard endpointUrl="https://app.matrix-os.com/mcp" connectedServices={[]} />);
    const claude = screen.getByRole("tab", { name: "Claude Code" }) as HTMLButtonElement;
    const codex = screen.getByRole("tab", { name: "Codex" }) as HTMLButtonElement;
    expect(claude.getAttribute("aria-selected")).toBe("true");
    expect(claude.style.background).toContain("--studio-selected-bg");
    expect(claude.style.boxShadow).toBe("");
    fireEvent.click(codex);
    expect(claude.style.background).toBe("transparent");
    expect(codex.getAttribute("aria-selected")).toBe("true");
    expect(codex.style.background).toContain("--studio-selected-bg");
    expect(codex.style.boxShadow).toBe("");
  });

  // Fault: a denied clipboard (sandboxed or unfocused window) throws out of the click handler.
  it("reports a failed copy instead of throwing", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn(async () => { throw new DOMException("denied", "NotAllowedError"); }) } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<MatrixMcpEndpointCard endpointUrl="https://app.matrix-os.com/mcp" connectedServices={[]} />);
    expect(screen.getByText("No MCP servers yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy Matrix MCP URL" }));
    expect(await screen.findByText("Copy failed")).toBeTruthy();
    warn.mockRestore();
  });
});

describe("McpServiceLogo", () => {
  it("draws the catalog brand mark and falls back to a monogram for custom servers", () => {
    const { container, rerender } = render(<McpServiceLogo presetId="linear" name="Linear" />);
    expect(container.querySelector("[data-mcp-logo='linear'] path")).toBeTruthy();
    rerender(<McpServiceLogo presetId="__proto__" name="research tools" />);
    expect(container.querySelector("[data-mcp-logo='fallback']")?.textContent).toBe("R");
  });

  // Fault: connected apps carry only a display name, so the endpoint card showed first letters instead of logos.
  it("matches a name-only service to its brand mark and shows each service once", () => {
    const { container } = render(<McpServiceLogoStack services={[{ name: "Gmail" }, { name: "Gmail" }, { name: "Google Drive" }]} />);
    expect(container.querySelectorAll("[data-mcp-logo='gmail']")).toHaveLength(1);
    expect(container.querySelector("[data-mcp-logo='google_drive'] path")).toBeTruthy();
  });
});
