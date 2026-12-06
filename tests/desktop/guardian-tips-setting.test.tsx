// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GuardianTipsSetting from "../../desktop/src/renderer/src/features/settings/sections/GuardianTipsSetting";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";

// Electron Desktop Settings -> System -> Notifications -> Setup tips.

const toggle = () => screen.getByRole("switch", { name: "Setup tips" });

function bind(runtime: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> }) {
  const forRuntime = vi.fn(() => runtime);
  useConnection.setState({ api: { forRuntime } as never, runtimeSlot: "primary" });
  return forRuntime;
}

describe("Electron Desktop Guardian setup tips setting", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useConnection.setState({ api: null });
  });

  it("reads the active runtime's state and mutes it from the switch", async () => {
    const runtime = { get: vi.fn(async () => ({ muted: false, messagesToday: 0 })), post: vi.fn(async () => ({ muted: true })) };
    const forRuntime = bind(runtime);
    render(<GuardianTipsSetting />);
    expect(screen.getByText("Matrix may send tips when setup gets stuck.")).toBeTruthy();
    await waitFor(() => expect(toggle().hasAttribute("disabled")).toBe(false));
    expect(forRuntime).toHaveBeenCalledWith("primary");
    expect(runtime.get).toHaveBeenCalledWith("/api/guardian/state", { signal: expect.any(AbortSignal), cache: "no-store" });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    // The shared @matrix-os/ui switch, not a desktop-only copy: a focusable button that the web setting renders too.
    expect(toggle().getAttribute("data-slot")).toBe("setup-tips-switch");
    expect(toggle().tagName).toBe("BUTTON");
    expect(toggle().className).toContain("no-drag");
    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await act(async () => {});
    expect(runtime.post).toHaveBeenCalledWith("/api/guardian/mute", { muted: true }, { signal: expect.any(AbortSignal) });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  it("reverts with a generic error when the change fails", async () => {
    const runtime = {
      get: vi.fn(async () => ({ muted: false, messagesToday: 0 })),
      post: vi.fn(async () => { throw Object.assign(new Error("Server error"), { httpStatus: 500, detail: "pg_down" }); }),
    };
    bind(runtime);
    render(<GuardianTipsSetting />);
    await waitFor(() => expect(toggle().hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle());
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't update setup tips. Try again.");
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  it.each([404, 503])("hides when the computer has no Guardian (%i)", async (httpStatus) => {
    bind({ get: vi.fn(async () => { throw Object.assign(new Error("x"), { httpStatus }); }), post: vi.fn() });
    const { container } = render(<GuardianTipsSetting />);
    await waitFor(() => expect(container.textContent).toBe(""));
  });
});
