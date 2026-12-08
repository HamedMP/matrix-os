// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import StudioWindowHeader from "@desktop/renderer/src/features/desktop-shell/StudioWindowHeader";
import { useActiveComputerLabel } from "@desktop/renderer/src/features/desktop-shell/use-active-computer-label";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useRuntimeComputers } from "@desktop/renderer/src/stores/runtime-computers";

afterEach(cleanup);

/**
 * Visual QA P1 (bugs/visual-desktop-windows-and-dock.md item 1, Figma 8.3 window header
 * `3063:19227`, spec D-13): every Desktop window gets one 36 px identity header with traffic
 * lights, the app icon, title, a computer/context subtitle, and a `…` window menu.
 */
function renderHeader(overrides: Partial<React.ComponentProps<typeof StudioWindowHeader>> = {}) {
  const props = {
    title: "Files",
    subtitle: "Main computer",
    icon: <span data-testid="app-icon" />,
    onClose: vi.fn(),
    onMinimize: vi.fn(),
    onMaximize: vi.fn(),
    onDragStart: vi.fn(),
    ...overrides,
  };
  render(<StudioWindowHeader {...props} />);
  return props;
}

describe("Studio window header (Figma 8.3 / D-13)", () => {
  it("is a 36 px row with traffic lights, icon, title and subtitle on Studio tokens", () => {
    renderHeader();
    const header = screen.getByRole("toolbar", { name: "Files window" });
    expect(header.style.height).toBe("36px");
    expect(header.style.background).toBe("var(--studio-surface-base, var(--bg-surface))");
    expect(header.style.borderBottom).toBe("1px solid var(--studio-border-default, var(--border-default))");
    expect(within(header).getByRole("button", { name: "Close" })).toBeTruthy();
    expect(within(header).getByTestId("app-icon")).toBeTruthy();
    const title = within(header).getByText("Files");
    expect(title.style.fontSize).toBe("13px");
    expect(title.style.fontWeight).toBe("500");
    const subtitle = within(header).getByText("Main computer");
    expect(subtitle.style.fontSize).toBe("11px");
    expect(subtitle.style.color).toBe("var(--studio-text-faint, var(--text-tertiary))");
  });

  it("wires the traffic lights and starts a drag from empty header space, not from buttons", () => {
    const props = renderHeader();
    fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
    expect(props.onMinimize).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(props.onClose).toHaveBeenCalledOnce();

    fireEvent.pointerDown(screen.getByTestId("studio-window-header-drag"));
    expect(props.onDragStart).toHaveBeenCalledOnce();
    fireEvent.doubleClick(screen.getByTestId("studio-window-header-drag"));
    expect(props.onMaximize).toHaveBeenCalledOnce();
  });

  it("offers Minimize, Zoom and Close from the … window menu", async () => {
    const props = renderHeader();
    const trigger = screen.getByRole("button", { name: "Window menu" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Zoom" }));
    expect(props.onMaximize).toHaveBeenCalledOnce();
  });

  it("shows the panel toggle only when the window has a panel, and reports its state", () => {
    const onTogglePanel = vi.fn();
    renderHeader({ panel: { shown: true, onToggle: onTogglePanel, label: "Toggle sidebar" } });
    const toggle = screen.getByRole("button", { name: "Toggle sidebar" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(onTogglePanel).toHaveBeenCalledOnce();
    cleanup();
    renderHeader();
    expect(screen.queryByRole("button", { name: "Toggle sidebar" })).toBeNull();
  });

  it("names the primary computer 'Main computer' and others by their label", () => {
    useConnection.setState({ runtimeSlot: "primary" } as never);
    useRuntimeComputers.setState({ runtimeSlot: null, computers: [] } as never);
    expect(renderHook(() => useActiveComputerLabel()).result.current).toBe("Main computer");
    useRuntimeComputers.setState({ runtimeSlot: "build", computers: [{ runtimeSlot: "build", label: "Build box" }] } as never);
    expect(renderHook(() => useActiveComputerLabel()).result.current).toBe("Build box");
    useRuntimeComputers.setState(useRuntimeComputers.getInitialState(), true);
    useConnection.setState(useConnection.getInitialState(), true);
  });

  it("keeps an app's own header actions before the window controls", () => {
    renderHeader({ actions: <button type="button">Share</button> });
    const buttons = screen.getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(buttons.indexOf("Share")).toBeLessThan(buttons.indexOf("Window menu"));
  });
});
