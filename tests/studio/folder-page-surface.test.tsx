// @vitest-environment jsdom
// Outcome (fid-shell: the opener and surface belong to fid-team): openFolderPage({ computerId, path }) opens one
// `__folder__` builtin tab per folder through the bound Studio host, and the surface renders the folder page from the
// host's StudioFolderPageContext: WS-4's metadata, WS-9's Files tab and item count, and what is live in the folder.
// Faults detected: an unsafe or absolute path opened, the tab ref or title wrong, the page rendered without a host or
// for a ref without a path, the empty start shown while the item count is unknown, git state or live rows missing.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { studioHost } from "../../packages/ui/src/studio/registry/studio-host";
import {
  FOLDER_PAGE_PATH, FolderPageSurface, isFolderPageRef, openFolderPage, StudioFolderPageContext, type StudioFolderPageHost,
} from "../../packages/ui/src/studio/folder-page/folder-page-surface";

afterEach(cleanup);

function bindHost() {
  const openTab = vi.fn();
  const unbind = studioHost.bind({ openTab } as never);
  return { openTab, unbind };
}

describe("openFolderPage", () => {
  it("opens the folder's builtin tab titled with its name, home included", () => {
    const { openTab, unbind } = bindHost();
    try {
      openFolderPage({ computerId: "computer:primary", path: "code/kiki-tools" });
      expect(openTab).toHaveBeenLastCalledWith(
        { kind: "builtin", computerId: "computer:primary", path: FOLDER_PAGE_PATH, params: { path: "code/kiki-tools" } },
        { title: "kiki-tools" },
      );
      openFolderPage({ computerId: "computer:primary", path: "" });
      expect(openTab).toHaveBeenLastCalledWith({ kind: "builtin", computerId: "computer:primary", path: FOLDER_PAGE_PATH, params: { path: "" } }, { title: "~" });
    } finally { unbind(); }
  });

  // fid-shell's sidebar row 'Share…' (ENG-767). Faults: the share intent written into the tab ref (a restored tab would
  // reopen Share), the page not starting Share for that folder (new or already-open tab), starting it twice, or for
  // another folder.
  it("share: true opens the same tab ref and starts Share once on that folder's page", async () => {
    const { openTab, unbind } = bindHost();
    const shareRequests: number[] = [];
    const ShareButton = ({ shareRequest }: { shareRequest: number }) => { shareRequests.push(shareRequest); return null; };
    try {
      openFolderPage({ computerId: "computer:primary", path: "code/kiki-tools", share: true });
      expect(openTab).toHaveBeenLastCalledWith(
        { kind: "builtin", computerId: "computer:primary", path: FOLDER_PAGE_PATH, params: { path: "code/kiki-tools" } },
        { title: "kiki-tools" },
      );
      openFolderPage({ computerId: "computer:primary", path: "code/other", share: true });
      const page = <StudioFolderPageContext.Provider value={host({ ShareButton, ...shareOn })}><FolderPageSurface tabId="t" tabRef={ref} active /></StudioFolderPageContext.Provider>;
      const { rerender } = render(page);
      await act(async () => {});
      expect(shareRequests.at(-1)).toBe(1);
      rerender(page);
      await act(async () => {});
      expect(shareRequests.at(-1)).toBe(1);
      // The page already open: a later request reaches it without remounting.
      act(() => { openFolderPage({ computerId: "computer:primary", path: "code/kiki-tools", share: true }); });
      await act(async () => {});
      expect(shareRequests.at(-1)).toBe(2);
      cleanup();
      shareRequests.length = 0;
      render(page);
      await act(async () => {});
      expect(shareRequests.at(-1)).toBe(0);
    } finally { unbind(); }
  });

  it("refuses an absolute or escaping path", () => {
    const { openTab, unbind } = bindHost();
    try {
      for (const path of ["/etc", "../x", "code/../..", "code//x"]) openFolderPage({ computerId: "computer:primary", path });
      expect(openTab).not.toHaveBeenCalled();
    } finally { unbind(); }
  });

  it("recognizes its tab refs", () => {
    expect(isFolderPageRef({ kind: "builtin", computerId: "computer:primary", path: FOLDER_PAGE_PATH, params: { path: "code" } })).toBe(true);
    expect(isFolderPageRef({ kind: "builtin", computerId: "local", path: "__inbox__" })).toBe(false);
  });
});

function host(overrides: Partial<StudioFolderPageHost> = {}): StudioFolderPageHost {
  return {
    computerName: () => "Main computer",
    readFolder: vi.fn(async () => ({ hasMetadata: false, git: true })),
    FilesTab: ({ path }) => <p>files of {path}</p>,
    useFolderItemCount: () => 7,
    useFolderLive: () => [{ id: "c1", kind: "chat", title: "CSV cleanup ideas", detail: "chat · yesterday", status: "done" }],
    openLive: vi.fn(),
    openTerminal: vi.fn(),
    useFlagLookup: () => () => false,
    ...overrides,
  };
}

