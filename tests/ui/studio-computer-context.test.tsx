// @vitest-environment jsdom
// Figma 93.6 `3511:248548`: Agents & providers is per computer. A switcher picks the computer (only when there is a
// choice), and a card holds that computer's own settings. Faults: a one-option switcher; a toggle shown with no
// writer behind it; the card named for the wrong computer.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComputerLoginCard, ComputerSwitcher } from "../../packages/ui/src/agents-providers/StudioComputerContext.js";
import { AskBeforeCommandsRow, NewTerminalDefaultRow, StudioDefaultsGroup } from "../../packages/ui/src/agents-providers/StudioDefaultsGroup.js";

afterEach(cleanup);

it("offers a computer switcher only when there is more than one computer", () => {
  const onSelect = vi.fn();
  const { rerender } = render(<ComputerSwitcher computers={[{ id: "mac", label: "This Mac", kind: "local" }]} selectedId="mac" onSelect={onSelect} />);
  expect(screen.queryByRole("tablist", { name: "Computer" })).toBeNull();
  expect(screen.getByText("Each computer keeps its own logins.")).toBeInTheDocument();
  rerender(<ComputerSwitcher computers={[{ id: "mac", label: "This Mac", kind: "local" }, { id: "main", label: "Main computer", kind: "matrix" }]}
    selectedId="mac" onSelect={onSelect} />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Main computer" }), { button: 0 });
  expect(onSelect).toHaveBeenCalledWith("main");
});

it("shows a computer's own settings only where a writer exists", () => {
  const onHome = vi.fn();
  const { rerender } = render(<ComputerLoginCard computerLabel="This Mac" homeFolder={{ checked: true, onCheckedChange: onHome }} />);
  const card = screen.getByRole("region", { name: "This Mac" });
  fireEvent.click(within(card).getByRole("switch", { name: "Use my home folder" }));
  expect(onHome).toHaveBeenCalledWith(false);
  expect(within(card).queryByRole("switch", { name: "Reach from my devices" })).toBeNull();
  rerender(<ComputerLoginCard computerLabel="This Mac" />);
  expect(screen.queryByRole("region", { name: "This Mac" })).toBeNull();
});

it("renders the terminal and command defaults in the Defaults card when given", () => {
  const onAsk = vi.fn();
  render(<StudioDefaultsGroup>
    <NewTerminalDefaultRow control={<span>Shell (zsh)</span>} />
    <AskBeforeCommandsRow checked onCheckedChange={onAsk} />
  </StudioDefaultsGroup>);
  expect(screen.getByText("New terminals start")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("switch", { name: "Ask before commands" }));
  expect(onAsk).toHaveBeenCalledWith(false);
});
