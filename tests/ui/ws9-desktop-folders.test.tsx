// @vitest-environment jsdom
import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { KyselyPGlite } from "kysely-pglite";
import { OsViewStateWithExtrasResponseSchema, type DesktopFolder } from "@matrix-os/contracts";
import { OsViewStateRepository } from "../../packages/gateway/src/os-view-state/repository.js";
import { createOsViewStateRoutes } from "../../packages/gateway/src/os-view-state/routes.js";
import {
  DesktopFolderTile,
  DesktopFoldersLayer,
  NEW_FOLDER_NAME,
  createDesktopExtrasClient,
  createDesktopModule,
  createFetchDesktopExtrasTransport,
  useDesktopExtras,
  useDesktopFolders,
  type DesktopExtrasClient,
  type DesktopFolderAppRenderer,
} from "../../packages/ui/src/desktop";

const NAMES: Record<string, string> = Object.fromEntries(
  ["a", "b", "c", "d", "e", "f"].map((id) => [`apps/${id}`, `App ${id.toUpperCase()}`]),
);
const apps: DesktopFolderAppRenderer = {
  name: (path) => NAMES[path] ?? null,
  icon: (path) => <i data-mini={path} />,
  open: () => {},
};
const hex = (seed: number) => seed.toString(16).padStart(32, "0");
const folder = (items: string[]): DesktopFolder => ({ folderId: `osvf_${hex(1)}`, name: "Work apps", items, x: 20, y: 20 });

describe("Desktop/Folder tile variants (Figma 3180:146083)", () => {
  afterEach(cleanup);

  it("shows the empty glyph for an empty folder, never a 2×2 grid", () => {
    const { container } = render(<DesktopFolderTile folder={folder([])} apps={apps} />);
    expect(container.querySelectorAll("[data-mini]")).toHaveLength(0);
    expect(container.querySelector("[data-folder-count]")?.getAttribute("data-folder-count")).toBe("0");
  });

  it("previews up to four apps 2×2 and five or more 3×3", () => {
    const four = render(<DesktopFolderTile folder={folder(["apps/a", "apps/b", "apps/c", "apps/d"])} apps={apps} />);
    expect(four.container.querySelector("[style*='grid-template-columns']")?.getAttribute("style")).toContain("repeat(2,");
    four.unmount();
    const five = render(<DesktopFolderTile folder={folder(["apps/a", "apps/b", "apps/c", "apps/d", "apps/e"])} apps={apps} />);
    expect(five.container.querySelector("[style*='grid-template-columns']")?.getAttribute("style")).toContain("repeat(3,");
    expect(five.container.querySelectorAll("[data-mini]")).toHaveLength(5);
  });

  it("marks drag-over and selected states", () => {
    const { container, rerender } = render(<DesktopFolderTile folder={folder([])} apps={apps} dragOver />);
    expect(container.querySelector("[data-folder-state]")?.getAttribute("data-folder-state")).toBe("drag-over");
    rerender(<DesktopFolderTile folder={folder([])} apps={apps} selected />);
    expect(container.querySelector("[data-folder-state]")?.getAttribute("data-folder-state")).toBe("selected");
  });
});