/** Folder Share is behind studio_v2_folder_share until the common picker lands (ENG-767 blocker). */
const shareOn = { useFlagLookup: () => (flag: string) => flag === "studio_v2_folder_share" };

const ref = { kind: "builtin" as const, computerId: "computer:primary", path: FOLDER_PAGE_PATH, params: { path: "code/kiki-tools" } };

describe("FolderPageSurface", () => {
  it("renders the folder page from the host: metadata, Files tab, count and live rows", async () => {
    const h = host();
    render(<StudioFolderPageContext.Provider value={h}><FolderPageSurface tabId="t" tabRef={ref} active /></StudioFolderPageContext.Provider>);
    await act(async () => {});
    expect(h.readFolder).toHaveBeenCalledWith("computer:primary", "code/kiki-tools", expect.any(AbortSignal));
    expect(screen.getByRole("heading", { level: 1, name: "kiki-tools" })).toBeInTheDocument();
    expect(screen.getByText("~/code/kiki-tools · Main computer · 7 items · git repo")).toBeInTheDocument();
    expect(screen.getByText("files of code/kiki-tools")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Live in this folder" })).toHaveTextContent("CSV cleanup ideas");
  });

  it("does not show the empty start while the item count is unknown", async () => {
    render(<StudioFolderPageContext.Provider value={host({ useFolderItemCount: () => null })}><FolderPageSurface tabId="t" tabRef={ref} active /></StudioFolderPageContext.Provider>);
    await act(async () => {});
    expect(screen.queryByRole("region", { name: /is empty/ })).toBeNull();
    expect(screen.getByText("files of code/kiki-tools")).toBeInTheDocument();
  });

  // ENG-767 TS-02. Faults: the host's Share missing from the header, offered for home itself (which stays private),
  // given the wrong folder, or the page not re-reading the metadata after Share registered the folder as a project.
  it("shows the host's Share for the folder, never for home, and re-reads the folder after it registers", async () => {
    let registered: (() => void) | null = null;
    const ShareButton = vi.fn(({ path, name, onRegistered }: { computerId: string; path: string; name: string; onRegistered(): void }) => {
      registered = onRegistered;
      return <button type="button">{`Share ${name} at ${path}`}</button>;
    });
    const h = host({ ShareButton, ...shareOn });
    render(<StudioFolderPageContext.Provider value={h}><FolderPageSurface tabId="t" tabRef={ref} active /></StudioFolderPageContext.Provider>);
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Share kiki-tools at code/kiki-tools" })).toBeInTheDocument();
    expect(h.readFolder).toHaveBeenCalledTimes(1);
    await act(async () => { registered?.(); });
    expect(h.readFolder).toHaveBeenCalledTimes(2);
    cleanup();
    const home = { kind: "builtin" as const, computerId: "computer:primary", path: "__folder__", params: { path: "" } };
    render(<StudioFolderPageContext.Provider value={host({ ShareButton, ...shareOn })}><FolderPageSurface tabId="t" tabRef={home} active /></StudioFolderPageContext.Provider>);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: /^Share/ })).toBeNull();
  });

  // ENG-767 blocker (t14m, WS-11): folder Share opens the legacy org-wide grant, not the approved 100.1/100.8 picker.
  // Fault: Share shown, or a sidebar share request starting it, while studio_v2_folder_share is off.
  it("hides Share and ignores share requests while studio_v2_folder_share is off", async () => {
    const { unbind } = bindHost();
    const ShareButton = vi.fn(() => <button type="button">Share</button>);
    try {
      openFolderPage({ computerId: "computer:primary", path: "code/kiki-tools", share: true });
      render(<StudioFolderPageContext.Provider value={host({ ShareButton })}><FolderPageSurface tabId="t" tabRef={ref} active /></StudioFolderPageContext.Provider>);
      await act(async () => {});
      expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
      expect(ShareButton).not.toHaveBeenCalled();
    } finally { unbind(); }
  });

  it("a host with no folder-terminal path shows no Open terminal here, rather than opening one elsewhere", async () => {
    const h = host();
    delete (h as Partial<StudioFolderPageHost>).openTerminal;
    render(<StudioFolderPageContext.Provider value={h}><FolderPageSurface tabId="t" tabRef={ref} active /></StudioFolderPageContext.Provider>);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Open terminal here" })).toBeNull();
  });

  it("without a host (outside Studio) says where the folder page lives", () => {
    render(<FolderPageSurface tabId="t" tabRef={ref} active />);
    expect(screen.getByRole("heading", { name: "Open this folder in Studio" })).toBeInTheDocument();
  });
});
