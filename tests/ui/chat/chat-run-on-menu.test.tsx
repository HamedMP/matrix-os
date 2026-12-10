// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatRunOnMenu } from "../../../packages/ui/src/chat/composer/ChatRunOnMenu.js";

afterEach(cleanup);

const computers = [
  { id: "mac", name: "This Mac", harnesses: ["Claude", "Codex", "Pi"], mark: <span data-testid="mark-mac" /> },
  { id: "main", name: "Main computer", harnesses: ["Matrix AI", "Claude"] },
  { id: "laptop", name: "old-laptop", harnesses: [], disabledReason: "Offline" },
];

describe("Run on menu (Figma 93.5 3509:249634)", () => {
  it("lists computers with their harnesses, marks the chosen one and switches on click", () => {
    const onSelect = vi.fn();
    render(<ChatRunOnMenu computers={computers} selectedId="mac" onSelect={onSelect} />);
    const list = screen.getByRole("listbox", { name: "Run on" });
    const options = within(list).getAllByRole("option");
    expect(options.map((option) => option.querySelector(".st-runon-name")?.textContent)).toEqual(["This Mac", "Main computer", "old-laptop"]);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(options[0]).toHaveTextContent("Claude · Codex · Pi");
    expect(screen.getByTestId("mark-mac")).toBeTruthy();
    fireEvent.click(options[1]!);
    expect(onSelect).toHaveBeenCalledWith("main");
  });

  it("shows why a computer can't be chosen and doesn't select it", () => {
    const onSelect = vi.fn();
    render(<ChatRunOnMenu computers={computers} selectedId="mac" onSelect={onSelect} />);
    const offline = screen.getByRole("option", { name: /old-laptop/ });
    expect(offline).toHaveAttribute("aria-disabled", "true");
    expect(offline).toHaveTextContent("Offline");
    fireEvent.click(offline);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("moves between computers with the arrow keys and chooses with Enter", () => {
    const onSelect = vi.fn();
    render(<ChatRunOnMenu computers={computers} selectedId="mac" onSelect={onSelect} />);
    const first = screen.getByRole("option", { name: /This Mac/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("option", { name: /Main computer/ }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("option", { name: /This Mac/ }));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("mac");
  });

  it("lists this computer's harness logins and offers sign-in where needed", () => {
    const onSignIn = vi.fn();
    render(<ChatRunOnMenu computers={computers} selectedId="mac" onSelect={vi.fn()} localLabel="this Mac" localHarnesses={[
      { id: "claude", name: "Claude", agent: "claude", state: "signed_in" },
      { id: "pi", name: "Pi", agent: "pi", state: "token_shared" },
      { id: "opencode", name: "OpenCode", agent: "opencode", state: "sign_in", onSignIn },
    ]} />);
    const harnesses = screen.getByRole("group", { name: "Harnesses on this Mac" });
    expect(harnesses).toHaveTextContent("ClaudeSigned in here");
    expect(harnesses).toHaveTextContent("PiToken shared");
    fireEvent.click(within(harnesses).getByRole("button", { name: "Sign in to OpenCode here" }));
    expect(onSignIn).toHaveBeenCalled();
  });
});
