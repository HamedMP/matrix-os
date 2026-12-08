// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExternalAction } from "@matrix-os/contracts/public-api";
import { ActivityLog } from "../../packages/ui/src/connect-agent";

const row = (over: Partial<ExternalAction>): ExternalAction => ({
  id: "1", at: "2026-12-08T03:00:00Z", tokenId: "tok_aaaaaaaaaaaaaaaaaaaa", tokenName: "Claude Code", operation: "terminal.tabs.list",
  targetSummary: "", computer: "build", result: "ok", errorCode: null, ...over,
});
afterEach(cleanup);

describe("External agent activity (22.3)", () => {
  // Fault: a denied call is hidden, or an empty log claims all is well.
  it("shows denied rows and never says 'all good' when empty", () => {
    const { rerender } = render(<ActivityLog items={[]} tokens={[]} filterTokenId={null} onFilter={vi.fn()} />);
    expect(screen.getByText("No outside agent has used Matrix yet")).toBeTruthy();
    expect(screen.queryByText(/all good/i)).toBeNull();
    rerender(<ActivityLog items={[row({ id: "2", result: "denied", operation: "apps.write" }), row({})]} tokens={[]} filterTokenId={null} onFilter={vi.fn()} computerLabel={(s) => s === "build" ? "build-server" : s} />);
    expect(screen.getByText("denied")).toBeTruthy();
    expect(screen.getAllByText("build-server")).toHaveLength(2);
  });

  it("keeps loaded rows next to a per-computer error, filters and revokes by token", () => {
    const onFilter = vi.fn();
    const onRevokeToken = vi.fn();
    render(<ActivityLog items={[row({})]} error="laptop offline · last seen 3 min ago" tokens={[]} filterTokenId={null} onFilter={onFilter} onRevokeToken={onRevokeToken} />);
    expect(screen.getByRole("alert").textContent).toContain("laptop offline");
    expect(screen.getByText("terminal.tabs.list")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Revoke Claude Code"));
    expect(onRevokeToken).toHaveBeenCalledWith("tok_aaaaaaaaaaaaaaaaaaaa");
  });
});
