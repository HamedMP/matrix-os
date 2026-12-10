// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputerDefaultsCard, type ComputerDefaults } from "../../packages/ui/src/owned-computers/ComputerDefaultsCard";

afterEach(() => cleanup());
Element.prototype.scrollIntoView ??= vi.fn();
Element.prototype.hasPointerCapture ??= vi.fn(() => false);
Element.prototype.setPointerCapture ??= vi.fn();
Element.prototype.releasePointerCapture ??= vi.fn();

const NODE = "6bc45f4b-cf18-43ac-a424-c199a43511f4";
const computers = [{ id: "primary", label: "Main computer" }, { id: NODE, label: "old-thinkpad" }];
const saved = (patch: Partial<ComputerDefaults> = {}): ComputerDefaults => ({ revision: 3, defaultComputer: "primary", keepAgentsRunning: true, ...patch });

// Figma 3g.8 Defaults card (WS-15 GET/PUT /api/studio/computer-defaults). Faults guarded: a save without the base
// revision, a saved computer silently replaced when it is not in the inventory, a lost write on a conflict.
describe("ComputerDefaultsCard", () => {
  it("saves a new default computer with the base revision", async () => {
    const save = vi.fn(async (body: { baseRevision: number; defaultComputer: string; keepAgentsRunning: boolean }) =>
      saved({ revision: body.baseRevision + 1, defaultComputer: body.defaultComputer }));
    render(<ComputerDefaultsCard computers={computers} load={async () => saved()} save={save} />);
    const picker = await screen.findByRole("combobox", { name: "New terminals and chats start on" });
    expect(picker.textContent).toContain("Main computer");
    fireEvent.keyDown(picker, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "old-thinkpad" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ baseRevision: 3, defaultComputer: NODE, keepAgentsRunning: true }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "New terminals and chats start on" }).textContent).toContain("old-thinkpad"));
  });

  it("toggles Keep agents running", async () => {
    const save = vi.fn(async () => saved({ revision: 4, keepAgentsRunning: false }));
    render(<ComputerDefaultsCard computers={computers} load={async () => saved()} save={save} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Keep agents running when Matrix closes" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ baseRevision: 3, defaultComputer: "primary", keepAgentsRunning: false }));
  });

  it("keeps an unknown saved computer selected as unavailable, never replacing it", async () => {
    const save = vi.fn();
    render(<ComputerDefaultsCard computers={computers} load={async () => saved({ defaultComputer: "0f0e0d0c-0000-4000-8000-000000000001" })} save={save} />);
    const picker = await screen.findByRole("combobox", { name: "New terminals and chats start on" });
    expect(picker.textContent).toContain("Saved computer unavailable");
    expect(save).not.toHaveBeenCalled();
  });

  it("on a conflict re-reads and says it changed elsewhere", async () => {
    const load = vi.fn().mockResolvedValueOnce(saved()).mockResolvedValue(saved({ revision: 5, keepAgentsRunning: false }));
    const save = vi.fn(async () => { throw Object.assign(new Error("conflict"), { status: 409 }); });
    render(<ComputerDefaultsCard computers={computers} load={load} save={save} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Keep agents running when Matrix closes" }));
    expect(await screen.findByText("Changed on another device. Showing the latest.")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("switch", { name: "Keep agents running when Matrix closes" }).getAttribute("aria-checked")).toBe("false"));
  });

  // WS-15: when the owner's Main computer can't be resolved, the card says so instead of reading another runtime.
  it("shows an unavailable state without reading when Main can't be resolved", () => {
    const load = vi.fn();
    render(<ComputerDefaultsCard computers={computers} load={load} save={vi.fn()} unavailable />);
    expect(screen.getByText("Defaults are unavailable")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  // Dev :3790 (gateway 6169997fda): the route answered 403 to a session it doesn't accept. Not a transient failure, so
  // no Retry loop: the card says Defaults are unavailable.
  it("treats a refused read as unavailable, not as a retryable failure", async () => {
    const load = vi.fn(async () => { throw Object.assign(new Error("forbidden"), { status: 403 }); });
    render(<ComputerDefaultsCard computers={computers} load={load} save={vi.fn()} />);
    expect(await screen.findByText("Defaults are unavailable")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("says the defaults didn't load and retries", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const load = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(saved());
    render(<ComputerDefaultsCard computers={computers} load={load} save={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("switch", { name: "Keep agents running when Matrix closes" })).toBeTruthy();
  });
});
