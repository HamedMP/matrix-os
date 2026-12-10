// @vitest-environment jsdom
// Outcome (Hamed 15:2x): the local computer is "This computer" on every OS, never "This Mac". The empty sidebar's
// action says so. (The name source, the offline card, the Computers page and the checklist are fid-settings'
// part of the rename.) Fault detected: a Mac-only name left in UI text that Windows and Linux users also see.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioSidebar, type StudioSidebarProps } from "@matrix-os/ui/studio";

afterEach(cleanup);

describe("'This computer' copy in the Studio sidebar", () => {
  it("the empty sidebar offers 'Use this computer'", () => {
    const props = { computers: [], rows: [], selection: "all", onSelect: vi.fn(), signedIn: false, search: "", onSearch: vi.fn(),
      split: 0.5, onAddComputer: vi.fn(), onUseThisMac: vi.fn() } as unknown as StudioSidebarProps;
    const { container } = render(<StudioSidebar {...props} />);
    expect(screen.getByRole("button", { name: "Use this computer" })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/This Mac/);
  });
});
