// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiToken } from "@matrix-os/contracts/public-api";
import { ConnectAgentSection, tokenRowDetail } from "../../packages/ui/src/connect-agent";

const NOW = Date.parse("2026-12-08T03:00:00Z");
const token = (over: Partial<ApiToken> = {}): ApiToken => ({
  id: "tok_aaaaaaaaaaaaaaaaaaaa", name: "Claude Code on This computer", bundle: "terminals", scopes: ["terminal.list"], computers: ["primary", "build"],
  audience: "user", last4: "3f9a", createdAt: "2026-12-07T03:00:00Z", expiresAt: "2027-01-06T03:00:00Z", lastUsedAt: "2026-12-08T02:58:00Z", revokedAt: null, ...over,
});
const computers = [{ slot: "primary", label: "Main computer" }, { slot: "build", label: "build-server" }];
const base = { now: NOW, platformUrl: "https://app.example", computers, onCreate: vi.fn(), onRevoke: vi.fn() };
afterEach(cleanup);

describe("Connect your agent (22.1/22.2)", () => {
  it("describes rows by scope bundle, computers, expiry and last use; expired rows say so", () => {
    expect(tokenRowDetail(token(), NOW, (slot) => computers.find((c) => c.slot === slot)!.label))
      .toBe("Terminals · Main computer, build-server · expires in 29 days · used 2 min ago");
    expect(tokenRowDetail(token({ expiresAt: "2026-12-01T00:00:00Z" }), NOW)).toMatch(/· expired Dec 1$/);
  });

  it("defaults a new token to Read-only, one computer and 30 days, shows the secret once, and lists the masked token in the config", async () => {
    const onCreate = vi.fn(async () => ({ token: token({ id: "tok_bbbbbbbbbbbbbbbbbbbb" }), secret: `mtx_live_${"q".repeat(52)}1234abcd` }));
    render(<ConnectAgentSection {...base} tokens={[token()]} onCreate={onCreate} />);
    expect(screen.getByLabelText("Agent config").textContent).toContain("mtx_live_····3f9a");
    fireEvent.click(screen.getByText("New token"));
    fireEvent.change(screen.getByPlaceholderText("Claude Code on This computer"), { target: { value: "CI" } });
    await act(async () => { fireEvent.click(screen.getByText("Create token")); });
    expect(onCreate).toHaveBeenCalledWith({ name: "CI", bundle: "read_only", computers: ["primary"], expiresInDays: 30 });
    expect(screen.getByText("Copy this token now. It is shown once.")).toBeTruthy();
    expect(screen.getByLabelText("Agent config").textContent).toContain("1234abcd");
    fireEvent.click(screen.getByText("Done"));
    expect(screen.queryByText("Copy this token now. It is shown once.")).toBeNull();
  });

  // Fault: a failed create clears what the person typed; a revoke clears the row before the server confirms.
  it("keeps the inputs after a failed create and the row until revoke is confirmed", async () => {
    const onCreate = vi.fn(async () => { throw new Error("Too many new tokens today"); });
    let confirm!: () => void;
    const onRevoke = vi.fn(() => new Promise<void>((resolve) => { confirm = resolve; }));
    render(<ConnectAgentSection {...base} tokens={[token()]} onCreate={onCreate} onRevoke={onRevoke} />);
    fireEvent.click(screen.getByText("New token"));
    fireEvent.change(screen.getByPlaceholderText("Claude Code on This computer"), { target: { value: "Keep me" } });
    await act(async () => { fireEvent.click(screen.getByText("Create token")); });
    expect(screen.getByRole("alert").textContent).toBe("Too many new tokens today");
    expect((screen.getByPlaceholderText("Claude Code on This computer") as HTMLInputElement).value).toBe("Keep me");
    fireEvent.click(screen.getByLabelText("Revoke Claude Code on This computer"));
    fireEvent.click(screen.getByText("Revoke"));
    expect(onRevoke).toHaveBeenCalledWith("tok_aaaaaaaaaaaaaaaaaaaa");
    expect(screen.getByText("Revoke now?")).toBeTruthy();
    await act(async () => { confirm(); });
    expect(screen.queryByText("Revoke now?")).toBeNull();
  });

  it("shows empty, offline and expired states", () => {
    const { rerender } = render(<ConnectAgentSection {...base} tokens={[]} />);
    expect(screen.getByText("No tokens yet")).toBeTruthy();
    rerender(<ConnectAgentSection {...base} tokens={[token({ expiresAt: "2026-12-01T00:00:00Z" })]} offline />);
    expect(screen.getByText("Expired")).toBeTruthy();
    expect(screen.getByLabelText("Delete Claude Code on This computer")).toBeTruthy();
    expect((screen.getByText("New token") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Connect your agent while the public API is off (E14)", () => {
  it("explains that connecting agents is off and that tokens are kept", async () => {
    const { ConnectAgentDisabled } = await import("../../packages/ui/src/connect-agent");
    const { render: draw, screen: view } = await import("@testing-library/react");
    draw(<ConnectAgentDisabled />);
    expect(view.getByRole("status").textContent).toContain("Connecting agents is off right now");
    expect(view.getByRole("status").textContent).toContain("Your tokens are kept");
  });
});
