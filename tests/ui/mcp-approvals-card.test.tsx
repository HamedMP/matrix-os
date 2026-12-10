// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpApprovalsCard } from "../../packages/ui/src/mcp-settings/McpApprovalsCard";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const saved = (patch: Record<string, unknown> = {}) => ({ revision: 2, askWrites: true, autoReadOnly: true, coordinators: false, ...patch });

// Figma 3g.19 Approvals (WS-15 f6ac8ae4ff: GET/PUT /api/studio/mcp-approvals on the owner's Main gateway).
// Faults: a write without its base revision, a whole-object write clobbering another field, a lost conflict,
// a refused session shown as a retryable failure.
describe("McpApprovalsCard", () => {
  it("shows the three switches and saves only the changed field with the base revision", async () => {
    const save = vi.fn(async () => saved({ revision: 3, coordinators: true }));
    render(<McpApprovalsCard load={async () => saved()} save={save} />);
    expect((await screen.findByRole("switch", { name: "Ask before tools that write" })).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: "Auto-approve read-only tools" }).getAttribute("aria-checked")).toBe("true");
    const coordinators = screen.getByRole("switch", { name: "Let coordinators approve for their workers" });
    expect(coordinators.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(coordinators);
    await waitFor(() => expect(save).toHaveBeenCalledWith({ baseRevision: 2, changes: { coordinators: true } }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Let coordinators approve for their workers" }).getAttribute("aria-checked")).toBe("true"));
  });

  it("re-reads on a conflict and says it changed elsewhere", async () => {
    const load = vi.fn().mockResolvedValueOnce(saved()).mockResolvedValue(saved({ revision: 4, askWrites: false }));
    const save = vi.fn(async () => { throw Object.assign(new Error("conflict"), { status: 409 }); });
    render(<McpApprovalsCard load={load} save={save} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Auto-approve read-only tools" }));
    expect(await screen.findByText("Changed on another device. Showing the latest.")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("switch", { name: "Ask before tools that write" }).getAttribute("aria-checked")).toBe("false"));
  });

  it("reads a refused session as unavailable, and a transient failure with Retry", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const refused = render(<McpApprovalsCard load={async () => { throw Object.assign(new Error("forbidden"), { status: 403 }); }} save={vi.fn()} />);
    expect(await screen.findByText("Approval settings are unavailable right now.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    refused.unmount();
    const load = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(saved());
    render(<McpApprovalsCard load={load} save={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("switch", { name: "Ask before tools that write" })).toBeTruthy();
  });
});
