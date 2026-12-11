// @vitest-environment jsdom
// Outcome (fid-shell: the opener and surface belong to fid-team): openFolderPage({ computerId, path }) opens one
// `__folder__` builtin tab per folder through the bound Studio host, and the surface renders the folder page from the
// host's StudioFolderPageContext: WS-4's metadata, WS-9's Files tab and item count, and what is live in the folder.
// Faults detected: an unsafe or absolute path opened, the tab ref or title wrong, the page rendered without a host or
// for a ref without a path, the empty start shown while the item count is unknown, git state or live rows missing.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioSourceControlGatewayError } from "@matrix-os/client";
import { studioHost } from "../../packages/ui/src/studio/registry/studio-host";
import type { SourceControlPort } from "../../packages/ui/src/source-control/source-control-port";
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

  it("offers Browse folders only on the active page and supplies its exact target", () => {
    const browseFolders = vi.fn();
    const browser = host({ browseFolders });
    const page = (active: boolean) => <StudioFolderPageContext.Provider value={browser}>
      <FolderPageSurface tabId="folder" tabRef={ref} active={active} />
    </StudioFolderPageContext.Provider>;
    const { rerender } = render(page(true));
    fireEvent.click(screen.getByRole("button", { name: "Browse folders" }));
    expect(browseFolders).toHaveBeenCalledExactlyOnceWith("computer:primary", "code/kiki-tools");
    rerender(page(false));
    expect(screen.queryByRole("button", { name: "Browse folders" })).toBeNull();
  });

  it("shows the empty folder's project note after metadata confirms it has no project", async () => {
    let reply: (info: { hasMetadata: boolean; git: boolean }) => void = () => undefined;
    const readFolder = vi.fn(() => new Promise<{ hasMetadata: boolean; git: boolean }>(resolve => { reply = resolve; }));
    const h = host({ readFolder, useFolderItemCount: () => 0 });
    render(<StudioFolderPageContext.Provider value={h}><FolderPageSurface tabId="t" tabRef={ref} active /></StudioFolderPageContext.Provider>);
    expect(screen.getByRole("heading", { name: "kiki-tools is empty" })).toBeVisible();
    const note = /This folder is all a project is/;
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    await act(async () => { reply({ hasMetadata: false, git: false }); });
    expect(screen.getByText(note)).toBeVisible();
  });

  it("keeps folder diff content visible in Studio and outside session replay", async () => {
    const path = "fixtures/synthetic-replay-check.ts";
    const oldLine = "export const example = 'before'";
    const newLine = "export const example = 'after'";
    const port: SourceControlPort = {
      getStatus: async () => ({ branch: "main", base: null, ahead: 0, behind: 0, files: [{ path, status: "M", additions: 1, deletions: 1 }] }),
      getDiff: async () => ({ path, hunks: [{ header: "@@ -1 +1 @@", lines: [
        { kind: "del", oldLine: 1, newLine: null, text: oldLine },
        { kind: "add", oldLine: null, newLine: 1, text: newLine },
      ] }] }),
      commit: vi.fn(),
    };
    const h = host({ openSourceControl: async () => port, useFlagLookup: () => (flag) => flag === "studio_v2_chat" });
    render(<StudioFolderPageContext.Provider value={h}><FolderPageSurface tabId="t" tabRef={ref} active /></StudioFolderPageContext.Provider>);
    fireEvent.click(await screen.findByRole("tab", { name: "Source control" }));

    const expandedDiff = await screen.findByText(newLine);
    expect(expandedDiff).toBeVisible();
    expect(expandedDiff.closest(".ph-no-capture")).not.toBeNull();
    const file = screen.getByRole("button", { name: `Collapse ${path}` });
    expect(file).toBeVisible();
    expect(file.closest(".ph-no-capture")).not.toBeNull();
    const message = screen.getByRole("textbox", { name: "Commit message" });
    fireEvent.change(message, { target: { value: "Synthetic commit message" } });
    expect(message).toHaveValue("Synthetic commit message");
    expect(message.closest(".ph-no-capture")).not.toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: "Split" }));
    for (const line of [oldLine, newLine]) {
      const splitLine = screen.getByText(line);
      expect(splitLine).toBeVisible();
      expect(splitLine.closest(".ph-no-capture")).not.toBeNull();
    }

    fireEvent.keyDown(screen.getByRole("button", { name: `More actions for ${path}` }), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    expect(screen.getByRole("menuitem", { name: "Collapse" })).toBeVisible();
    expect(menu).not.toHaveAttribute("aria-label", expect.stringContaining(path));
    expect(menu).not.toHaveTextContent(path);
  });

  it("opens Source control only on explicit selection and reuses the folder's port on return", async () => {
    const port = {
      getStatus: vi.fn(async () => ({ branch: "folder-branch", base: null, ahead: 0, behind: 0, files: [] })),
      getDiff: vi.fn(), commit: vi.fn(),
    };
    const openSourceControl = vi.fn(async () => port);
    const h = host({ openSourceControl, useFlagLookup: () => (flag) => flag === "studio_v2_chat" });
    render(<StudioFolderPageContext.Provider value={h}><FolderPageSurface tabId="t" tabRef={ref} active /></StudioFolderPageContext.Provider>);
    const sourceControl = await screen.findByRole("tab", { name: "Source control" });
    expect(openSourceControl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: /Work/ }));
    expect(openSourceControl).not.toHaveBeenCalled();
    fireEvent.click(sourceControl);
    await screen.findByText("folder-branch");
    expect(openSourceControl).toHaveBeenCalledExactlyOnceWith("computer:primary", "code/kiki-tools", expect.any(AbortSignal));
    expect(screen.queryByRole("region", { name: "Live in this folder" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /Files/ }));
    expect(screen.getByRole("region", { name: "Live in this folder" })).toBeInTheDocument();
    fireEvent.click(sourceControl);
    await screen.findByText("folder-branch");
    expect(openSourceControl).toHaveBeenCalledOnce();
  });

  it("shows fixed quota copy and retries opening Source control only when asked", async () => {
    const openSourceControl = vi.fn()
      .mockRejectedValueOnce(new StudioSourceControlGatewayError(409, "folder_project_limit"))
      .mockRejectedValueOnce(new Error("untrusted reply"));
    const h = host({ openSourceControl, useFlagLookup: () => () => true });
    render(<StudioFolderPageContext.Provider value={h}><FolderPageSurface tabId="t" tabRef={ref} active /></StudioFolderPageContext.Provider>);
    fireEvent.click(await screen.findByRole("tab", { name: "Source control" }));
    expect(await screen.findByText("This computer has reached the folder project limit. Remove a folder project and retry.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Couldn't open Source control for this folder")).toBeInTheDocument();
    expect(screen.queryByText("untrusted reply")).toBeNull();
    expect(openSourceControl).toHaveBeenCalledTimes(2);
  });

  it("does not offer Source control while its flag is off", async () => {
    const openSourceControl = vi.fn();
    render(<StudioFolderPageContext.Provider value={host({ openSourceControl })}><FolderPageSurface tabId="t" tabRef={ref} active /></StudioFolderPageContext.Provider>);
    await screen.findByText(/git repo/);
    expect(screen.queryByRole("tab", { name: "Source control" })).toBeNull();
    expect(openSourceControl).not.toHaveBeenCalled();
  });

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
