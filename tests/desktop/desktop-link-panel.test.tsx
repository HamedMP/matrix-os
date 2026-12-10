// @vitest-environment jsdom
// The Terminal window's desktop link controls (spec 2716): nothing is linked
// before the device is paired in 2698's native dialog, the state main reports,
// an instant Turn off, and Turn on again after Stop.
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopLinkPanel } from "@desktop/renderer/src/features/terminal-window/DesktopLinkPanel";
import { useDesktopLink } from "@desktop/renderer/src/features/terminal-window/use-desktop-link";

const listeners = new Map<string, Array<(payload: unknown) => void>>();
const emit = (channel: string, payload: unknown) => act(() => { for (const listener of listeners.get(channel) ?? []) listener(payload); });
let replies: Record<string, unknown>;

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false; });
});
beforeEach(() => {
  listeners.clear();
  replies = { "desktop-link:status": { available: true, computers: [] }, "desktop-link:enable": { ok: true }, "desktop-link:disable": { ok: true }, "desktop-link:pair": { ok: true } };
  window.operator = {
    invoke: vi.fn(async (channel: string) => replies[channel]),
    on: (channel, callback) => {
      listeners.set(channel, [...(listeners.get(channel) ?? []), callback]);
      return () => listeners.set(channel, (listeners.get(channel) ?? []).filter((entry) => entry !== callback));
    },
  };
});
afterEach(() => cleanup());

function Harness({ runtimeSlot }: { runtimeSlot?: string } = {}) {
  const link = useDesktopLink();
  return <DesktopLinkPanel link={link} runtimeSlot={runtimeSlot} />;
}

describe("Desktop link panel", () => {
  it("does not show pairing while checking whether the desktop can share terminals, or when main says it cannot", async () => {
    let resolveStatus: (result: unknown) => void = () => undefined;
    const status = new Promise(resolve => { resolveStatus = resolve; });
    replies["desktop-link:status"] = status;
    render(<Harness />);
    expect(screen.queryByRole("button", { name: "Pair this device with your computer…" })).toBeNull();
    await act(async () => resolveStatus({ available: false, computers: [] }));
    expect(screen.queryByRole("region", { name: "Computers using this device" })).toBeNull();
  });

  it("shows and controls an owned link even while the Main connection remains visible", async () => {
    const runtimeSlot = "owned-0a1b2c3d";
    render(<Harness runtimeSlot={runtimeSlot} />);
    expect(await screen.findByRole("button", { name: "Pair this device with your computer…" })).toBeTruthy();
    emit("desktop-link:changed", { slot: "primary", computerName: "Main", state: "on" });
    emit("desktop-link:changed", { slot: runtimeSlot, computerName: "Owned computer", state: "on" });
    expect(screen.queryByText("Pair this device with your computer…")).toBeNull();
    expect(screen.getAllByRole("status").map((status) => status.textContent)).toEqual([
      "Main can use this device", "Owned computer can use this device",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Stop Owned computer using this device" }));
    await waitFor(() => expect(window.operator.invoke).toHaveBeenCalledWith("desktop-link:disable", { slot: runtimeSlot }));
  });
  it("links nothing itself: pairing happens in 2698's native dialog, which main opens", async () => {
    render(<Harness />);
    expect(screen.queryByRole("status")).toBeNull();
    const pairButton = await screen.findByRole("button", { name: "Pair this device with your computer…" });
    expect(pairButton.classList.contains("matrix-btn-ghost")).toBe(true);
    fireEvent.click(pairButton);
    await waitFor(() => expect(window.operator.invoke).toHaveBeenCalledWith("desktop-link:pair", {}));
    expect(window.operator.invoke).not.toHaveBeenCalledWith("desktop-link:enable", expect.anything());
  });

  it("clears the old account's paired computers and ignores a stale status response", async () => {
    replies["desktop-link:status"] = {
      available: true, computers: [{ slot: "primary", computerName: "Previous account", state: "off" }],
    };
    render(<Harness />);
    expect(await screen.findByRole("button", { name: "Let Previous account use this device" })).toBeTruthy();

    let resolveSignedOut!: (status: unknown) => void;
    replies["desktop-link:status"] = new Promise(resolve => { resolveSignedOut = resolve; });
    emit("auth:changed", { signedIn: false });
    expect(screen.queryByText(/Previous account/)).toBeNull();

    replies["desktop-link:status"] = { available: true, computers: [] };
    emit("auth:changed", { signedIn: true, handle: "different-account" });
    expect(await screen.findByRole("button", { name: "Pair this device with your computer…" })).toBeTruthy();
    await act(async () => resolveSignedOut({
      available: true, computers: [{ slot: "primary", computerName: "Previous account", state: "off" }],
    }));
    expect(screen.queryByText(/Previous account/)).toBeNull();
  });

  it("reports when main cannot open pairing and lets the owner retry", async () => {
    replies["desktop-link:pair"] = { ok: false };
    render(<Harness />);
    const pairButton = await screen.findByRole("button", { name: "Pair this device with your computer…" });
    fireEvent.click(pairButton);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Couldn't reach your computer. Try again.");
    expect(pairButton).toHaveProperty("disabled", false);

    replies["desktop-link:pair"] = { ok: true };
    fireEvent.click(pairButton);
    await waitFor(() => expect(pairButton).toHaveProperty("disabled", false));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows what main reports, turns the link off at once, and back on after Stop", async () => {
    render(<Harness />);
    await screen.findByRole("region", { name: "Computers using this device" });
    emit("desktop-link:changed", { slot: "primary", computerName: "matrix-demo", state: "on" });
    expect(screen.getByRole("status").textContent).toBe("matrix-demo can use this device");
    expect(screen.queryByText("Pair this device with your computer…")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop matrix-demo using this device" }));
    await waitFor(() => expect(window.operator.invoke).toHaveBeenCalledWith("desktop-link:disable", { slot: "primary" }));
    emit("desktop-link:changed", { slot: "primary", computerName: "matrix-demo", state: "off" });
    fireEvent.click(screen.getByRole("button", { name: "Let matrix-demo use this device" }));
    await waitFor(() => expect(window.operator.invoke).toHaveBeenCalledWith("desktop-link:enable", { slot: "primary", computerName: "matrix-demo" }));
  });

  it("offers pairing again once the computer removed this device, and ignores malformed reports", async () => {
    replies["desktop-link:enable"] = { ok: false, reason: "not_paired" };
    render(<Harness />);
    await screen.findByRole("region", { name: "Computers using this device" });
    emit("desktop-link:changed", { slot: "primary", state: "on" });
    expect(screen.queryByRole("status")).toBeNull();
    emit("desktop-link:changed", { slot: "primary", computerName: "matrix-demo", state: "removed" });
    expect(screen.getByRole("status").textContent).toBe("matrix-demo is no longer paired with this device");
    expect(screen.queryByRole("button", { name: /matrix-demo using this device/ })).toBeNull();
    expect(screen.getByText("Pair this device with your computer…")).toBeTruthy();
    emit("desktop-link:changed", { slot: "primary", computerName: "matrix-demo", state: "off" });
    fireEvent.click(screen.getByRole("button", { name: "Let matrix-demo use this device" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "This device isn't paired with your computer any more. Pair it again.");
  });
});
