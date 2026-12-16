// @vitest-environment jsdom
// Spec 2797 → Catalog → Layout (layout.free, layout.dock, layout.window,
// layout.sheet) and Apps (app.window, app.live), and "Today's Matrix, rebuilt
// with views": Desktop and Canvas mode are a layout.free of app windows with a
// dock and a chat sheet. Apps run only in the host's sandboxed frame (AGENTS.md
// → Shell App Data Contract), so the blocks package never builds an iframe.
// Faults caught: a window drawn away from its stored geometry, a dock or sheet
// that pushes content or cannot be reached by keyboard, a modal sheet that
// leaves the page behind it interactive, an app frame that loads an app itself
// or asks the host for an unsafe slug, a frame that shows nothing without a host.
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { AppFrameProvider, BlockView, BUILT_IN_BLOCKS, type AppFrameRequest } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, options: { width?: number; data?: Record<string, unknown>; renderApp?: (request: AppFrameRequest) => React.ReactNode } = {}) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const onEvent = vi.fn();
  const children = (node.children ?? []).map((child) => <button key={child.id} type="button" data-testid={child.id}>{child.id}</button>);
  const view = (
    <BlockView definition={definition} node={node} data={options.data ?? {}} status="ready" width={options.width ?? 960} onEvent={onEvent}>
      {children}
    </BlockView>
  );
  const result = render(options.renderApp ? <AppFrameProvider render={options.renderApp}>{view}</AppFrameProvider> : view);
  return { ...result, onEvent };
}

function slot(id: string): HTMLElement {
  return screen.getByTestId(id).parentElement!;
}

describe("layout.free", () => {
  const node: ViewNode = {
    id: "n_free",
    type: "layout.free",
    props: { zoom: 0.5 },
    children: [
      { id: "n_money", type: "app.window", layout: { x: 400, y: 300, w: 320, h: 200 } },
      { id: "n_notes", type: "app.window", layout: { x: 40, y: 20, w: 300, h: 240 } },
      { id: "n_loose", type: "app.window" },
    ],
  };

  it("draws each child at its stored x, y, w and h, scaled by zoom", () => {
    show(node);
    const money = slot("n_money");
    expect([money.style.left, money.style.top, money.style.width, money.style.height]).toEqual(["400px", "300px", "320px", "200px"]);
    const plane = money.parentElement!;
    expect(plane.style.transform).toBe("scale(0.5)");
    expect(plane.parentElement!.style.height).toBe(`${(500 + 24 + 240) / 2}px`);
  });

  it("places children without geometry so none hides another", () => {
    show(node);
    const loose = slot("n_loose");
    expect(loose.style.width).toBe("320px");
    expect(Number.parseInt(loose.style.top, 10)).toBeGreaterThanOrEqual(500);
  });

  it("stacks children in reading order at phone width", () => {
    const { container } = show(node, { width: 375 });
    expect(container.querySelector("[data-free-slot]")).toBeNull();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["n_notes", "n_money", "n_loose"]);
  });
});

describe("layout.dock", () => {
  const node = (props: Record<string, unknown> = {}): ViewNode => ({ id: "n_desk", type: "layout.dock", props, children: [{ id: "n_shelf", type: "app.shelf" }, { id: "n_main", type: "layout.free" }] });

  it("keeps the first child in a dock on its edge and the rest in the space beside it", () => {
    show(node({ edge: "start" }));
    const dock = screen.getByRole("navigation", { name: "Dock" });
    expect(dock.textContent).toBe("n_shelf");
    expect(dock.parentElement!.style.gridTemplateColumns).toBe("auto minmax(0, 1fr)");
    expect(slot("n_main").parentElement).toBe(dock.parentElement);
  });

  it("hides an autohide dock until the pointer or the keyboard reaches it", () => {
    show(node({ autohide: true }));
    const dock = screen.getByRole("navigation", { name: "Dock" });
    expect(dock.getAttribute("data-dock")).toBe("hidden");
    fireEvent.focus(screen.getByTestId("n_shelf"));
    expect(dock.getAttribute("data-dock")).toBe("shown");
    fireEvent.blur(screen.getByTestId("n_shelf"));
    expect(dock.getAttribute("data-dock")).toBe("hidden");
    fireEvent.mouseEnter(dock);
    expect(dock.getAttribute("data-dock")).toBe("shown");
  });

  it("always shows the dock along the bottom at phone width", () => {
    show(node({ edge: "end", autohide: true }), { width: 375 });
    const dock = screen.getByRole("navigation", { name: "Dock" });
    expect(dock.getAttribute("data-dock")).toBe("shown");
    expect(dock.parentElement!.style.gridTemplateRows).toBe("minmax(0, 1fr) auto");
  });
});

describe("layout.window", () => {
  it("frames its child under a title bar and closes only through the view's action", () => {
    const node: ViewNode = { id: "n_win", type: "layout.window", props: { title: "Money" }, children: [{ id: "n_body", type: "stat" }] };
    show(node);
    expect(screen.getByRole("region", { name: "Money" }).contains(screen.getByTestId("n_body"))).toBe(true);
    expect(screen.queryByRole("button", { name: "Close Money" })).toBeNull();
    cleanup();
    const { onEvent } = show({ ...node, actions: { close: { op: "state.set", input: { money: false } } } });
    fireEvent.click(screen.getByRole("button", { name: "Close Money" }));
    expect(onEvent).toHaveBeenCalledWith("close", {});
  });
});

