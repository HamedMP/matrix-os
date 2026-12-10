// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

// Hamed 15:3x: computer names are easy to rename; the default label ('Main computer', 'This computer') is only the
// default. Settings › Computers renames through fid-harness's identity store (setComputerName; validation inline;
// disabled where the computer can't be renamed); 'This computer' stays as a quiet badge on the local one once renamed.
// Faults: a rename that doesn't save; an invalid name accepted; the local badge lost.
const setComputerName = vi.fn(async () => ({ ok: true as const }));
let details = { name: "Main computer", customName: null as string | null, renamable: true };
vi.mock("../../packages/ui/src/studio/computers/computer-identity-store.js", () => ({
  useComputerIdentityDetails: () => details,
  useComputerNameTheme: () => ({ theme: "plants", revision: 1 }),
  setComputerName: (...args: unknown[]) => setComputerName(...(args as [])),
  validateComputerName: (input: string) => input.trim() ? { ok: true, value: input.trim() } : { ok: false, error: "Enter a name." },
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); details = { name: "Main computer", customName: null, renamable: true }; });

it("renames a computer and saves through the identity store", async () => {
  const { ComputerNameInline } = await import("../../packages/ui/src/owned-computers/ComputerNameInline");
  render(<ComputerNameInline computerId="computer:primary" defaultLabel="Main computer" />);
  fireEvent.click(screen.getByRole("button", { name: "Rename Main computer" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Computer name" }), { target: { value: "  Studio box " } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(setComputerName).toHaveBeenCalledWith("computer:primary", "Studio box"));
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("shows validation inline and goes back to the default when cleared to it", async () => {
  const { ComputerNameInline } = await import("../../packages/ui/src/owned-computers/ComputerNameInline");
  details = { name: "Studio box", customName: "Studio box", renamable: true };
  render(<ComputerNameInline computerId="computer:primary" defaultLabel="Main computer" />);
  fireEvent.click(screen.getByRole("button", { name: "Rename Studio box" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Computer name" }), { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByRole("alert").textContent).toBe("Enter a name.");
  expect(setComputerName).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox", { name: "Computer name" }), { target: { value: "Main computer" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(setComputerName).toHaveBeenCalledWith("computer:primary", null));
});

it("keeps 'This computer' as a quiet badge on a renamed local computer, and disables rename where unsupported", async () => {
  const { ComputerNameInline } = await import("../../packages/ui/src/owned-computers/ComputerNameInline");
  details = { name: "Hamed's laptop", customName: "Hamed's laptop", renamable: false };
  render(<ComputerNameInline computerId="local" defaultLabel="This computer" local />);
  expect(screen.getByText("Hamed's laptop")).toBeTruthy();
  expect(screen.getByText("This computer")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Rename Hamed's laptop" }) as HTMLButtonElement).disabled).toBe(true);
});
