// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PaneThemeGallery } from "../../packages/ui/src/studio/gallery/PaneThemeGallery";
import { ContextMenu } from "../../packages/ui/src/studio/shell/Menu";
import { terminalPaneMenuSections } from "../../packages/ui/src/studio/shell/terminal-pane-menu";

afterEach(cleanup);

it("opens the Theme submenu for the chosen pane and clears only its override", async () => {
  const changeLeft = vi.fn();
  const changeRight = vi.fn();
  const edit = vi.fn();
  const panes = [
    { name: "fix-ci", selected: null, change: changeLeft },
    { name: "docs-sync", selected: "paper", change: changeRight },
  ];
  render(<>{panes.map(({ name, selected, change }) => (
    <ContextMenu key={name} label={name} sections={terminalPaneMenuSections({
      splitRight: vi.fn(), splitDown: vi.fn(),
      theme: {
        defaultName: "Matrix Night", overrideId: selected,
        choices: [{ id: "paper", name: "Paper" }, { id: "midnight", name: "Midnight" }],
        onSelect: change, onEdit: edit,
      },
    })}><button type="button">{name}</button></ContextMenu>
  ))}</>);
  fireEvent.contextMenu(screen.getByRole("button", { name: "docs-sync" }));
  const trigger = await screen.findByRole("menuitem", { name: "Theme" });
  fireEvent.keyDown(trigger, { key: "ArrowRight" });
  const group = await screen.findByRole("group", { name: "Theme" });
  const selected = within(group).getByRole("menuitemradio", { name: "Paper" });
  expect(selected.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Use default · Matrix Night" }));
  expect(changeRight).toHaveBeenCalledWith(null);
  expect(changeLeft).not.toHaveBeenCalled();
});

it("paints only the chosen terminal and restores the default in the two-pane preview", async () => {
  render(<PaneThemeGallery />);
  const ci = screen.getByRole("region", { name: "fix-ci · claude" });
  const docs = screen.getByRole("region", { name: "docs-sync · opencode" });
  const night = ci.style.background;
  const paper = docs.style.background;
  expect(night).toBeTruthy();
  expect(paper).toBeTruthy();
  expect(paper).not.toBe(night);
  async function choose(label: string) {
    fireEvent.contextMenu(docs);
    fireEvent.keyDown(await screen.findByRole("menuitem", { name: "Theme" }), { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: label }));
  }
  await choose("Midnight");
  expect(ci.style.background).toBe(night);
  expect(docs.style.background).not.toBe(paper);
  await choose("Use default · Matrix Night");
  expect(docs.style.background).toBe(night);
});

it("returns to the same panes when the theme editor closes", async () => {
  HTMLDialogElement.prototype.showModal ??= function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function () { this.removeAttribute("open"); };
  render(<PaneThemeGallery />);
  const docs = screen.getByRole("region", { name: "docs-sync · opencode" });
  fireEvent.contextMenu(docs);
  fireEvent.keyDown(await screen.findByRole("menuitem", { name: "Theme" }), { key: "ArrowRight" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit themes…" }));
  const dialog = await screen.findByRole("dialog", { name: "Edit terminal themes" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("region", { name: "docs-sync · opencode" })).toBe(docs);
});

it("splits, zooms and opens the actions of the selected pane from its header", async () => {
  render(<PaneThemeGallery />);
  const docs = screen.getByRole("region", { name: "docs-sync · opencode" });
  const header = within(docs).getByRole("group", { name: "docs-sync · opencode pane" });
  const zoom = within(header).getByRole("button", { name: "Zoom pane" });
  fireEvent.click(zoom);
  expect(screen.queryByRole("region", { name: "fix-ci · claude" })).toBeNull();
  fireEvent.click(within(header).getByRole("button", { name: "Restore pane" }));
  expect(screen.getByRole("region", { name: "fix-ci · claude" })).toBeTruthy();
  fireEvent.keyDown(within(header).getByRole("button", { name: "More pane actions" }), { key: "Enter" });
  const actions = await screen.findByRole("menu", { name: "More pane actions" });
  expect(within(actions).getByRole("menuitem", { name: "Theme" })).toBeTruthy();
  fireEvent.keyDown(actions, { key: "Escape" });
  fireEvent.click(within(header).getByRole("button", { name: "Split right" }));
  expect(screen.getAllByRole("region", { name: "docs-sync · opencode" })).toHaveLength(2);
  fireEvent.click(within(header).getByRole("button", { name: "Split down" }));
  expect(screen.getAllByRole("region", { name: "docs-sync · opencode" })).toHaveLength(3);
});
