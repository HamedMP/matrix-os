// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SystemPage, systemVersionRows } from "../../../packages/ui/src/settings/system/SystemPage";

// Spec 2792 LC-26 (Figma 3g.18). User outcome: one System page shows the
// desktop app and the computer versions side by side, the update channel,
// and diagnostics; heavy actions ask first. Faults caught: an Update button
// with nothing to install, a desktop row on Web, an owner-managed computer
// offered an update it cannot install, a restart without confirmation, a
// raw failure shown to the user.
afterEach(cleanup);

const computer = { name: "Main computer", version: "v2026.12.05-2277", availableVersion: "v2026.12.07-2291", managedByOwner: false };

describe("System page", () => {
  it("shows both versions side by side, and Update only where there is one", () => {
    render(<SystemPage desktop={{ version: "0.1.33", state: "up-to-date" }} computer={computer} channel="stable" onUpdateComputer={async () => undefined} />);
    const versions = screen.getByRole("region", { name: "Versions" });
    expect(within(versions).getByText("Desktop app")).toBeTruthy();
    expect(within(versions).getByText("0.1.33 · up to date")).toBeTruthy();
    expect(within(versions).getByText("Latest")).toBeTruthy();
    expect(within(versions).getByText("v2026.12.05-2277 → v2026.12.07-2291 available")).toBeTruthy();
    expect(within(versions).getAllByRole("button", { name: "Update" })).toHaveLength(1);
    expect(screen.getByText("Stable")).toBeTruthy();
  });

  it("has no desktop row on Web and no Update when the computer is current or owner-managed", () => {
    const { rerender } = render(<SystemPage desktop={null} computer={{ ...computer, availableVersion: null }} channel="canary" onUpdateComputer={async () => undefined} />);
    expect(screen.queryByText("Desktop app")).toBeNull();
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
    expect(screen.getByText("Canary")).toBeTruthy();
    rerender(<SystemPage desktop={null} computer={{ ...computer, managedByOwner: true }} channel="stable" onUpdateComputer={async () => undefined} />);
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
    expect(screen.getByText(/managed by its owner/i)).toBeTruthy();
  });

  it("installs the computer update once and reports a failure in plain words", async () => {
    let fail = true;
    const onUpdate = vi.fn(async () => { if (fail) throw new Error("ENOSPC /opt/matrix/app"); });
    render(<SystemPage desktop={null} computer={computer} channel="stable" onUpdateComputer={onUpdate} />);
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    fireEvent.click(screen.getByRole("button", { name: /Update|Updating/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not start the update. Try again."));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("ENOSPC");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await waitFor(() => expect(screen.getByText("Updating…")).toBeTruthy());
  });

  it("asks before restarting, and only offers rows the surface supports", async () => {
    const onRestart = vi.fn(async () => undefined);
    const { rerender } = render(<SystemPage desktop={null} computer={computer} channel="stable" onExport={() => undefined} onRestart={onRestart} />);
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(onRestart).not.toHaveBeenCalled();
    expect(within(screen.getByRole("group", { name: "Restart" })).getByText("Restart this computer now?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    await waitFor(() => expect(onRestart).toHaveBeenCalledTimes(1));
    rerender(<SystemPage desktop={null} computer={computer} channel="stable" />);
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
  });

  it("keeps the full details one click away", () => {
    render(<SystemPage desktop={null} computer={computer} channel="stable" details={<p>Private network</p>} />);
    const summary = screen.getByText("Details and repair");
    expect(summary.closest("details")?.open).toBe(false);
    expect(screen.getByText("Private network")).toBeTruthy();
  });

  it("derives desktop states without inventing a version", () => {
    expect(systemVersionRows({ version: "0.1.33", state: "ready", availableVersion: "0.1.34" }, { ...computer, version: null })).toEqual([
      { id: "desktop", label: "Desktop app", detail: "0.1.33 → 0.1.34 ready", badge: null, action: "restart-desktop" },
      { id: "computer", label: "Main computer", detail: "Version unknown → v2026.12.07-2291 available", badge: null, action: "update-computer" },
    ]);
  });
});

describe("System summary loader", () => {
  it("reads the channel and the available release, and survives a failed update check", async () => {
    const { loadSystemSummary, startComputerUpdate } = await import("../../../packages/ui/src/settings/system/system-client");
    const get = vi.fn(async (path: string) => {
      if (path === "/api/system/info") return { updateChannel: "canary", release: { version: "v2026.12.05-2277", channel: "stable" } };
      return { updateAvailable: true, latest: { version: "v2026.12.07-2291" }, managedByOwner: false };
    });
    expect(await loadSystemSummary(get)).toEqual({
      channel: "canary",
      computer: { name: "Main computer", version: "v2026.12.05-2277", availableVersion: "v2026.12.07-2291", managedByOwner: false },
    });
    expect(get).toHaveBeenCalledWith("/api/system/update?channel=canary");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failing = vi.fn(async (path: string) => {
      if (path === "/api/system/info") return { version: "<script>", updateChannel: "nightly" };
      throw new Error("timeout");
    });
    expect(await loadSystemSummary(failing)).toEqual({
      channel: null,
      computer: { name: "Main computer", version: null, availableVersion: null, managedByOwner: false },
    });
    warn.mockRestore();
    const post = vi.fn(async () => undefined);
    await startComputerUpdate(post, null);
    expect(post).toHaveBeenCalledWith("/api/system/update", { channel: "stable" });
  });
});
