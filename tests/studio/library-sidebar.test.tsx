// @vitest-environment jsdom
import { StudioComputerPage } from "../../packages/ui/src/studio/shell/StudioComputerPage";
import { StudioSpacePage } from "../../packages/ui/src/studio/shell/StudioSpacePage";
import { buildComputerPageModel, buildSpacePageModel } from "../../packages/ui/src/studio/model/scope-pages";
import React, { useState } from "react";
import { StudioPalette } from "../../packages/ui/src/studio/shell/StudioPalette";
import { waitFor, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import {
  buildStudioSidebarV1,
  STUDIO_SIDEBAR_ALL,
  type StudioSidebarV1Scope,
} from "../../packages/ui/src/studio/model/sidebar-v1";
import { StudioSidebar } from "../../packages/ui/src/studio/shell/StudioSidebar";
import { StudioLibrary } from "../../packages/ui/src/studio/shell/StudioLibrary";
import { dispatchLibraryCommand } from "../../packages/ui/src/studio/shell/LibraryContext";
import { act } from "@testing-library/react";
import { TabBar } from "../../packages/ui/src/studio/shell/TabBar";

afterEach(cleanup);
const computer = {
  id: "local",
  label: "Laptop",
  kind: "local",
  connection: "connected",
  projects: ["Studio", "Docs", "Mobile", "Website"].map((name) => ({ id: name.toLowerCase(), name })),
  terminals: [{ id: "dev", title: "Dev server", status: "working" }],
} as const;
function Host({
  account = "",
  onSearchStudio = () => {},
  children = null as React.ReactNode,
  retry = vi.fn(),
  open = vi.fn(),
  rename = vi.fn(),
  canOpen = true,
}) {
  const [selection, select] = useState<StudioSidebarV1Scope>(STUDIO_SIDEBAR_ALL);
  const [search, setSearch] = useState("");
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, { computers: [computer], now: 0 }, selection);
  const scope = { model, selection, onSelect: select };
  return (
    <StudioLibrary
      {...scope}
      account={account}
      onSearchStudio={onSearchStudio}
      projectRename={() => rename}
      spacesState="unavailable"
      retrySpaces={retry}
      tabs={[]}
      activeId={null}
      onActivate={vi.fn()}
      onClose={vi.fn()}
      onOpen={vi.fn()}
      canOpen={() => canOpen}
      openScope={open}
      onNew={vi.fn()}
      onNewChat={vi.fn()}
    >
      <StudioSidebar
        computers={[computer]}
        rows={model.rows}
        signedIn
        selection="all"
        onSelect={vi.fn()}
        onOpen={vi.fn()}
        search={search}
        onSearch={setSearch}
        onToggle={vi.fn()}
        split={0.5}
        v1={scope}
      />
      <TabBar tabs={[]} activeId={null} onActivate={vi.fn()} onClose={vi.fn()} />
      {children}
    </StudioLibrary>
  );
}
it("finds a project beyond the shortlist and keeps its place visible after opening", () => {
  const open = vi.fn();
  render(<Host open={open} />);
  const projects = within(screen.getByRole("region", { name: "Projects" }));
  expect(projects.queryByText("Website")).toBeNull();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "webs" } });
  expect(projects.queryByText("Docs")).toBeNull();
  fireEvent.click(projects.getByText("Website"));
  expect(open).toHaveBeenCalledWith({ kind: "project", id: "website", computerId: "local" });
  expect((search as HTMLInputElement).value).toEqual("");
  expect(projects.getByText("Website").closest("button")?.getAttribute("aria-pressed")).toBe("true");
  expect(projects.getByText("Docs")).toBeTruthy();
});
it("keeps the Spaces retry and active computer activity visible without opening a directory", () => {
  const retry = vi.fn();
  render(<Host retry={retry} />);
  const spaces = within(screen.getByRole("region", { name: "Spaces" }));
  fireEvent.click(spaces.getByRole("button", { name: /retry/i }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "All computers" }).textContent).toContain("1 running");
  fireEvent.click(spaces.getByRole("button", { name: "Spaces" }));
  expect(spaces.queryByText(/unavailable/i)).toBeNull();
});

