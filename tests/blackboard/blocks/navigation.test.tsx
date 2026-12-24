// @vitest-environment jsdom
// Spec 2797 → Catalog (Apps and navigation): app.shelf, app.grid, nav.tabs,
// nav.segmented, nav.spaces, command.palette, toast and notification.list.
// Faults caught: an app icon requested for an unsafe slug, navigation that is
// not a real labelled control or loses keyboard use, a palette that cannot be
// driven from the keyboard or drops the "ask Matrix" path, notification text
// rendered as markup.
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, data: Record<string, unknown> = {}) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const onEvent = vi.fn();
  const view = render(<BlockView definition={definition} node={node} data={data} status="ready" width={720} onEvent={onEvent} />);
  return { onEvent, manifest: definition.manifest, ...view };
}

const apps = [{ slug: "notes", name: "Notes" }, { slug: "tasks", name: "Tasks" }, { slug: "../etc", name: "Bad" }];

describe("app.shelf and app.grid", () => {
  it.each(["app.shelf", "app.grid"])("%s opens apps and requests icons only for safe slugs", (type) => {
    const { onEvent } = show({ id: "n_apps", type, actions: { add: { op: "view.open" } } }, { apps });
    expect([...document.querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual(["/icons/notes.png", "/icons/tasks.png"]);
    expect(screen.getByRole("button", { name: "Open Bad" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Open Tasks" }));
    expect(onEvent).toHaveBeenCalledWith("open", { slug: "tasks" });
    fireEvent.click(screen.getByRole("button", { name: "Add an app" }));
    expect(onEvent).toHaveBeenCalledWith("add", {});
  });

  it("draws each icon style the owner can pick", () => {
    show({ id: "n_apps", type: "app.grid", props: { icons: "letter" } }, { apps });
    expect(document.querySelectorAll("img")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Open Notes" }).textContent).toContain("N");
    cleanup();
    show({ id: "n_apps", type: "app.grid", props: { icons: "mono" } }, { apps });
    expect([...document.querySelectorAll("img")].every((image) => image.style.filter.includes("grayscale"))).toBe(true);
    cleanup();
    show({ id: "n_apps", type: "app.grid", props: { icons: "none" } }, { apps });
    expect(document.querySelectorAll("img")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Open Notes" }).textContent).toBe("Notes");
  });

  it("hides the add button when the view gives it no action", () => {
    show({ id: "n_apps", type: "app.grid" }, { apps });
    expect(screen.queryByRole("button", { name: "Add an app" })).toBeNull();
  });
});

describe("app.folder", () => {
  // "folders should be openable and then I see what apps are inside": no block opened or closed a group.
  const games = [{ slug: "chess", name: "Chess" }, { slug: "snake", name: "Snake" }, { slug: "../etc", name: "Bad" }];

  it("opens to show the apps inside, and closes from the same spot or with Escape", () => {
    const { onEvent } = show({ id: "n_games", type: "app.folder", props: { label: "Games" }, bind: { apps: "apps" } }, { apps: games });
    const folder = screen.getByRole("button", { name: "Games, 3 apps" });
    expect(folder.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Open Chess" })).toBeNull();
    fireEvent.click(folder);
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    const inside = screen.getByRole("list", { name: "Games" });
    expect(within(inside).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Open Chess", "Open Snake", "Open Bad"]);
    expect(within(inside).getByRole("button", { name: "Open Bad" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(within(inside).getByRole("button", { name: "Open Snake" }));
    expect(onEvent).toHaveBeenCalledWith("open", { slug: "snake" });
    fireEvent.click(folder);
    expect(screen.queryByRole("list", { name: "Games" })).toBeNull();
    fireEvent.click(folder);
    fireEvent.keyDown(screen.getByRole("list", { name: "Games" }), { key: "Escape" });
    expect(screen.queryByRole("list", { name: "Games" })).toBeNull();
    expect(document.activeElement).toBe(folder);
  });

  it("can start open, and shows the empty state with no apps", () => {
    show({ id: "n_games", type: "app.folder", props: { label: "Games", open: true } }, { apps: games });
    expect(screen.getByRole("list", { name: "Games" })).toBeTruthy();
    cleanup();
    // No apps: the block's own empty state, like every block.
    show({ id: "n_empty", type: "app.folder", props: { label: "Work" } }, { apps: [] });
    expect(screen.getByText("No apps in this folder")).toBeTruthy();
  });
});

describe("nav.tabs and nav.segmented", () => {
  const props = { label: "Money", options: [{ value: "overview", label: "Overview" }, { value: "expenses", label: "Expenses" }, { value: "budgets", label: "Budgets" }] };

  it("nav.tabs marks the chosen tab and moves with arrow keys", () => {
    const { onEvent } = show({ id: "n_nt", type: "nav.tabs", props });
    const tabs = screen.getAllByRole("tab");
    expect(screen.getByRole("tablist", { name: "Money" })).toBeTruthy();
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    expect(onEvent).toHaveBeenCalledWith("change", { value: "expenses" });
    fireEvent.click(tabs[2]!);
    expect(onEvent).toHaveBeenLastCalledWith("change", { value: "budgets" });
    for (const tab of tabs) expect(Number.parseInt(tab.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
  });

  it("nav.segmented is a radio group that starts on the chosen value", () => {
    const { onEvent } = show({ id: "n_ns", type: "nav.segmented", props: { ...props, selected: "budgets" } });
    expect(screen.getByRole("radio", { name: "Budgets" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Overview" }));
    expect(onEvent).toHaveBeenCalledWith("change", { value: "overview" });
    expect(screen.getByRole("radio", { name: "Overview" }).getAttribute("aria-checked")).toBe("true");
  });
});

describe("nav.spaces", () => {
  it("marks the bound current space and opens others", () => {
    const { onEvent } = show({ id: "n_sp", type: "nav.spaces" }, { spaces: [{ id: "home", name: "Home" }, { id: "recipes", name: "Recipe box" }], current: "recipes" });
    const nav = screen.getByRole("navigation");
    expect(within(nav).getByRole("button", { name: "Recipe box" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(within(nav).getByRole("button", { name: "Home" }));
    expect(onEvent).toHaveBeenCalledWith("open", { id: "home" });
  });
});

describe("command.palette", () => {
  const items = [
    { id: "a1", group: "apps", title: "Money", meta: "open" },
    { id: "c1", group: "chats", title: "Monthly budget ideas" },
    { id: "a2", group: "apps", title: "Notes" },
  ];

  it("filters as the owner types and picks with the keyboard", () => {
    const { onEvent } = show({ id: "n_cp", type: "command.palette" }, { items });
    const box = screen.getByRole("combobox");
    fireEvent.change(box, { target: { value: "mon" } });
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["Moneyopen", "Monthly budget ideas", "Ask Matrix: mon"]);
    expect(screen.getByRole("group", { name: "apps" })).toBeTruthy();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box.getAttribute("aria-activedescendant")).toBe(options[1]!.id);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onEvent).toHaveBeenCalledWith("pick", { row: expect.objectContaining({ id: "c1" }) });
  });

  it("asks Matrix when the owner picks the last option", () => {
    const { onEvent } = show({ id: "n_cp", type: "command.palette" }, { items });
    const box = screen.getByRole("combobox");
    fireEvent.change(box, { target: { value: "show money on mondays" } });
    fireEvent.click(screen.getByRole("option", { name: /Ask Matrix/ }));
    expect(onEvent).toHaveBeenCalledWith("ask", { text: "show money on mondays" });
  });
});

describe("toast", () => {
  it("shows the owner's words and one action", () => {
    const { onEvent } = show({ id: "n_to", type: "toast", props: { message: "Moved your agents to the left", action: "Undo", tone: "done" } });
    expect(screen.getByRole("status").textContent).toContain("Moved your agents to the left");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onEvent).toHaveBeenCalledWith("action", {});
  });
});

describe("notification.list", () => {
  it("lists notifications as text with their source, newest first, and opens them", () => {
    const { onEvent } = show(
      { id: "n_nl", type: "notification.list", actions: { open: { op: "view.open" } } },
      { rows: [{ id: "1", title: "Old <b>one</b>", source: "Sites", at: "2026-12-14T10:00:00Z" }, { id: "2", title: "Reviewer wants to merge", source: "Chats", at: "2026-12-15T10:00:00Z", unread: true }] },
    );
    const items = screen.getAllByRole("listitem");
    expect(items[0]!.textContent).toContain("Reviewer wants to merge");
    expect(items[0]!.textContent).toContain("Chats");
    expect(document.querySelector("b")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Reviewer wants to merge, unread/ }));
    expect(onEvent).toHaveBeenCalledWith("open", { row: expect.objectContaining({ id: "2" }) });
  });
});
