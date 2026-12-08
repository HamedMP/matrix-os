// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Spec 2792 LC-26, Electron Desktop. User outcome: System shows this app's
// version and update state next to the connected computer's. Faults caught:
// the desktop row missing on Electron, the app version shown as the
// computer's, a ready desktop update without a way to install it.
vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async (channel: string) => {
    if (channel === "app:get-version") return { version: "0.1.33", source: null, channel: "stable" };
    if (channel === "update:get-state") return { status: "ready", version: "0.1.34", release: { version: "0.1.34", notes: "" } };
    return { ok: true };
  }),
}));
vi.mock("../../desktop/src/renderer/src/features/settings/sections/SystemSection", () => ({ default: () => <p>Electron system details</p> }));
vi.mock("../../desktop/src/renderer/src/stores/connection", () => {
  const api = {
    get: vi.fn(async (path: string) => path === "/api/system/info"
      ? { updateChannel: "stable", release: { version: "v2026.12.07-2291" } }
      : { updateAvailable: false, latest: null }),
    post: vi.fn(async () => ({})),
  };
  return { useConnection: (select: (state: { api: typeof api }) => unknown) => select({ api }) };
});

afterEach(cleanup);

describe("Electron System page", () => {
  it("shows the app and the computer side by side", async () => {
    const { default: SystemStudioPage } = await import("../../desktop/src/renderer/src/features/settings/sections/SystemStudioPage");
    render(<SystemStudioPage />);
    const versions = await screen.findByRole("region", { name: "Versions" });
    expect(await within(versions).findByText("0.1.33 → 0.1.34 ready")).toBeTruthy();
    expect(within(versions).getByText("v2026.12.07-2291 · up to date")).toBeTruthy();
    expect(within(versions).getByRole("button", { name: "Restart to update" })).toBeTruthy();
    expect(within(versions).queryByRole("button", { name: "Update" })).toBeNull();
    expect(screen.getByText("Electron system details")).toBeTruthy();
  });
});