describe("Desktop folders on the real gateway", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: OsViewStateRepository;
  let app: Hono;
  let client: DesktopExtrasClient;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new OsViewStateRepository(pglite.dialect);
    await repository.bootstrap();
    app = new Hono();
    app.route("/api/os-view-state", createOsViewStateRoutes({ repository, getOwnerId: () => "owner-1", desktopExtrasEnabled: () => true }));
    client = createDesktopExtrasClient(createFetchDesktopExtrasTransport("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      return app.request(`${url.pathname}${url.search}`, init);
    }) as typeof fetch));
  });

  afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await repository.destroy();
  });

  async function saved() {
    return OsViewStateWithExtrasResponseSchema.parse(await (await app.request("/api/os-view-state?include=desktopExtras")).json());
  }

  function Harness() {
    const extras = useDesktopExtras(client, 0);
    const folders = useDesktopFolders(extras);
    return (
      <div data-status={extras.status}>
        <button type="button" onClick={() => folders.createFolder({ x: 200, y: 20 })}>New folder</button>
        <button type="button" onClick={() => folders.folders[0] && void folders.moveIntoFolder(folders.folders[0].folderId, "apps/a")}>Add A</button>
        <button type="button" onClick={() => folders.folders[0] && folders.commitFolderName(folders.folders[0].folderId, "Mine")}>Rename to Mine</button>        <DesktopFoldersLayer controller={folders} apps={apps} popoverZIndex={10} />
      </div>
    );
  }

  async function ready() {
    render(<Harness />);
    await waitFor(() => expect(document.querySelector("[data-status]")?.getAttribute("data-status")).toBe("ready"));
  }

  it("adds New folder already in rename; Enter saves the name", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const input = await screen.findByRole("textbox", { name: "New folder name" });
    fireEvent.change(input, { target: { value: "Work apps" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(async () => expect((await saved()).desktopExtras.folders.map((entry) => entry.name)).toEqual(["Work apps"]));
    expect(await screen.findByRole("button", { name: "Work apps folder, 0 apps" })).toBeTruthy();
  });

  it("never overwrites a rename another client made meanwhile, and says so", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "New folder name" }), { key: "Enter" });
    await waitFor(async () => expect((await saved()).desktopExtras.folders).toHaveLength(1));
    // Another surface renames the folder; this one hasn't reloaded yet.
    const other = await client.load();
    await client.update(other!, (latest) => ({
      desktopExtras: { folders: latest.desktopExtras.folders.map((folder) => ({ ...folder, name: "Theirs" })) },
    }));
    fireEvent.click(screen.getByRole("button", { name: "Rename to Mine" }));
    expect(await screen.findByText("This folder was renamed elsewhere to “Theirs”.")).toBeTruthy();
    expect((await saved()).desktopExtras.folders[0]?.name).toBe("Theirs");
  });

  it("keeps a rename made elsewhere while this rename field was open (Codex r2 P1)", async () => {
    function ReloadingHarness() {
      const [reloadKey, setReloadKey] = useState(0);
      const extras = useDesktopExtras(client, reloadKey);
      const folders = useDesktopFolders(extras);
      return (
        <div data-status={extras.status}>
          <button type="button" onClick={() => folders.createFolder({ x: 200, y: 20 })}>New folder</button>
          <button type="button" onClick={() => setReloadKey((key) => key + 1)}>Reload</button>
          <DesktopFoldersLayer controller={folders} apps={apps} popoverZIndex={10} />
        </div>
      );
    }
    render(<ReloadingHarness />);
    await waitFor(() => expect(document.querySelector("[data-status]")?.getAttribute("data-status")).toBe("ready"));
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "New folder name" }), { key: "Enter" });
    await waitFor(async () => expect((await saved()).desktopExtras.folders).toHaveLength(1));
    fireEvent.doubleClick(await screen.findByRole("button", { name: `${NEW_FOLDER_NAME} folder, 0 apps` }));
    fireEvent.click(await screen.findByRole("button", { name: `Rename ${NEW_FOLDER_NAME}` }));
    const input = await screen.findByRole("textbox", { name: "Folder name" });
    // Another surface renames it, and this Desktop picks that up while the field is still open.
    const other = await client.load();
    await client.update(other!, (latest) => ({
      desktopExtras: { folders: latest.desktopExtras.folders.map((folder) => ({ ...folder, name: "Theirs" })) },
    }));
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await screen.findByRole("dialog", { name: "Theirs" });
    fireEvent.change(input, { target: { value: "Mine" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("This folder was renamed elsewhere to “Theirs”.")).toBeTruthy();
    expect((await saved()).desktopExtras.folders[0]?.name).toBe("Theirs");
  });

  it("removes a new, unnamed folder on Esc (D-20)", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const input = await screen.findByRole("textbox", { name: "New folder name" });
    await waitFor(async () => expect((await saved()).desktopExtras.folders).toHaveLength(1));
    expect((await saved()).desktopExtras.folders[0]?.name).toBe(NEW_FOLDER_NAME);
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(async () => expect((await saved()).desktopExtras.folders).toHaveLength(0));
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("opens the popover on double click and dragging an app out puts its icon back on the Desktop", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "New folder name" }), { key: "Enter" });
    await waitFor(async () => expect((await saved()).desktopExtras.folders).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Add A" }));
    await waitFor(async () => expect((await saved()).desktopExtras.folders[0]?.items).toEqual(["apps/a"]));

    fireEvent.doubleClick(await screen.findByRole("button", { name: `${NEW_FOLDER_NAME} folder, 1 app` }));
    const dialog = await screen.findByRole("dialog", { name: NEW_FOLDER_NAME });
    expect(dialog.textContent).toContain("Drag apps in or out · click outside or press Esc to close");
    const item = dialog.querySelector("[data-folder-item='apps/a']") as HTMLElement;
    // jsdom lays everything out at 0×0, so any point away from the origin is outside the panel.
    await act(async () => {
      item.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 0, clientY: 0 }));
      item.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 500, clientY: 400 }));
    });
    await waitFor(async () => {
      const state = await saved();
      expect(state.desktopExtras.folders[0]?.items).toEqual([]);
      expect(state.document.desktop.icons.find((icon) => icon.path === "apps/a")).toEqual({ path: "apps/a", x: 468, y: 368 });
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("serves the same folder records through desktop.favorites() and pins through desktop.dock", async () => {
    const desktop = createDesktopModule(client);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "New folder name" }), { key: "Enter" });
    await waitFor(async () => expect((await saved()).desktopExtras.folders).toHaveLength(1));
    const [record] = (await saved()).desktopExtras.folders;
    expect(await desktop.favorites()).toEqual([{ kind: "folder", id: record!.folderId, name: record!.name, items: [] }]);

    await desktop.dock.pin("apps/a");
    await desktop.dock.pin("apps/a");
    expect((await saved()).document.pinnedApps).toEqual(["apps/a"]);
    await desktop.dock.unpin("apps/a");
    expect((await saved()).document.pinnedApps).toEqual([]);
  });
});
