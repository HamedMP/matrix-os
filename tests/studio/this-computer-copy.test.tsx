// @vitest-environment jsdom
// Hamed 15:2x (t14m): the local computer is 'This computer' on every OS, never 'This Mac', in all user-facing copy.
// Faults detected: Studio's offline card, empty Computers page or setup checklist still saying 'This Mac' to a Windows
// or Linux user (or anyone).
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputersPage, OfflineCard, SETUP_CHECKLIST, StudioSidebar } from "@matrix-os/ui/studio";

afterEach(cleanup);

describe("This computer copy", () => {
  it("the offline card offers to open on This computer", () => {
    render(<OfflineCard computer="Main computer" onReconnect={vi.fn()} onOpenLocal={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Open on This computer" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/This Mac/);
  });

  it("the empty Computers page names This computer", () => {
    render(<ComputersPage computers={[]} addChoices={[]} onAdd={vi.fn()} onOpen={vi.fn()} onReconnect={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText("Add This computer, an SSH server or a Matrix computer.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/This Mac/);
  });

  it("the sidebar's no-computers card offers Use This computer", () => {
    render(<StudioSidebar computers={[]} rows={[]} selection="all" signedIn search="" onSearch={vi.fn()} split={0.4} onSelect={vi.fn()} onOpen={vi.fn()} onToggle={vi.fn()}
      onAddComputer={vi.fn()} onUseThisMac={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Use This computer" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/This Mac/);
  });

  it("the Computers page's add choices name no OS in the WSL title", () => {
    render(<ComputersPage computers={[]} addChoices={["wsl"]} onAdd={vi.fn()} onOpen={vi.fn()} onReconnect={vi.fn()} onRemove={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Add/ }));
    expect(screen.getByText("WSL distro")).toBeInTheDocument();
    expect(screen.getByText("Runs terminals and agents inside WSL on This computer.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/this PC|This Mac/);
  });

  it("the setup checklist never says This Mac", () => {
    for (const item of SETUP_CHECKLIST) expect(`${item.title} ${item.todo} ${item.done}`).not.toMatch(/This Mac/);
    expect(SETUP_CHECKLIST.find((item) => item.id === "computer-connected")!.todo).toBe("Connect This computer, a server or a Matrix computer.");
  });
});
