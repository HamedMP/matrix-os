// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ComputerDetailView, RemoveComputerDialog } from "../../packages/ui/src/owned-computers";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => cleanup());

// Figma 3g.8 chevron → a computer's own view: Back, header (name + status pill), facts, Rename and Remove.
// Fault guarded: Rename/Remove only reachable as row icons, or a rename that saves an invalid name.
describe("ComputerDetailView", () => {
  it("shows the header, facts and Back to the list", () => {
    const onBack = vi.fn();
    render(<ComputerDetailView name="Lab server" status="connected" onBack={onBack}
      facts={[{ label: "Last seen", value: "just now" }, { label: "System", value: "Ubuntu 24.04 · x86_64" }]}>
      <p>Readiness</p>
    </ComputerDetailView>);
    expect(screen.getByRole("heading", { name: "Lab server" })).toBeTruthy();
    expect(screen.getByText("Connected", { selector: ".st-pill" })).toBeTruthy();
    expect(screen.getByText("Ubuntu 24.04 · x86_64")).toBeTruthy();
    expect(screen.getByText("Readiness")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "← Computers" }));
    expect(onBack).toHaveBeenCalled();
  });

  it("renames inline with validation and keeps the editor until the save succeeds", async () => {
    const onSave = vi.fn(async () => true);
    render(<ComputerDetailView name="Lab server" status="connected" onBack={vi.fn()} facts={[]} rename={{ onSave }} />);
    fireEvent.click(screen.getByRole("button", { name: "Rename Lab server" }));
    const input = screen.getByRole("textbox", { name: "Computer name" });
    fireEvent.change(input, { target: { value: "   " } });
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "Garage box" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("Garage box"));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Computer name" })).toBeNull());
  });

  it("explains when rename is unavailable and takes a custom status", () => {
    render(<ComputerDetailView name="old-thinkpad" statusSlot={<span>Needs you</span>} onBack={vi.fn()} facts={[]}
      renameUnavailable="Renaming paired computers is not available yet." remove={{ onRequest: vi.fn() }} />);
    expect(screen.getByText("Needs you")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Rename old-thinkpad" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Renaming paired computers is not available yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove old-thinkpad" })).toBeTruthy();
  });
});

describe("RemoveComputerDialog", () => {
  it("can require typing the name, and keeps Escape from reaching the host", () => {
    const onConfirm = vi.fn();
    const hostEscape = vi.fn();
    const onHostKey = (event: KeyboardEvent) => { if (event.key === "Escape") hostEscape(); };
    window.addEventListener("keydown", onHostKey);
    try {
      render(<RemoveComputerDialog open name="old-thinkpad" description="Matrix stops reaching it." confirmByTypingName
        onCancel={vi.fn()} onConfirm={onConfirm} />);
      const remove = screen.getByRole("button", { name: "Remove" }) as HTMLButtonElement;
      expect(remove.disabled).toBe(true);
      fireEvent.change(screen.getByRole("textbox", { name: "Type old-thinkpad to confirm" }), { target: { value: "old-thinkpad" } });
      expect(remove.disabled).toBe(false);
      fireEvent.click(remove);
      expect(onConfirm).toHaveBeenCalled();
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(hostEscape).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", onHostKey);
    }
  });
});
