// @vitest-environment jsdom
// Outcome (Hamed 14:4x: projects are folders; t14m: fid-team owns the folder page shell): Figma 99.1 `3613:6` folder page
// and 99.3 `3614:682` empty folder. One page for any folder: breadcrumb, header with path · computer · items · git,
// New / Open terminal here / Show in Files, host-supplied tabs with counts, "Live in this folder", and the "more tabs as
// it grows" note while the folder has no metadata.
// Faults detected: a wrong breadcrumb or title for home and nested folders, the git state or item count missing from the
// subtitle, actions not reaching the host, tabs without counts, live rows not opening, the empty folder showing an empty
// table instead of its start actions, the metadata note shown for a folder that already has metadata.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderPage, type FolderPageProps } from "../../packages/ui/src/studio/folder-page/FolderPage";

afterEach(cleanup);

function setup(overrides: Partial<FolderPageProps> = {}) {
  const props: FolderPageProps = {
    computerName: "Main computer",
    path: "code/kiki-tools",
    itemCount: 7,
    git: null,
    hasMetadata: false,
    tabs: [
      { id: "files", label: "Files", count: 7, content: <p>files table</p> },
      { id: "work", label: "Work", count: 3, content: <p>work list</p> },
    ],
    activeTab: "files",
    onTabChange: vi.fn(),
    live: [
      { id: "a1", kind: "agent", agent: "claude", title: "tidy-csv", detail: "agent · editing clean.py", status: "working" },
      { id: "t1", kind: "terminal", title: "kiki-tools", detail: "terminal · zsh", status: "idle" },
      { id: "c1", kind: "chat", title: "CSV cleanup ideas", detail: "chat · yesterday", status: "done" },
    ],
    onOpenLive: vi.fn(),
    onOpenWork: vi.fn(),
    onNew: vi.fn(),
    onOpenTerminal: vi.fn(),
    onShowInFiles: vi.fn(),
    onStartAgent: vi.fn(),
    onNewChat: vi.fn(),
    ...overrides,
  };
  render(<FolderPage {...props} />);
  return props;
}

describe("Folder page (99.1)", () => {
  it("shows the breadcrumb, the folder name and path · computer · items · git state", () => {
    setup();
    expect(screen.getByRole("navigation", { name: "Folder path" })).toHaveTextContent("Main computer›~›code›kiki-tools");
    expect(screen.getByRole("heading", { level: 1, name: "kiki-tools" })).toBeInTheDocument();
    expect(screen.getByText("~/code/kiki-tools · Main computer · 7 items · not a git repo")).toBeInTheDocument();
  });

  it("names home '~' and shows the branch of a git folder", () => {
    setup({ path: "", git: { branch: "main" }, itemCount: 1 });
    expect(screen.getByRole("heading", { level: 1, name: "~" })).toBeInTheDocument();
    expect(screen.getByText("~ · Main computer · 1 item · main")).toBeInTheDocument();
  });

  it("sends New, Open terminal here and Show in Files to the host", () => {
    const props = setup();
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    fireEvent.click(screen.getByRole("button", { name: "Open terminal here" }));
    fireEvent.click(screen.getByRole("button", { name: "Show in Files" }));
    expect([props.onNew, props.onOpenTerminal, props.onShowInFiles].map((fn) => (fn as ReturnType<typeof vi.fn>).mock.calls.length)).toEqual([1, 1, 1]);
  });

  it("renders the host's tabs with counts and the active tab's content", () => {
    const props = setup();
    const tabs = screen.getByRole("tablist", { name: "Folder" });
    expect(within(tabs).getByRole("tab", { name: "Files" })).toHaveAttribute("aria-selected", "true");
    expect(within(tabs).getByRole("tab", { name: "Files" })).toHaveTextContent("Files 7");
    expect(within(tabs).getByRole("tab", { name: "Work" })).toHaveTextContent("Work 3");
    expect(screen.getByText("files table")).toBeInTheDocument();
    fireEvent.click(within(tabs).getByRole("tab", { name: "Work" }));
    expect(props.onTabChange).toHaveBeenCalledWith("work");
  });

  it("lists what is live in this folder; a row opens it and Work opens the Work tab", () => {
    const props = setup();
    const live = screen.getByRole("region", { name: "Live in this folder" });
    expect(within(live).getByText("3")).toBeInTheDocument();
    expect(within(live).getByText("agent · editing clean.py")).toBeInTheDocument();
    fireEvent.click(within(live).getByRole("button", { name: /CSV cleanup ideas/ }));
    expect(props.onOpenLive).toHaveBeenCalledWith("c1");
    fireEvent.click(within(live).getByRole("button", { name: "Work" }));
    expect(props.onOpenWork).toHaveBeenCalledOnce();
  });

  it("explains that more tabs appear as the folder grows, only while it has no metadata", () => {
    setup();
    expect(screen.getByRole("region", { name: "More tabs as it grows" })).toHaveTextContent("A project is simply a folder with that metadata.");
    cleanup();
    setup({ hasMetadata: true });
    expect(screen.queryByRole("region", { name: "More tabs as it grows" })).toBeNull();
  });
});

describe("Empty folder (99.3)", () => {
  it("replaces the Files table with start actions and makes Open terminal here the header's primary", () => {
    const props = setup({ path: "code/pantry-ai", itemCount: 0, live: [], tabs: [
      { id: "files", label: "Files", count: 0, content: <p>files table</p> },
      { id: "work", label: "Work", count: 0, content: <p>work list</p> },
    ] });
    expect(screen.getByText("~/code/pantry-ai · Main computer · empty")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Files" })).toHaveTextContent("Files 0");
    expect(screen.getByRole("tab", { name: "Work" })).toHaveTextContent("Work 0");
    expect(screen.queryByText("files table")).toBeNull();
    const empty = screen.getByRole("region", { name: "pantry-ai is empty" });
    expect(empty).toHaveTextContent("Start something in it. Whatever runs here shows up in this folder.");
    expect(empty).toHaveTextContent("or drop files here");
    fireEvent.click(within(empty).getByRole("button", { name: "Start an agent" }));
    fireEvent.click(within(empty).getByRole("button", { name: "New chat" }));
    fireEvent.click(within(empty).getByRole("button", { name: "Open terminal here" }));
    expect(props.onStartAgent).toHaveBeenCalledOnce();
    expect(props.onNewChat).toHaveBeenCalledOnce();
    expect(props.onOpenTerminal).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Show in Files" })).toBeNull();
    expect(screen.getByText(/Tabs for Board, Docs and People appear on their own the first time you use them here; there is no setup step\./)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Live in this folder" })).toBeNull();
  });
});
