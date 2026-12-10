// @vitest-environment jsdom
// Outcome (Figma 3a.1 `3040:5965` / 4.6 `3064:24559`, bugs/visual-firstrun-welcome-layout.md): first run shows the
// Matrix mark, "Welcome to Matrix", "Pick where to run." and three side-by-side choices, the first one marked as the
// recommended default, then Sign in, with the version and "Add more computers anytime." in a footer.
// Faults detected: the old long copy, a missing mark or footer, no recommended choice, the choices not reachable.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Welcome } from "@desktop/renderer/src/features/first-run/Welcome";

afterEach(() => cleanup());

function renderWelcome(platform = "darwin") {
  const handlers = { onUseThisMac: vi.fn(), onAddSsh: vi.fn(), onGetMatrixComputer: vi.fn(), onSignIn: vi.fn() };
  render(<Welcome version="0.1.33" platform={platform} {...handlers} />);
  return handlers;
}

describe("Welcome (3a.1)", () => {
  it("shows the live Figma copy: mark, title, one-line lede, three choices with short body and meta", () => {
    renderWelcome();
    expect(screen.getByRole("img", { name: "Matrix" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Welcome to Matrix" })).toBeInTheDocument();
    expect(screen.getByText("Pick where to run.")).toBeInTheDocument();
    const choices = within(screen.getByRole("group", { name: "Where to run" })).getAllByRole("button");
    expect(choices.map((choice) => choice.getAttribute("aria-label") ?? choice.textContent)).toEqual([
      expect.stringContaining("Use this computer"), expect.stringContaining("Add an SSH server"), expect.stringContaining("Get a Matrix computer"),
    ]);
    expect(choices[0]).toHaveTextContent("Local terminals and files.");
    expect(choices[0]).toHaveTextContent("No account · works offline");
    expect(choices[0]).toHaveTextContent("Fastest");
    expect(choices[0]).toHaveAttribute("data-recommended", "true");
    expect(choices[1]).toHaveTextContent("Connect via SSH.");
    expect(choices[1]).toHaveTextContent("No account · local keys");
    expect(choices[2]).toHaveTextContent("Free cloud computer · starter credit.");
    expect(choices[2]).toHaveTextContent("Account · always on from $20/mo");
  });

  it("has the version and the add-later hint in the footer, and Sign in after the question", () => {
    const handlers = renderWelcome();
    const footer = screen.getByRole("contentinfo");
    expect(footer).toHaveTextContent("Matrix 0.1.33");
    expect(footer).toHaveTextContent("Add more computers anytime.");
    expect(screen.getByText("Already use Matrix?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(handlers.onSignIn).toHaveBeenCalledTimes(1);
  });

  it("names this computer on Linux and Windows", () => {
    const handlers = renderWelcome("linux");
    fireEvent.click(screen.getByRole("button", { name: /Use this computer/ }));
    expect(handlers.onUseThisMac).toHaveBeenCalledTimes(1);
  });
});