it("opens a project without a folder as a real preview and lets the user correct a failed rename", async () => {
  const rename = vi.fn().mockRejectedValueOnce(new Error("secret response")).mockResolvedValueOnce(undefined);
  render(<Host canOpen={false} rename={rename} />);
  const projects = within(screen.getByRole("region", { name: "Projects" }));
  fireEvent.click(projects.getByText("Studio"));
  fireEvent.click(projects.getByText("Docs"));
  const tabs = within(screen.getByRole("tablist", { name: "Open tabs" }));
  expect(tabs.getAllByRole("tab")).toHaveLength(1);
  expect(tabs.getByRole("tab", { name: "Docs" })).toBeTruthy();
  const heading = within(screen.getByRole("heading", { name: "Docs" }));
  fireEvent.click(heading.getByText("Docs"));
  const input = screen.getByRole("textbox", { name: "Project name" });
  fireEvent.change(input, { target: { value: "  Handbook  " } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("secret response")).toBeNull();
  expect(rename).toHaveBeenCalledWith("Handbook");
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByText("Docs", { selector: "h1 button" });
  expect(rename).toHaveBeenCalledTimes(2);
  fireEvent.click(projects.getByText("Studio"));
  expect(screen.getByRole("tab", { name: "Docs" })).toBeTruthy();
  fireEvent.keyDown(window, { metaKey: true, code: "Digit1" });
  expect(screen.getByRole("tab", { name: "Docs", selected: true })).toBeTruthy();
  fireEvent.keyDown(window, { metaKey: true, code: "KeyW" });
  expect(screen.queryByRole("tab", { name: "Docs" })).toBeNull();
});

it("keeps project work inside its place, and closes the preview before the underlying native tab", () => {
  render(<Host canOpen={false} />);
  fireEvent.click(within(screen.getByRole("region", { name: "Projects" })).getByText("Docs"));
  const heading = screen.getByRole("heading", { name: "Docs" });
  expect(heading.querySelector("button")?.title).toBe("Rename project");
  fireEvent.click(screen.getByRole("tab", { name: "Work" }));
  expect(screen.queryByRole("heading", { name: "Location" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Docs", selected: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
  expect(screen.getByRole("heading", { name: "Location" })).toBeTruthy();
  act(() => {
    expect(dispatchLibraryCommand("tabs.close", null)).toBe(true);
  });
  expect(screen.queryByRole("tab", { name: "Docs" })).toBeNull();
});

it("opens a project from the computer Projects tab even without a checkout", () => {
  const model = buildComputerPageModel(DEFAULT_SIDEBAR_CONFIG, { computers: [computer], now: 0 }, "local");
  const open = vi.fn();
  render(
    <Host open={open}>
      <StudioComputerPage model={model} onOpen={vi.fn()} />
    </Host>,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Projects" }));
  expect(screen.queryByText("Ports")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open project Docs" }));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ kind: "project", id: "docs", computerId: "local" }));
});
it("switches between a Space's sessions and settings without opening a new place", () => {
  const source = { ...computer, terminals: [{ ...computer.terminals[0], projectId: "docs" }] };
  const model = buildSpacePageModel(DEFAULT_SIDEBAR_CONFIG, { computers: [source], now: 0 }, "proj:docs");
  render(
    <Host>
      <StudioSpacePage model={model} onOpen={vi.fn()} />
    </Host>,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
  expect(screen.getByText("Pinned")).toBeTruthy();
  expect(screen.queryByText("Dev server")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Work" }));
  expect(screen.queryByText("Pinned")).toBeNull();
  expect(screen.getByText("Dev server")).toBeTruthy();
});

it("opens scoped Library search from the sidebar and jumps straight to matching projects", async () => {
  function SearchHost() {
    const [opened, setOpen] = useState(false);
    return (
      <Host onSearchStudio={() => setOpen(true)} canOpen={false}>
        <StudioPalette open={opened} onOpenChange={setOpen} recent={[]} actions={[]} computerLabel="Laptop" />
      </Host>
    );
  }
  render(<SearchHost />);
  fireEvent.click(screen.getByPlaceholderText("Search Studio"));
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  expect(document.querySelector(".st-palette-scrim")).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Projects" }));
  const input = within(dialog).getByRole("combobox");
  fireEvent.change(input, { target: { value: "Docs" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByRole("tab", { name: "Docs" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("edits a project from its header, reflects the mark everywhere and restores it for the same account only", async () => {
  const view = render(<Host canOpen={false} account="first" />);
  const open = () => fireEvent.click(within(screen.getByRole("region", { name: "Projects" })).getByText("Docs"));
  open();
  fireEvent.click(screen.getByRole("button", { name: "Edit project Docs" }));
  const editor = await screen.findByRole("dialog", { name: "Edit project" });
  fireEvent.click(within(editor).getByRole("button", { name: "Rocket" }));
  fireEvent.click(within(editor).getByRole("button", { name: "Violet" }));
  fireEvent.click(within(editor).getByRole("button", { name: "Save changes" }));
  const tab = () => screen.getByRole("tab", { name: "Docs" });
  await waitFor(() => expect(tab().querySelector('[data-symbol="Rocket"][data-color="violet"]')).toBeTruthy());
  view.unmount();
  const restored = render(<Host canOpen={false} account="first" />);
  open();
  expect(tab().querySelector('[data-symbol="Rocket"]')).toBeTruthy();
  restored.rerender(<Host account="other" canOpen={false} />);
  open();
  expect(tab().querySelector('[data-symbol="Rocket"]')).toBeNull();
});
