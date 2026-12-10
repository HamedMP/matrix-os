// @vitest-environment jsdom

import React from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FilesWorkspace, {
  resolveActivePath,
} from "../../desktop/src/renderer/src/features/files/FilesWorkspace";
import { AppError } from "../../desktop/src/renderer/src/lib/errors";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { useTabs } from "../../desktop/src/renderer/src/stores/tabs";
import { EDITOR_WORKSPACE_TAB_SPEC, useDesktopEditor } from "../../desktop/src/renderer/src/features/editor/desktop-editor-store";
import { isDesktopSurfaceVisible, useDesktopSurfaces } from "../../desktop/src/renderer/src/stores/desktop-surfaces";

import { useFilesNavigation } from "../../desktop/src/renderer/src/stores/files-navigation";

const LIST: Record<string, { entries: Array<{ name: string; type: string }> }> = {
  "/api/files/list?path=": {
    entries: [
      { name: "workspaces", type: "directory" },
      { name: "empty", type: "directory" },
      { name: "README.md", type: "file" },
      { name: "archive.zip", type: "file" },
    ],
  },
  "/api/files/list?path=empty": { entries: [] },
  "/api/files/list?path=workspaces": {
    entries: [
      { name: "matrix-os", type: "directory" },
      { name: "hero.png", type: "file" },
      { name: "app.ts", type: "file" },
      { name: "util.ts", type: "file" },
    ],
  },
  "/api/files/list?path=workspaces%2Fmatrix-os": {
    entries: [
      { name: "packages", type: "directory" },
      { name: "package.json", type: "file" },
    ],
  },
  "/api/files/list?path=workspaces%2Fmatrix-os%2Fpackages": {
    entries: [{ name: "gateway", type: "directory" }],
  },
};

interface ApiOverrides {
  statFor?: (path: string) => { size?: number };
  statImpl?: (path: string) => Promise<{ size?: number }>;
  textFor?: (path: string) => string;
}

