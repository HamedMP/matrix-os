// @vitest-environment jsdom
// Outcome: in Studio the view switch is Figma 21.6 (`3115:65316`): the "Matrix" mark in the titlebar opens the
// View picker (Built-in Studio / Canvas / Desktop, Installed, Build your own view…, Manage views).
// Fault detected (bugs/electron-studio-hosted-apps.md items 3 and 6): Studio's titlebar carried a segmented
// "Desktop | Canvas | Studio" control that collided with the tab strip and clipped "Studio" on Electron.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewList } from "@matrix-os/contracts/view-registry";
import { StudioViewMenu, Titlebar } from "@matrix-os/ui/studio";
import { createMatrixAgentStore, MatrixAgentStoreProvider } from "@matrix-os/ui/matrix-agent";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  window.HTMLElement.prototype.releasePointerCapture = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const installed: ViewList = {
  items: [{
    id: "xp-classic", title: "XP Classic", description: "A classic desktop", publisher: "Matrix", tier: "first_party",
    enabled: true, isDefault: false, state: "ready", skin: true,
  }],
} as unknown as ViewList;

function renderMenu(props: Partial<React.ComponentProps<typeof StudioViewMenu>> = {}) {
  const onViewChange = vi.fn();
  const onManageViews = vi.fn();
  const loadViews = vi.fn(async () => installed);
  render(
    <Titlebar signedIn brand={<StudioViewMenu currentView="studio" onViewChange={onViewChange} onManageViews={onManageViews} loadViews={loadViews} {...props} />} />,
  );
  return { onViewChange, onManageViews, loadViews };
}

const trigger = () => screen.getByRole("button", { name: /Matrix.*switch view/i });

describe("Studio titlebar view picker (Figma 21.6)", () => {
  it("has no segmented view control; the Matrix mark is the picker trigger", () => {
    renderMenu();
    expect(screen.queryByRole("radiogroup", { name: "View" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Canvas" })).toBeNull();
    expect(trigger()).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("opens the picker with Studio current, and choosing Canvas switches the view and closes it", async () => {
    const { onViewChange } = renderMenu();
    fireEvent.click(trigger());
    const list = await screen.findByRole("listbox", { name: "Switch view" });
    expect(list).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /^Studio, .*current view/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("option", { name: /^Canvas, / }));
    expect(onViewChange).toHaveBeenCalledWith("canvas");
    await waitFor(() => expect(screen.queryByRole("listbox", { name: "Switch view" })).toBeNull());
  });

  it("lists installed views from the host; an installed view goes to Manage views until its host lands", async () => {
    const { onViewChange, onManageViews, loadViews } = renderMenu();
    fireEvent.click(trigger());
    const row = await screen.findByRole("option", { name: /^XP Classic, / });
    expect(loadViews).toHaveBeenCalledTimes(1);
    fireEvent.click(row);
    expect(onViewChange).not.toHaveBeenCalled();
    expect(onManageViews).toHaveBeenCalledTimes(1);
  });

  it("keeps the built-ins usable when installed views fail to load, and Retry asks again", async () => {
    let calls = 0;
    const loadViews = vi.fn(async () => { calls += 1; if (calls === 1) throw new Error("offline"); return installed; });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    renderMenu({ loadViews });
    fireEvent.click(trigger());
    expect(await screen.findByText("Couldn't load installed views")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /^Desktop, / })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("option", { name: /^XP Classic, / })).toBeInTheDocument();
    expect(loadViews).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalled();
  });

  it("Manage views and Build your own view… reach Settings and the Matrix agent", async () => {
    const store = createMatrixAgentStore();
    const onManageViews = vi.fn();
    render(
      <MatrixAgentStoreProvider store={store}>
        <Titlebar signedIn brand={<StudioViewMenu currentView="studio" onViewChange={vi.fn()} onManageViews={onManageViews} loadViews={async () => installed} />} />
      </MatrixAgentStoreProvider>,
    );
    fireEvent.click(trigger());
    fireEvent.click(await screen.findByRole("option", { name: /^Manage views/ }));
    expect(onManageViews).toHaveBeenCalledTimes(1);
    fireEvent.click(trigger());
    fireEvent.click(await screen.findByRole("option", { name: /^Build your own view/ }));
    expect(store.getSnapshot().open).toBe(true);
    expect(store.getSnapshot().draft).toMatch(/view/i);
  });

  it("Escape closes the picker and returns focus to the Matrix mark", async () => {
    renderMenu();
    act(() => { trigger().focus(); });
    fireEvent.click(trigger());
    const list = await screen.findByRole("listbox", { name: "Switch view" });
    fireEvent.keyDown(list, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox", { name: "Switch view" })).toBeNull());
    expect(document.activeElement).toBe(trigger());
  });

  // Outcome (Hamed, asked twice): the titlebar shows exactly one rabbit. With the Matrix agent on, the live agent
  // rabbit takes the brand spot and the "Matrix" label alone opens the View picker.
  // Fault detected: a static Matrix mark beside "Matrix" plus a second agent rabbit beside the sidebar toggle.
  it("shows one rabbit: the agent mark replaces the static mark, and the label still opens the picker", async () => {
    const { RabbitMark } = await import("@matrix-os/ui/matrix-agent");
    const store = createMatrixAgentStore();
    const { container } = render(
      <MatrixAgentStoreProvider store={store}>
        <Titlebar signedIn brand={<StudioViewMenu currentView="studio" onViewChange={vi.fn()} onManageViews={vi.fn()} agentMark={<RabbitMark />} />} />
      </MatrixAgentStoreProvider>,
    );
    expect(container.querySelectorAll(".st-titlebar-mark-slot")).toHaveLength(0);
    expect(container.querySelectorAll("[data-matrix-agent-trigger]")).toHaveLength(1);
    expect(trigger()).not.toContainElement(container.querySelector("[data-matrix-agent-trigger]") as HTMLElement);
    fireEvent.click(trigger());
    expect(await screen.findByRole("listbox", { name: "Switch view" })).toBeInTheDocument();
  });

  it("keeps the static Matrix mark inside the picker trigger when the agent is off", () => {
    const { container } = render(<Titlebar signedIn brand={<StudioViewMenu currentView="studio" onViewChange={vi.fn()} onManageViews={vi.fn()} />} />);
    expect(container.querySelectorAll(".st-titlebar-mark-slot")).toHaveLength(1);
    expect(trigger()).toContainElement(container.querySelector(".st-titlebar-mark-slot") as HTMLElement);
  });

  // Keyboard-only use: the picker takes focus when it opens, and the arrow keys plus Enter switch the view.
  it("opens with focus in the list, and ArrowDown + Enter switches to Canvas", async () => {
    const { onViewChange } = renderMenu();
    fireEvent.click(trigger());
    const list = await screen.findByRole("listbox", { name: "Switch view" });
    await waitFor(() => expect(document.activeElement).toBe(list));
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onViewChange).toHaveBeenCalledWith("canvas");
    await waitFor(() => expect(screen.queryByRole("listbox", { name: "Switch view" })).toBeNull());
  });

  it("Enter on the current view closes the picker without switching", async () => {
    const { onViewChange } = renderMenu();
    fireEvent.click(trigger());
    const list = await screen.findByRole("listbox", { name: "Switch view" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onViewChange).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("listbox", { name: "Switch view" })).toBeNull());
  });
});