describe("layout.sheet", () => {
  const node = (props: Record<string, unknown>, actions?: ViewNode["actions"]): ViewNode => ({ id: "n_sheet", type: "layout.sheet", props, actions, children: [{ id: "n_page", type: "layout.free" }, { id: "n_chat", type: "chat.thread" }] });

  it("overlays the last child on its side without covering the page behind it", () => {
    show(node({ side: "end", width: "sm", label: "Chat" }));
    const sheet = screen.getByRole("complementary", { name: "Chat" });
    expect(sheet.textContent).toBe("n_chat");
    expect(sheet.style.position).toBe("absolute");
    expect(sheet.style.width).toBe("320px");
    expect(sheet.style.right).toBe("0px");
    expect(slot("n_page").hasAttribute("inert")).toBe(false);
  });

  it("makes a modal sheet a dialog, keeps the page inert and closes on Escape or the scrim", () => {
    const { onEvent } = show(node({ modal: true, label: "Chat" }, { close: { op: "state.set", input: { chat: false } } }));
    const dialog = screen.getByRole("dialog", { name: "Chat" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(slot("n_page").hasAttribute("inert")).toBe(true);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onEvent).toHaveBeenCalledWith("close", {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(slot("n_page").hasAttribute("inert")).toBe(false);
    cleanup();
    const again = show(node({ modal: true, label: "Chat" }, { close: { op: "state.set", input: { chat: false } } }));
    fireEvent.click(again.container.querySelector("[data-sheet-scrim]")!);
    expect(again.onEvent).toHaveBeenCalledWith("close", {});
  });

  it("takes the full width at phone width", () => {
    show(node({ width: "lg", label: "Chat" }), { width: 375 });
    expect(screen.getByRole("complementary", { name: "Chat" }).style.width).toBe("100%");
  });
});

describe("app.window", () => {
  const money = { slug: "money", name: "Money" };

  it("shows a placeholder, and never an iframe, when no host renderer is provided", () => {
    const { container } = show({ id: "n_app", type: "app.window" }, { data: { app: money } });
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector("[data-app-frame]")?.getAttribute("data-app-frame")).toBe("placeholder");
    expect(screen.getByRole("region", { name: "Money" }).textContent).toContain("Opens in Matrix");
  });

  it("asks the host to draw the app inside its frame", () => {
    const renderApp = vi.fn((request: AppFrameRequest) => <p>{`host:${request.slug}:${request.mode}`}</p>);
    const { container } = show({ id: "n_app", type: "app.window" }, { data: { app: money }, renderApp });
    expect(renderApp).toHaveBeenCalledWith({ slug: "money", name: "Money", mode: "window" });
    expect(container.querySelector("[data-app-frame]")?.getAttribute("data-app-frame")).toBe("host");
    expect(screen.getByRole("region", { name: "Money" }).textContent).toContain("host:money:window");
  });

  it("never asks the host for an unsafe slug", () => {
    const renderApp = vi.fn(() => <p>host</p>);
    const { container } = show({ id: "n_app", type: "app.window" }, { data: { app: { slug: "../etc", name: "Bad" } }, renderApp });
    expect(renderApp).not.toHaveBeenCalled();
    expect(container.querySelector("[data-app-frame]")?.getAttribute("data-app-frame")).toBe("placeholder");
  });

  it("offers open and close only through the view's actions", () => {
    show({ id: "n_app", type: "app.window" }, { data: { app: money } });
    expect(screen.queryAllByRole("button")).toEqual([]);
    cleanup();
    const { onEvent } = show({ id: "n_app", type: "app.window", actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } }, close: { op: "state.set", input: { money: false } } } }, { data: { app: money } });
    fireEvent.click(screen.getByRole("button", { name: "Open Money" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Money" }));
    expect(onEvent.mock.calls).toEqual([["open", { slug: "money" }], ["close", { slug: "money" }]]);
  });
});

describe("app.live", () => {
  it("asks the host for the app's live surface and marks it live only when the host draws it", () => {
    const renderApp = vi.fn((request: AppFrameRequest) => <p>{`host:${request.mode}`}</p>);
    const { onEvent } = show({ id: "n_live", type: "app.live", actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } } } }, { data: { app: { slug: "money", name: "Money" } }, renderApp });
    expect(renderApp).toHaveBeenCalledWith({ slug: "money", name: "Money", mode: "live" });
    expect(screen.getByText("live")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Money" }));
    expect(onEvent).toHaveBeenCalledWith("open", { slug: "money" });
  });

  it("shows the app's name without a live mark when there is no host", () => {
    const { container } = show({ id: "n_live", type: "app.live" }, { data: { app: { slug: "money", name: "Money" } } });
    expect(screen.queryByText("live")).toBeNull();
    expect(container.querySelector("[data-app-frame]")?.getAttribute("data-app-frame")).toBe("placeholder");
    expect(container.textContent).toContain("Money");
  });
});
