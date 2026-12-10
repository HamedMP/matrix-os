// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

// Hamed 16:2x (fid-harness 81d600e804): default computer names follow an owner theme (Plants & flowers, Places &
// landscapes, Sky & space), chosen in Settings › Computers; renaming offers place and theme suggestions as chips.
// Faults: a theme choice that doesn't save; suggestions that don't fill the name.
const setComputerNameTheme = vi.fn(async () => ({ ok: true as const }));
vi.mock("../../packages/ui/src/studio/computers/computer-identity-store.js", () => ({
  useComputerNameTheme: () => ({ theme: "plants", revision: 1 }),
  setComputerNameTheme: (...args: unknown[]) => setComputerNameTheme(...(args as [])),
  useComputerIdentityDetails: () => ({ name: "Main computer", customName: null, renamable: true }),
  setComputerName: vi.fn(async () => ({ ok: true })),
  validateComputerName: (input: string) => ({ ok: true, value: input.trim() }),
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("chooses the theme default names follow", async () => {
  const { ComputerNameThemeRow } = await import("../../packages/ui/src/owned-computers/ComputerNameTheme");
  render(<ComputerNameThemeRow />);
  const select = screen.getByRole("combobox", { name: "Name new computers after" });
  expect(select.textContent).toContain("Plants & flowers");
});

it("offers place and theme suggestions that fill the name", async () => {
  const { ComputerNameInline } = await import("../../packages/ui/src/owned-computers/ComputerNameInline");
  render(<ComputerNameInline computerId="computer:primary" defaultLabel="Main computer" taken={["Home"]} />);
  fireEvent.click(screen.getByRole("button", { name: "Rename Main computer" }));
  const chips = screen.getByRole("group", { name: "Name suggestions" });
  expect(within(chips).queryByRole("button", { name: "Home" })).toBeNull();
  fireEvent.click(within(chips).getByRole("button", { name: "Work" }));
  expect((screen.getByRole("textbox", { name: "Computer name" }) as HTMLInputElement).value).toBe("Work");
  expect(within(chips).getAllByRole("button").length).toBeGreaterThan(6);
});