function makeApi(overrides?: ApiOverrides) {
  const get = vi.fn(async (path: string) => {
    if (path.startsWith("/api/files/list?path=")) return LIST[path] ?? { entries: [] };
    if (path.startsWith("/api/files/stat?path=")) {
      if (overrides?.statImpl) return overrides.statImpl(path);
      return overrides?.statFor ? overrides.statFor(path) : { size: 128 };
    }
    return { entries: [] };
  });
  const getText = vi.fn(async (path: string) =>
    overrides?.textFor ? overrides.textFor(path) : "# Matrix files\n\nA remote home you can inspect.",
  );
  const getBlob = vi.fn(async () => new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/png" }));
  const post = vi.fn(async (_path: string, _body: unknown, _options?: { signal?: AbortSignal }) => ({ ok: true }));
  return { get, getText, getBlob, post, forRuntime: vi.fn(() => ({ post })), forSession: vi.fn(() => ({ post })), baseUrl: "https://app.matrix-os.com" };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Files workspace", () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  let objectUrlCounter = 0;
  const createObjectURL = vi.fn(() => `blob:mock/${objectUrlCounter++}`);
  const revokeObjectURL = vi.fn();
  let api: ReturnType<typeof makeApi>;

  beforeEach(() => {
    objectUrlCounter = 0;
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    URL.createObjectURL = createObjectURL as typeof URL.createObjectURL;
    URL.revokeObjectURL = revokeObjectURL as typeof URL.revokeObjectURL;
    api = makeApi();
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://app.matrix-os.com",
      runtimeSlot: "pr-919",
      authGeneration: 3,
      organizationId: "org_matrix_team",
      organizationStatus: "member",
      api: api as never,
    });
    useTabs.setState({ tabs: [], activeTabId: null });
    useDesktopSurfaces.setState(useDesktopSurfaces.getInitialState(), true);
    useDesktopEditor.setState(useDesktopEditor.getInitialState(), true);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });

  it("keeps the organization drive pane mounted across ordinary Files tab switches", async () => {
    const view = render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    expect(view.container.querySelector("[data-retained-pane] h2")?.textContent).not.toBe("Organization drives");
    fireEvent.click(screen.getByRole("tab", { name: "Organization drives" }));
    const heading = await screen.findByRole("heading", { name: "Organization drives" });
    fireEvent.click(screen.getByRole("tab", { name: "Matrix home" }));
    expect(heading.isConnected).toBe(true);
    expect(heading.closest("[data-retained-pane]")?.getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "Organization drives" }));
    expect(screen.getByRole("heading", { name: "Organization drives" })).toBe(heading);
  });

  it("hides Organization drives when a complete listing confirms no organizations", () => {
    useConnection.setState({ organizationId: null, organizationStatus: "none" });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);

    expect(screen.queryByRole("tab", { name: "Organization drives" })).toBeNull();
  });

  it("clears a selected organization drive when membership ends", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.click(screen.getByRole("tab", { name: "Organization drives" }));
    await screen.findByRole("heading", { name: "Organization drives" });

    act(() => useConnection.setState({ organizationId: null, organizationStatus: "none" }));
    expect(screen.queryByRole("tab", { name: "Organization drives" })).toBeNull();

    act(() => useConnection.setState({ organizationId: "org_matrix_team", organizationStatus: "member" }));
    expect(screen.getByRole("tab", { name: "Organization drives" }).getAttribute("aria-selected")).toBe("false");
    expect(screen.queryByRole("heading", { name: "Organization drives" })).toBeNull();
  });

  it("retains same-tab Back and Forward history after the parent tab path updates", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await screen.findByRole("button", { name: "Open workspaces" });
    fireEvent.doubleClick(screen.getByRole("button", { name: "Open workspaces" }));
    await screen.findByRole("button", { name: "Open matrix-os" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Back" }).hasAttribute("disabled")).toBe(false));
    fireEvent.doubleClick(screen.getByRole("button", { name: "Open matrix-os" }));
    await screen.findByRole("button", { name: "Open package.json" });

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByRole("button", { name: "Open app.ts" });
    expect(screen.getByRole("button", { name: "Forward" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByRole("button", { name: "Open README.md" });
    expect(screen.getByRole("button", { name: "Back" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await screen.findByRole("button", { name: "Open app.ts" });
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await screen.findByRole("button", { name: "Open package.json" });
    expect(screen.getByRole("button", { name: "Forward" }).hasAttribute("disabled")).toBe(true);
  });

  it("starts external folder tabs at their requested path and isolates each tab history", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    await screen.findByRole("button", { name: "Open app.ts" });
    act(() => { useFilesNavigation.getState().navigate("workspaces/matrix-os"); });
    await screen.findByRole("button", { name: "Open package.json" });
    expect(screen.getByRole("button", { name: "Back" }).hasAttribute("disabled")).toBe(true);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Open packages" }));
    await screen.findByRole("button", { name: "Open gateway" });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByRole("button", { name: "Open package.json" });
    expect(screen.getByRole("button", { name: "Back" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Forward" }).hasAttribute("disabled")).toBe(false);

    fireEvent.click(screen.getByRole("tab", { name: "workspaces" }));
    await screen.findByRole("button", { name: "Open app.ts" });
    expect(screen.getByRole("button", { name: "Back" }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Forward" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByRole("button", { name: "Open README.md" });
    fireEvent.click(screen.getByRole("tab", { name: "matrix-os" }));
    await screen.findByRole("button", { name: "Open package.json" });
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await screen.findByRole("button", { name: "Open gateway" });
  });

  it.each(["runtimeSlot", "authGeneration"] as const)("discards folder history when %s changes", async (key) => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    await screen.findByRole("button", { name: "Open app.ts" });
    await act(async () => {
      useConnection.setState(key === "runtimeSlot" ? { runtimeSlot: "replacement" } : { authGeneration: 4 });
    });
    await screen.findByRole("button", { name: "Open README.md" });
    expect(screen.getByRole("button", { name: "Back" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Forward" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Open app.ts" })).toBeNull();
  });

  it("consumes project navigation in the real Files browser and reuses the folder tab", async () => {
    useFilesNavigation.getState().navigate("workspaces/matrix-os");
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    expect(await screen.findByRole("button", { name: "Open package.json" })).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/api/files/list?path=workspaces%2Fmatrix-os");
    act(() => { useFilesNavigation.getState().navigate("workspaces/matrix-os"); });
    await waitFor(() => expect(useFilesNavigation.getState().request).toBeNull());
    expect(screen.getAllByRole("tab", { name: "matrix-os" })).toHaveLength(1);
    expect(screen.getByRole("tab", { name: "matrix-os" }).getAttribute("aria-selected")).toBe("true");
  });
  it("discards navigation queued for another runtime", async () => {
    useFilesNavigation.getState().navigate("workspaces/matrix-os");
    useConnection.setState({ runtimeSlot: "other" });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await waitFor(() => expect(useFilesNavigation.getState().request).toBeNull());
    expect(api.get).not.toHaveBeenCalledWith("/api/files/list?path=workspaces%2Fmatrix-os");
  });
  it("keeps folders in one pane and opens a selected file in an optional preview", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    const workspaces = await screen.findByRole("button", { name: "Open workspaces" });

    fireEvent.click(workspaces);
    expect(screen.queryByRole("region", { name: "File preview" })).toBeNull();
    expect(screen.getByTestId("files-workspace-panes").getAttribute("data-layout")).toBe("browser");

    fireEvent.doubleClick(workspaces);
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));
    expect(await screen.findByRole("region", { name: "File preview" })).toBeTruthy();
    expect(screen.getByTestId("files-workspace-panes").getAttribute("data-layout")).toBe("preview");
  });

  it("offers no standalone file or folder share: projects are the only live-shareable resource", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    const workspaces = await screen.findByRole("button", { name: "Open workspaces" });

    fireEvent.click(workspaces);
    expect(screen.queryByRole("button", { name: /^Share\b/i })).toBeNull();

    fireEvent.doubleClick(workspaces);
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));
    expect(await screen.findByRole("region", { name: "File preview" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Share\b/i })).toBeNull();
  });

  it("shows the designed empty-folder preview state", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);

    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open empty" }));

    expect(await screen.findByText("This folder is empty.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "File preview" })).toBeNull();
  });

  it("opens a folder in a retained Files tab from its context menu", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    const workspaces = await screen.findByRole("button", { name: "Open workspaces" });

    fireEvent.contextMenu(workspaces);
    fireEvent.click(await screen.findByText("Open in new tab"));

    expect((await screen.findByRole("tab", { name: "workspaces" })).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Matrix home" }).getAttribute("aria-selected")).toBe("false");
    expect(await screen.findByRole("button", { name: "Open app.ts" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Matrix home" }));
    expect(await screen.findByRole("button", { name: "Open README.md" })).toBeTruthy();
  });

  async function chooseFileAction(target: HTMLElement, name: string) {
    fireEvent.contextMenu(target);
    fireEvent.click(await screen.findByRole("menuitem", { name, exact: true }));
  }

  it("uses the preview dialog, ordinary Open, and the Web-relative Copy Path from a file menu", async () => {
    const writeText = vi.fn(async (_value: string) => undefined);
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
    try {
      render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
      const readme = await screen.findByRole("button", { name: "Open README.md" });
      await chooseFileAction(readme, "Quick Look");
      const quickLook = await screen.findByRole("dialog", { name: "Quick Look" });
      expect(await within(quickLook).findByText(/A remote home you can inspect/)).toBeTruthy();
      fireEvent.click(within(quickLook).getByRole("button", { name: "Close Quick Look" }));
      expect(screen.queryByRole("region", { name: "File preview" })).toBeNull();

      await chooseFileAction(readme, "Copy Path");
      expect(writeText).toHaveBeenCalledExactlyOnceWith("README.md");
      await chooseFileAction(readme, "Open");
      expect(await screen.findByRole("region", { name: "File preview" })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refreshes both folder tabs after Copy, Cut, and Duplicate, and consumes only a confirmed Cut", async () => {
    const root = [{ name: "README.md", type: "file" }, { name: "empty", type: "directory" }];
    const empty: typeof root = [];
    api.get.mockImplementation(async (path) => ({
      entries: path === "/api/files/list?path=" ? root
        : path === "/api/files/list?path=empty" ? empty : [],
    }));
    api.post.mockImplementation(async (path, body) => {
      if (path === "/api/files/copy" && JSON.stringify(body) === JSON.stringify({ from: "README.md", to: "empty/README.md" })) {
        empty.push({ name: "README.md", type: "file" });
      } else if (path === "/api/files/rename" && JSON.stringify(body) === JSON.stringify({ from: "empty/README.md", to: "README.md" })) {
        if (root.some((entry) => entry.name === "README.md")) throw new AppError("server", { httpStatus: 409 });
        root.push(empty.pop()!);
      } else if (path === "/api/files/duplicate" && JSON.stringify(body) === JSON.stringify({ path: "README.md" })) {
        root.push({ name: "README copy.md", type: "file" });
      } else {
        throw new Error("Unexpected Files action in fixture");
      }
      return { ok: true };
    });

    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    const activeListing = () => within(screen.getByTestId("files-home-content"))
      .getAllByTestId("files-listing").find((listing) => listing.closest('[data-active="true"]'))!;
    await chooseFileAction(await screen.findByRole("button", { name: "Open README.md" }), "Copy");
    await chooseFileAction(screen.getByRole("button", { name: "Open empty" }), "Open in new tab");
    await screen.findByText("This folder is empty.");
    await chooseFileAction(activeListing(), "Paste");
    const copied = await screen.findByRole("button", { name: "Open README.md" });
    expect(empty).toEqual([{ name: "README.md", type: "file" }]);

    await chooseFileAction(copied, "Cut");
    fireEvent.click(screen.getByRole("tab", { name: "Matrix home" }));
    await screen.findByRole("button", { name: "Open README.md" });
    await chooseFileAction(activeListing(), "Paste");
    await waitFor(() => expect(api.get.mock.calls.filter(([path]) => path === "/api/files/list?path=").length).toBeGreaterThan(2));
    expect(empty).toHaveLength(1);
    expect(root.filter((entry) => entry.name === "README.md")).toHaveLength(1);

    // Remove the conflict in the fixture, then retry from the clipboard.
    root.splice(root.findIndex((entry) => entry.name === "README.md"), 1);
    await screen.findByRole("button", { name: "Open README.md" });
    await chooseFileAction(activeListing(), "Paste");
    await waitFor(() => expect(empty).toHaveLength(0));
    const moved = await screen.findByRole("button", { name: "Open README.md" });
    await chooseFileAction(moved, "Duplicate");
    expect(await screen.findByRole("button", { name: "Open README copy.md" })).toBeTruthy();
    expect(api.forSession).toHaveBeenCalledWith({ runtimeSlot: "pr-919", authGeneration: 3 });
    fireEvent.contextMenu(activeListing());
    await screen.findByRole("menuitem", { name: "New folder…" });
    expect(screen.queryByRole("menuitem", { name: "Paste" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    fireEvent.click(screen.getByRole("tab", { name: "empty" }));
    expect(await screen.findByText("This folder is empty.")).toBeTruthy();
  });

  it("keeps a retained tab usable when another tab moves its parent folder", async () => {
    let moved = false;
    api.get.mockImplementation(async (route) => {
      if (moved) {
        if (route.startsWith("/api/files/list?path=workspaces%2Fmatrix-os")) {
          throw new AppError("server", { httpStatus: 404 });
        }
        if (route === "/api/files/list?path=workspaces") {
          return { entries: LIST[route]!.entries.filter((entry) => entry.name !== "matrix-os") };
        }
        if (route === "/api/files/list?path=empty") return { entries: [{ name: "matrix-os", type: "directory" }] };
        if (route.startsWith("/api/files/list?path=empty%2Fmatrix-os")) {
          return LIST[route.replace("empty%2Fmatrix-os", "workspaces%2Fmatrix-os")] ?? { entries: [] };
        }
      }
      return LIST[route] ?? { entries: [] };
    });
    api.post.mockImplementation(async (route, body) => {
      expect(route).toBe("/api/files/rename");
      expect(body).toEqual({ from: "workspaces/matrix-os", to: "empty/matrix-os" });
      moved = true;
      return { ok: true };
    });

    // Every Files tab keeps its listing mounted. A role query over the whole
    // document walks all of those hidden panes, and on a loaded runner one
    // check takes about half a second. The paste refresh renders after the
    // query starts, so two slow checks used up findBy's one-second window.
    // Query only the active tab's pane, which is what the user can see.
    const activeTab = () => {
      const pane = screen.getByTestId("files-home-content")
        .querySelector<HTMLElement>('[data-retained-pane][data-active="true"]');
      if (!pane) throw new Error("No active Files tab");
      return within(pane);
    };
    const findInActiveTab = (name: string) => waitFor(() => activeTab().getByRole("button", { name }));

    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await chooseFileAction(await findInActiveTab("Open workspaces"), "Open in new tab");
    await chooseFileAction(await findInActiveTab("Open matrix-os"), "Open in new tab");
    fireEvent.doubleClick(await findInActiveTab("Open packages"));
    await findInActiveTab("Open gateway");

    fireEvent.click(screen.getByRole("tab", { name: "workspaces" }));
    await chooseFileAction(await findInActiveTab("Open matrix-os"), "Cut");
    fireEvent.click(screen.getByRole("tab", { name: "Matrix home" }));
    await chooseFileAction(await findInActiveTab("Open empty"), "Open in new tab");
    const emptyFolder = await waitFor(() => activeTab().getByText("This folder is empty."));
    await chooseFileAction(emptyFolder, "Paste");
    await findInActiveTab("Open matrix-os");

    fireEvent.click(screen.getByRole("tab", { name: "packages" }));
    expect(await findInActiveTab("Open gateway")).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/api/files/list?path=empty%2Fmatrix-os%2Fpackages");
    expect(activeTab().queryByRole("button", { name: "Try again" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "workspaces" }));
    expect(await findInActiveTab("Open app.ts")).toBeTruthy();
    expect(activeTab().queryByRole("button", { name: "Open matrix-os" })).toBeNull();
  });

  it("keeps managed items read-only and discards a personal clipboard after visiting Organization drives", async () => {
    api.get.mockResolvedValueOnce({ entries: [
      { name: "README.md", type: "file" },
      { name: "system", type: "directory" },
    ] });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await chooseFileAction(await screen.findByRole("button", { name: "Open README.md" }), "Copy");
    fireEvent.contextMenu(screen.getByRole("button", { name: "Open system" }));
    await screen.findByRole("menuitem", { name: "Open", exact: true });
    for (const name of ["Copy", "Cut", "Duplicate", "Move to Trash"]) {
      expect(screen.queryByRole("menuitem", { name, exact: true })).toBeNull();
    }
    fireEvent.click(screen.getByRole("menuitem", { name: "Open", exact: true }));
    await screen.findByText("This folder is empty.");
    fireEvent.contextMenu(screen.getByTestId("files-listing"));
    expect(screen.queryByRole("menuitem", { name: "Paste", exact: true })).toBeNull();
    await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Paste", exact: true })).toBeNull());
    const menu = screen.queryByRole("menu");
    if (menu) fireEvent.keyDown(menu, { key: "Escape" });

    fireEvent.click(screen.getByRole("tab", { name: "Organization drives" }));
    await screen.findByRole("heading", { name: "Organization drives" });
    fireEvent.click(screen.getByRole("tab", { name: "system" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByRole("button", { name: "Open README.md" });
    fireEvent.contextMenu(screen.getByTestId("files-listing"));
    await screen.findByRole("menuitem", { name: "New folder…" });
    expect(screen.queryByRole("menuitem", { name: "Paste", exact: true })).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("aborts an in-flight paste on another computer and discards the old clipboard", async () => {
    let finish!: (value: { ok: boolean }) => void;
    api.post.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await chooseFileAction(await screen.findByRole("button", { name: "Open README.md" }), "Cut");
    await chooseFileAction(screen.getByRole("button", { name: "Open empty" }), "Open");
    await screen.findByText("This folder is empty.");
    await chooseFileAction(screen.getByTestId("files-listing"), "Paste");

    const signal = api.post.mock.calls[0]?.[2]?.signal;
    expect(signal?.aborted).toBe(false);
    const second = makeApi();
    act(() => useConnection.setState({ runtimeSlot: "other", authGeneration: 4, api: second as never }));
    expect(signal?.aborted).toBe(true);
    await act(async () => finish({ ok: true }));
    await screen.findByRole("button", { name: "Open README.md" });
    fireEvent.contextMenu(screen.getByTestId("files-listing"));
    await screen.findByRole("menuitem", { name: "New folder…" });
    expect(screen.queryByRole("menuitem", { name: "Paste", exact: true })).toBeNull();
    expect(second.post).not.toHaveBeenCalled();
  });

  it("creates a named file in the current writable folder and opens the exact path for editing", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    await screen.findByRole("button", { name: "Open app.ts" });
    const create = screen.getByRole("button", { name: "Create", exact: true });
    expect(create.textContent).toBe("");
    expect(create.getAttribute("aria-haspopup")).toBe("menu");
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.keyDown(create, { key: "Enter" });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent?.trim())).toEqual(["New Folder", "New File"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "New File", exact: true }));

    const name = screen.getByRole("textbox", { name: "File name" });
    expect(document.activeElement).toBe(name);
    expect(screen.getByText("Create inside workspaces.")).toBeTruthy();
    fireEvent.change(name, { target: { value: "../another-project.md" } });
    fireEvent.click(screen.getByRole("button", { name: "Create file" }));
    expect(screen.getByRole("alert").textContent).toMatch(/file name without slashes/);
    expect(api.post).not.toHaveBeenCalled();

    api.post.mockRejectedValueOnce(new AppError("server", { httpStatus: 409 }));
    fireEvent.change(name, { target: { value: "app.ts" } });
    fireEvent.click(screen.getByRole("button", { name: "Create file" }));
    expect(await screen.findByText("The file name or folder is unavailable. Check the name and try again.")).toBeTruthy();
    expect(name).toHaveProperty("value", "app.ts");

    fireEvent.change(name, { target: { value: "notes%20.md:123" } });
    fireEvent.click(screen.getByRole("button", { name: "Create file" }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/api/files/touch", {
      path: "workspaces/notes%20.md:123",
    }, expect.objectContaining({ signal: expect.any(AbortSignal) })));
    await waitFor(() => expect(useDesktopEditor.getState().activePath).toBe("workspaces/notes%20.md:123"));
    expect(api.get.mock.calls.filter(([path]) => path === "/api/files/list?path=workspaces")).toHaveLength(2);
  });

  it("does not open a created file after switching computers during the request", async () => {
    let finishCreate!: (result: { ok: boolean }) => void;
    api.post.mockReturnValueOnce(new Promise(resolve => { finishCreate = resolve; }));
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.keyDown(await screen.findByRole("button", { name: "Create", exact: true }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New File", exact: true }));
    fireEvent.change(screen.getByRole("textbox", { name: "File name" }), { target: { value: "notes.md" } });
    fireEvent.click(screen.getByRole("button", { name: "Create file" }));

    const request = api.post.mock.calls[0]!;
    expect(api.forRuntime).toHaveBeenCalledExactlyOnceWith("pr-919");
    expect(request[1]).toEqual({ path: "notes.md" });
    act(() => useConnection.setState({ runtimeSlot: "primary", authGeneration: 4, api: makeApi() as never }));
    expect(request[2]?.signal?.aborted).toBe(true);
    await act(async () => finishCreate({ ok: true }));
    expect(useDesktopEditor.getState().activePath).toBeNull();
  });

  it("creates a folder from the listing context menu and refreshes the active tab", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await screen.findByRole("button", { name: "Open workspaces" });

    fireEvent.contextMenu(screen.getAllByTestId("files-listing").at(-1)!);
    fireEvent.click(await screen.findByText("New folder…"));
    const folderNameInput = screen.getByRole("textbox", { name: "Folder name" });
    expect(document.activeElement).toBe(folderNameInput);
    fireEvent.change(folderNameInput, { target: { value: "Ideas" } });
    fireEvent.click(screen.getByRole("button", { name: "Create folder" }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/files/mkdir", { path: "Ideas" }));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });

  it("returns keyboard focus to the plus after cancelling a creation dialog", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    const create = await screen.findByRole("button", { name: "Create", exact: true });
    create.focus();
    fireEvent.keyDown(create, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New Folder", exact: true }));
    expect(screen.getByRole("textbox", { name: "Folder name" })).toBe(document.activeElement);
    fireEvent.click(screen.getByRole("button", { name: "Cancel", exact: true }));
    await waitFor(() => expect(document.activeElement).toBe(create));
  });

  it("keeps folder creation from the plus menu scoped to the tab that opened the dialog", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    const workspaces = await screen.findByRole("button", { name: "Open workspaces" });
    fireEvent.contextMenu(workspaces);
    fireEvent.click(await screen.findByText("Open in new tab"));
    await screen.findByRole("button", { name: "Open app.ts" });

    fireEvent.keyDown(screen.getByRole("button", { name: "Create", exact: true }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New Folder", exact: true }));
    fireEvent.change(screen.getByRole("textbox", { name: "Folder name" }), {
      target: { value: "Ideas" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "Matrix home", hidden: true }));
    fireEvent.click(screen.getByRole("button", { name: "Create folder" }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      "/api/files/mkdir",
      { path: "workspaces/Ideas" },
    ));
    await waitFor(() => expect(api.get.mock.calls.filter(
      ([path]) => path === "/api/files/list?path=workspaces",
    )).toHaveLength(2));
    expect(api.get.mock.calls.filter(
      ([path]) => path === "/api/files/list?path=",
    )).toHaveLength(1);
  });

  it("cancels folder creation when the selected computer changes", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await screen.findByRole("button", { name: "Open workspaces" });

    fireEvent.contextMenu(screen.getByTestId("files-listing"));
    fireEvent.click(await screen.findByText("New folder…"));
    fireEvent.change(screen.getByRole("textbox", { name: "Folder name" }), {
      target: { value: "Ideas" },
    });
    act(() => {
      useConnection.setState({ runtimeSlot: "pr-920" });
    });

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New folder" })).toBeNull());
    expect(api.post).not.toHaveBeenCalled();
  });

  it("closes the optional preview without changing the open folder", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));
    expect(await screen.findByRole("region", { name: "File preview" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
    expect(screen.queryByRole("region", { name: "File preview" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open app.ts" })).toBeTruthy();
  });

  it("opens a previewed text file in the first-class Editor", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));

    fireEvent.keyDown(screen.getByRole("button", { name: "File actions" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in Editor" }));

    expect(useDesktopEditor.getState().activePath).toBe("workspaces/app.ts");
    expect(useTabs.getState().tabs).toContainEqual(expect.objectContaining({ kind: "editor" }));
  });

  it.each(["closed", "minimized"] as const)("restores and raises the %s Editor from an empty file preview", async (mode) => {
    const editorId = useTabs.getState().openTab(EDITOR_WORKSPACE_TAB_SPEC);
    const filesId = useTabs.getState().openTab({ kind: "files", title: "Files", slug: "files", closable: false });
    const surfaces = useDesktopSurfaces.getState();
    surfaces.reconcileTabs([editorId, filesId], { width: 1280, height: 800 });
    if (mode === "closed") surfaces.closeSurface(editorId);
    else surfaces.minimizeSurface(editorId);
    surfaces.activateSurface(filesId);
    expect(isDesktopSurfaceVisible(editorId, useDesktopSurfaces.getState())).toBe(false);
    api = makeApi({ statFor: () => ({ size: 0 }), textFor: () => "" });
    useConnection.setState({ api: api as never });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));
    await waitFor(() => expect(api.getText).toHaveBeenCalled());

    fireEvent.keyDown(screen.getByRole("button", { name: "File actions" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in Editor" }));

    const updated = useDesktopSurfaces.getState();
    expect(useDesktopEditor.getState().activePath).toBe("workspaces/app.ts");
    expect(isDesktopSurfaceVisible(editorId, updated)).toBe(true);
    expect(updated.surfaces[editorId]!.zIndex).toBeGreaterThan(updated.surfaces[filesId]!.zIndex);
    expect(useTabs.getState().activeTabId).toBe(editorId);
    expect(useTabs.getState().tabs.filter(tab => tab.kind === "editor").map(tab => tab.id)).toEqual([editorId]);
  });

  it("shows an unsupported state without reading unknown file bytes", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.click(await screen.findByRole("button", { name: "Open archive.zip" }));

    expect(await screen.findByRole("heading", { name: "Preview not available" })).toBeTruthy();
    expect(screen.getByText("This file type can’t be previewed here.")).toBeTruthy();
    expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining("/api/files/stat"));
    expect(api.getText).not.toHaveBeenCalled();
    expect(api.getBlob).not.toHaveBeenCalled();
  });

  it("distinguishes missing and permission preview failures", async () => {
    const missing = makeApi({
      statImpl: async () => { throw new AppError("notFound", { detail: "not_found" }); },
    });
    useConnection.setState({ api: missing as never });
    const first = render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));
    expect(await screen.findByRole("heading", { name: "File not found" })).toBeTruthy();
    expect(screen.getByText("It may have been moved or deleted.")).toBeTruthy();
    first.unmount();

    const denied = makeApi({
      statImpl: async () => { throw new AppError("unauthorized", { detail: "permission_denied" }); },
    });
    useConnection.setState({ api: denied as never });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));
    expect(await screen.findByRole("heading", { name: "Permission required" })).toBeTruthy();
    expect(screen.getByText("You don’t have permission to preview this file.")).toBeTruthy();
  });

  it("retries a recoverable preview failure in place", async () => {
    const statImpl = vi.fn()
      .mockRejectedValueOnce(new AppError("server"))
      .mockResolvedValueOnce({ size: 128 });
    const custom = makeApi({ statImpl });
    useConnection.setState({ api: custom as never });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));

    expect(await screen.findByRole("heading", { name: "Couldn’t load preview" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText(/A remote home you can inspect/)).toBeTruthy();
    expect(statImpl).toHaveBeenCalledTimes(2);
  });

  it("browses folders with breadcrumbs and previews markdown", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.click(await screen.findByRole("button", { name: "Open README.md" }));
    expect(await screen.findByRole("heading", { name: "Matrix files" })).not.toBeNull();

    fireEvent.doubleClick(screen.getByRole("button", { name: "Open workspaces" }));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/files/list?path=workspaces"));
    expect(screen.getByRole("button", { name: "Matrix home" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "workspaces" })).not.toBeNull();
  });

  it("previews bounded code as selectable text", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));
    await waitFor(() => expect(api.getText).toHaveBeenCalledWith("/api/files/blob?path=workspaces%2Fapp.ts", { maxBytes: 1024 * 1024 }));
    expect(screen.getByText(/A remote home you can inspect/).closest("pre")).not.toBeNull();
  });

  it("fails closed when a text stat omits a size instead of fetching the full blob", async () => {
    const custom = makeApi({ statFor: () => ({}) });
    useConnection.setState({ api: custom as never });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));
    expect(await screen.findByText(/too large to preview/i)).not.toBeNull();
    expect(custom.getText).not.toHaveBeenCalled();
  });

  it("previews images through the authenticated api client and revokes the object URL on unmount", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open hero.png" }));
    const image = await screen.findByRole("img", { name: "hero.png" });
    await waitFor(() =>
      expect(api.getBlob).toHaveBeenCalledWith("/api/files/blob?path=workspaces%2Fhero.png", { maxBytes: 10 * 1024 * 1024 }),
    );
    const src = image.getAttribute("src") ?? "";
    expect(src).toMatch(/^blob:mock\//);
    expect(src).not.toMatch(/token|bearer/i);
    const created = createObjectURL.mock.results.at(-1)!.value as string;
    cleanup();
    expect(revokeObjectURL).toHaveBeenCalledWith(created);
  });

  it("fails closed when an image stat omits a size instead of fetching the blob", async () => {
    const custom = makeApi({ statFor: () => ({}) });
    useConnection.setState({ api: custom as never });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open hero.png" }));
    expect(await screen.findByText(/too large to preview/i)).not.toBeNull();
    expect(custom.getBlob).not.toHaveBeenCalled();
  });

  it("clears the file preview and issues no stale request when the selected computer changes", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));
    expect(await screen.findByText(/A remote home you can inspect/)).not.toBeNull();

    api.getText.mockClear();
    api.getBlob.mockClear();
    api.get.mockClear();
    await act(async () => {
      useConnection.setState({ runtimeSlot: "pr-920" });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "File preview" })).toBeNull();
      expect(screen.getByTestId("files-workspace-panes").getAttribute("data-layout")).toBe("browser");
      expect(api.get).toHaveBeenCalledWith("/api/files/list?path=");
    });
    expect(api.getText).not.toHaveBeenCalled();
    expect(api.getBlob).not.toHaveBeenCalled();
    const staleStat = api.get.mock.calls.find(
      ([p]) => String(p).includes("/api/files/stat") && String(p).includes("app.ts"),
    );
    expect(staleStat).toBeUndefined();
  });

  it("pins the session scope at fetch time even before React commits the switch", async () => {
    let resolveStat!: (value: { size: number }) => void;
    const statPromise = new Promise<{ size: number }>((resolve) => {
      resolveStat = resolve;
    });
    const custom = makeApi({ statImpl: () => statPromise });
    useConnection.setState({ api: custom as never });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));

    // The store commits the replacement session before React re-renders and
    // runs the effect cleanup; the stat can settle inside that gap, so the
    // cancelled flag alone cannot stop the follow-up blob fetch.
    await act(async () => {
      useConnection.setState({ authGeneration: 4 });
      resolveStat({ size: 128 });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "File preview" })).toBeNull();
    });
    expect(custom.getText).not.toHaveBeenCalled();
  });

  it("does not fetch a text blob against the new computer when the slot changes mid-stat", async () => {
    let resolveStat!: (value: { size: number }) => void;
    const statPromise = new Promise<{ size: number }>((resolve) => {
      resolveStat = resolve;
    });
    const custom = makeApi({ statImpl: () => statPromise });
    useConnection.setState({ api: custom as never });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));

    // Switch the selected computer while the stat request is still pending.
    act(() => {
      useConnection.setState({ runtimeSlot: "pr-920" });
    });
    await act(async () => {
      resolveStat({ size: 128 });
      await Promise.resolve();
    });

    expect(custom.getText).not.toHaveBeenCalled();
  });

  it("does not fetch an image blob against the new computer when the slot changes mid-stat", async () => {
    let resolveStat!: (value: { size: number }) => void;
    const statPromise = new Promise<{ size: number }>((resolve) => {
      resolveStat = resolve;
    });
    const custom = makeApi({ statImpl: () => statPromise });
    useConnection.setState({ api: custom as never });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open hero.png" }));

    act(() => {
      useConnection.setState({ runtimeSlot: "pr-920" });
    });
    await act(async () => {
      resolveStat({ size: 128 });
      await Promise.resolve();
    });

    expect(custom.getBlob).not.toHaveBeenCalled();
  });

  it("clears the preview when the session identity changes on the same computer", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));
    expect(await screen.findByText(/A remote home you can inspect/)).not.toBeNull();

    api.getText.mockClear();
    api.get.mockClear();
    // Same runtime slot, but a replacement signed-in session (new credential).
    await act(async () => {
      useConnection.setState({ authGeneration: 4 });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "File preview" })).toBeNull();
      expect(screen.getByTestId("files-workspace-panes").getAttribute("data-layout")).toBe("browser");
      expect(api.get).toHaveBeenCalledWith("/api/files/list?path=");
    });
    expect(api.getText).not.toHaveBeenCalled();
    const staleStat = api.get.mock.calls.find(
      ([p]) => String(p).includes("/api/files/stat") && String(p).includes("app.ts"),
    );
    expect(staleStat).toBeUndefined();
  });

  it("shows loading for a newly selected file rather than the previous file's content", async () => {
    let resolveSecondStat!: (value: { size: number }) => void;
    const secondStat = new Promise<{ size: number }>((resolve) => {
      resolveSecondStat = resolve;
    });
    const custom = makeApi({
      textFor: (path) => `content of ${path}`,
      statImpl: (path) => (path.includes("util.ts") ? secondStat : Promise.resolve({ size: 128 })),
    });
    useConnection.setState({ api: custom as never });
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Open workspaces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open app.ts" }));
    expect(
      await screen.findByText("content of /api/files/blob?path=workspaces%2Fapp.ts"),
    ).not.toBeNull();

    // Switch to another text file whose stat has not resolved yet.
    fireEvent.click(screen.getByRole("button", { name: "Open util.ts" }));
    expect(
      screen.queryByText("content of /api/files/blob?path=workspaces%2Fapp.ts"),
    ).toBeNull();
    expect(screen.getByText("Loading preview…")).not.toBeNull();

    await act(async () => {
      resolveSecondStat({ size: 128 });
      await Promise.resolve();
    });
    expect(
      await screen.findByText("content of /api/files/blob?path=workspaces%2Futil.ts"),
    ).not.toBeNull();
  });

  it("enters directories with the keyboard", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    const workspaces = await screen.findByRole("button", { name: "Open workspaces" });

    // Keyboard and screen-reader users cannot double-click; Enter on a
    // directory row must navigate into it.
    fireEvent.keyDown(workspaces, { key: "Enter" });

    expect(await screen.findByRole("button", { name: "Open app.ts" })).not.toBeNull();
  });

  it("hides browser entries loaded under a previous session scope", async () => {
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await waitFor(() => expect(screen.getByRole("button", { name: "Open workspaces" })).toBeTruthy());

    // A replacement session can keep the same runtime slot; the previous
    // owner's directory listing must not stay visible or clickable.
    api.get.mockClear();
    api.get.mockResolvedValue({ entries: [] });
    await act(async () => {
      useConnection.setState({ authGeneration: 4 });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith("/api/files/list?path=");
      expect(screen.queryByRole("button", { name: "Open workspaces" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Open README.md" })).toBeNull();
    });
  });
});

describe("resolveActivePath", () => {
  it("returns the stored path when slot and auth generation match", () => {
    expect(
      resolveActivePath({ slot: "pr-919", authGeneration: 3, path: "workspaces/app.ts" }, "pr-919", 3),
    ).toBe("workspaces/app.ts");
  });

  it("returns null when the stored slot differs", () => {
    expect(
      resolveActivePath({ slot: "pr-919", authGeneration: 3, path: "workspaces/app.ts" }, "pr-920", 3),
    ).toBeNull();
  });

  it("returns null when the auth generation differs", () => {
    expect(
      resolveActivePath({ slot: "pr-919", authGeneration: 3, path: "workspaces/app.ts" }, "pr-919", 4),
    ).toBeNull();
  });

  it("returns null when nothing is selected", () => {
    expect(resolveActivePath(null, "pr-919", 3)).toBeNull();
  });
});
