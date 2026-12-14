// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShellLayout } from "../../packages/ui/src/studio/shell/ShellLayout";
import { TabBar } from "../../packages/ui/src/studio/shell/TabBar";
import { WindowCloseButton } from "../../packages/ui/src/studio/shell/WindowCloseButton";

// Hamed 2026-12-13 (Figma collapsed shell): with the sidebar collapsed on macOS, the title row goes away and only a
// red close light stays at the top of the rail; the sidebar toggle moves to the start of the tab strip.
// Faults caught: the title row kept while collapsed, window controls shown while open, the close light not closing.
afterEach(cleanup);

function layout(collapsed: boolean) {
  return render(<ShellLayout titlebar={<header>Title row</header>} rail={<nav>Rail</nav>} sidebar={<div>Sidebar</div>}
    main={<div>Main</div>} statusBar={null} sidebarWidth={300} sidebarCollapsed={collapsed}
    windowControls={<button type="button">Close window</button>} />);
}

describe("compact window chrome", () => {
  it("drops the title row and shows the window controls on the rail only while collapsed", () => {
    const { container, rerender } = layout(true);
    expect(container.querySelector(".st-shell")).toHaveAttribute("data-chrome", "compact");
    expect(screen.queryByText("Title row")).toBeNull();
    expect(screen.getByRole("button", { name: "Close window" })).toBeInTheDocument();
    rerender(<ShellLayout titlebar={<header>Title row</header>} rail={<nav>Rail</nav>} sidebar={<div>Sidebar</div>}
      main={<div>Main</div>} statusBar={null} sidebarWidth={300} sidebarCollapsed={false}
      windowControls={<button type="button">Close window</button>} />);
    expect(container.querySelector(".st-shell")).not.toHaveAttribute("data-chrome");
    expect(screen.getByText("Title row")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close window" })).toBeNull();
  });

  it("puts a leading control before the tabs", () => {
    render(<TabBar tabs={[{ id: "a", title: "Chat", kind: "chat", computer: { name: "Main computer", kind: "matrix", connection: "connected" } }]} activeId="a" onActivate={vi.fn()} onClose={vi.fn()}
      leading={<button type="button">Show sidebar</button>} />);
    const bar = document.querySelector(".st-tabbar")!;
    expect(bar.firstElementChild).toHaveTextContent("Show sidebar");
  });

  it("closes the window from the red light", () => {
    const onClose = vi.fn();
    render(<WindowCloseButton onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close window" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
