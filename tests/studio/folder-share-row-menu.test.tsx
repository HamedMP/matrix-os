// @vitest-environment jsdom
// ENG-767 (fid-team 39c2469210): sidebar folder and project groups (Project lens groups, Then by: Folder groups) and
// the scope pages' project rows offer "Share…", which opens the folder page with Share… started
// (openFolderPage({ computerId, path, share: true })). Shown only while BOTH studio_v2_team_sharing and
// studio_v2_folder_share are on, and never for home.
// Faults detected: Share… on a group whose folder is unknown (no target), on home, or with either flag off; Share…
// opening the folder page without the share request or on the wrong computer/folder; a Then-by-Folder sub-group (no
// scope of its own) offering nothing; the scope pages showing Share… without the host's opener.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { STUDIO_V2_FOLDER_SHARE_FLAG } from "@matrix-os/contracts/studio";
import {
  buildRowMenu, registerStudioBuiltins, RegistryRowMenu, rowMenuContext, sidebarRowMenus, STUDIO_TEAM_SHARING_FLAG, studioFolderShareOpener, studioHost,
  StudioComputerPage, type SidebarRow, type SidebarScope,
} from "@matrix-os/ui/studio";
import { takeFolderShareRequest } from "../../packages/ui/src/studio/folder-page/folder-share-request";

beforeAll(() => { registerStudioBuiltins(); });
afterEach(cleanup);

const projectGroup: SidebarRow = { type: "group", key: "g:project:matrix", depth: 0, group: "project", label: "matrix", collapsible: true, expanded: false, scope: { kind: "project", id: "p1" } };
const folderSubGroup: SidebarRow = { type: "group", key: "g:project:matrix|f:~/code/kiki", depth: 1, group: "folder", label: "~/code/kiki", count: 2, collapsible: true, expanded: true };
const homeGroup: SidebarRow = { type: "group", key: "g:folder:~", depth: 0, group: "folder", label: "~", collapsible: true, expanded: false, scope: { kind: "folder", id: "~" } };
const spaceGroup: SidebarRow = { type: "group", key: "g:space:x", depth: 0, group: "space", label: "x", collapsible: true, expanded: false, scope: { kind: "space", id: "x" } };

const TARGETS: Record<string, { computerId: string; path: string }> = {
  "project:p1": { computerId: "computer:primary", path: "code/matrix" },
  "folder:~/code/kiki": { computerId: "computer:primary", path: "code/kiki" },
  "folder:~": { computerId: "computer:primary", path: "" },
};
const folderFor = vi.fn((scope: SidebarScope) => TARGETS[`${scope.kind}:${scope.id}`] ?? null);
const allOn = () => true;
const flagsExcept = (off: string) => (flag: string) => flag !== off;
const shareItems = (row: SidebarRow, isFlagOn: (flag: string) => boolean) => {
  const ctx = rowMenuContext(row, { folderFor });
  return ctx ? buildRowMenu(ctx, sidebarRowMenus.list(), isFlagOn).flatMap((section) => section.items).filter((item) => item.id === "folder.share") : [];
};

describe("folder group row contexts", () => {
  it("a project group and a Then-by-Folder sub-group name their folder", () => {
    expect(rowMenuContext(projectGroup, { folderFor })).toEqual({ rowKind: "folder", id: projectGroup.key, computerId: "computer:primary", folder: TARGETS["project:p1"] });
    expect(rowMenuContext(folderSubGroup, { folderFor })).toMatchObject({ rowKind: "folder", folder: TARGETS["folder:~/code/kiki"] });
    expect(folderFor).toHaveBeenCalledWith({ kind: "folder", id: "~/code/kiki" });
  });

  it("no context without a resolver, for an unknown folder, or for a space group", () => {
    expect(rowMenuContext(projectGroup)).toBeNull();
    expect(rowMenuContext({ ...projectGroup, scope: { kind: "project", id: "unknown" } }, { folderFor })).toBeNull();
    expect(rowMenuContext(spaceGroup, { folderFor })).toBeNull();
  });
});

describe("Share… on folder and project groups", () => {
  it("shows only with both flags on, never for home", () => {
    expect(shareItems(projectGroup, allOn).map((item) => item.label)).toEqual(["Share…"]);
    expect(shareItems(folderSubGroup, allOn)).toHaveLength(1);
    expect(shareItems(projectGroup, flagsExcept(STUDIO_TEAM_SHARING_FLAG))).toHaveLength(0);
    expect(shareItems(projectGroup, flagsExcept(STUDIO_V2_FOLDER_SHARE_FLAG))).toHaveLength(0);
    expect(shareItems(homeGroup, allOn)).toHaveLength(0);
  });

  it("right-click → Share… opens that folder's page with Share… started", async () => {
    const openTab = vi.fn();
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      render(<RegistryRowMenu row={projectGroup} isFlagOn={allOn} folderFor={folderFor}><button type="button">matrix</button></RegistryRowMenu>);
      fireEvent.contextMenu(screen.getByRole("button", { name: "matrix" }));
      fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Share…" }));
    } finally { unbind(); }
    expect(openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "computer:primary", path: "__folder__", params: { path: "code/matrix" } }, expect.anything());
    expect(takeFolderShareRequest("computer:primary", "code/matrix")).toBe(true);
  });
});

describe("Share… on the scope pages' project rows", () => {
  it("the host's opener exists only with both flags on, and opens the folder page with share", () => {
    expect(studioFolderShareOpener(flagsExcept(STUDIO_TEAM_SHARING_FLAG))).toBeUndefined();
    expect(studioFolderShareOpener(flagsExcept(STUDIO_V2_FOLDER_SHARE_FLAG))).toBeUndefined();
    const openTab = vi.fn();
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try { studioFolderShareOpener(allOn)!({ computerId: "computer:primary", path: "code/kiki" }); } finally { unbind(); }
    expect(openTab).toHaveBeenCalledWith(expect.objectContaining({ path: "__folder__", params: { path: "code/kiki" } }), expect.anything());
    expect(takeFolderShareRequest("computer:primary", "code/kiki")).toBe(true);
  });

  it("the computer page offers Share… per project with a folder below home, only with the opener", () => {
    const model = {
      id: "computer:primary", label: "Primary", kind: "matrix", connection: "connected", offline: false,
      facts: { terminals: 0, agents: 0, needsYou: 0, working: 0 }, rows: [], attention: {}, capped: false, spaceOf: {}, spaces: [], stats: null, ports: null,
      projects: [
        { id: "p1", name: "matrix", folder: "code/matrix", terminals: 0, checkouts: [] },
        { id: "p2", name: "home", folder: "", terminals: 0, checkouts: [] },
        { id: "p3", name: "loose", folder: null, terminals: 0, checkouts: [] },
      ],
    };
    const onShareFolder = vi.fn();
    const page = (props: Record<string, unknown>) => (
      <StudioComputerPage {...({ model, onOpen: vi.fn(), onOpenSpace: vi.fn(), onOpenFolder: vi.fn(), ...props } as never)} />
    );
    const view = render(page({ onShareFolder }));
    const shares = screen.getAllByRole("button", { name: /^Share project/ });
    expect(shares).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Share project matrix" }));
    expect(onShareFolder).toHaveBeenCalledWith({ computerId: "computer:primary", path: "code/matrix" });
    view.unmount();
    render(page({}));
    expect(screen.queryByRole("button", { name: /^Share project/ })).toBeNull();
  });
});
