// @vitest-environment jsdom
// 97.3/99.2: both real folder modes must create under the displayed scope and keep a retired page closed.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectFolders } from "../../packages/gateway/src/project-folders";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import * as desktop from "@desktop/renderer/src/features/studio/desktop-inline-create-modes";
import * as web from "../../shell/src/components/studio/web-inline-create-modes";
import {
  DEFAULT_SIDEBAR_CONFIG, STUDIO_SPACE_PAGE_PATH, StudioScopePageContext, StudioSpacePageSurface, studioHost, studioScopeToken,
  type StudioScopePageHost,
} from "@matrix-os/ui/studio";

const computerId = "computer:primary";
const parentFolder = "projects/linked";
const spaceId = "proj:linked";
const ref = { kind: "builtin" as const, computerId, path: STUDIO_SPACE_PAGE_PATH, params: { space: studioScopeToken(spaceId) } };

let home: string | undefined;
let unbind: (() => void) | undefined;

afterEach(async () => {
  cleanup();
  unbind?.();
  useConnection.setState({ api: null, runtimeSlot: null, status: "signed-out", userId: null });
  vi.unstubAllGlobals();
  if (home) await rm(home, { recursive: true, force: true });
  home = undefined;
});

async function setup(host: "Web" | "Electron", deferResponse = false) {
  const ownerHome = await mkdtemp(join(tmpdir(), "matrix-space-folder-"));
  home = ownerHome;
  await mkdir(join(ownerHome, parentFolder), { recursive: true });
  const folders = createProjectFolders({ homePath: ownerHome });
  let release: () => void = () => undefined;
  let reachedProducer: () => void = () => undefined;
  const producer = new Promise<void>((resolve) => { reachedProducer = resolve; });
  const deferred = new Promise<void>((resolve) => { release = resolve; });
  const request = async (url: string, init?: RequestInit) => {
    const req = new Request(url, init);
    if (new URL(url).pathname !== "/api/projects/mkdir" || req.method !== "POST") return new Response(null, { status: 404 });
    const result = await folders.createFolder({ ...await req.json(), ownerScope: { type: "user", id: "owner-step12" } });
    const response = Response.json(result.ok ? { path: result.path } : { error: result.error }, { status: result.status });
    reachedProducer();
    if (deferResponse) await deferred;
    return response;
  };
  if (host === "Web") vi.stubGlobal("fetch", request);
  else useConnection.setState({ api: createApiClient({ baseUrl: "https://fixture.invalid", getRuntimeSlot: () => "primary", fetchFn: request }),
    runtimeSlot: "primary", status: "signed-in", userId: "owner-step12" });
  const resolved = (runtimeSlot: string) => {
    const folder = { computer: { kind: "runtime" as const, runtimeSlot }, path: parentFolder };
    return host === "Web" ? web.createWebSpaceFolderAction(folder, computerId, "Main computer", () => true)
      : desktop.createDesktopSpaceFolderAction(folder, "Main computer", () => true);
  };
  const folder = resolved("primary");
  const openTab = vi.fn();
  unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
  const scope: StudioScopePageHost = {
    sources: { computers: [{ id: computerId, label: "Main computer", kind: "matrix", connection: "connected",
      projects: [{ id: "linked", name: "linked", folder: parentFolder }], terminals: [] }], chats: [] },
    config: DEFAULT_SIDEBAR_CONFIG,
    onOpen: vi.fn(),
    createActionsForSpace: (id) => id === spaceId && folder ? { folder } : {},
  };
  const tree = (active: boolean) => <StudioScopePageContext.Provider value={scope}>
    <StudioSpacePageSurface tabRef={ref} active={active} />
  </StudioScopePageContext.Provider>;
  const view = render(tree(true));
  const trigger = screen.queryByRole("button", { name: "New folder" });
  const editor = () => {
    expect(trigger).toBeInTheDocument();
    if (!trigger) throw new Error("The linked folder create control is missing");
    fireEvent.click(trigger);
    return screen.getByRole("textbox", { name: "Folder name" });
  };
  return { view, tree, trigger, editor, producer, release, openTab, resolved, contents: () => readdir(join(ownerHome, parentFolder)) };
}

describe.each(["Web", "Electron"] as const)("%s Space page folder create", (host) => {
  it("cancels without touching the parent, then creates the folder under the exact bound parent", async () => {
    const fixture = await setup(host);
    expect(fixture.resolved("owned-12345678")).toBeUndefined();
    const cancelled = fixture.editor();
    fireEvent.change(cancelled, { target: { value: "discarded" } });
    fireEvent.keyDown(cancelled, { key: "Escape" });
    expect(fixture.trigger).toHaveFocus();
    expect(await fixture.contents()).toEqual([]);
    const entered = fixture.editor();
    fireEvent.change(entered, { target: { value: "team-folder" } });
    fireEvent.keyDown(entered, { key: "Enter" });
    await waitFor(() => expect(entered).not.toBeInTheDocument());
    expect(await fixture.contents()).toEqual(["team-folder"]);
    expect(fixture.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ computerId, params: { path: "projects/linked/team-folder" } }), expect.anything(),
    );
  });

  it("does not open a folder from a response that lands after the source page retires", async () => {
    const fixture = await setup(host, true);
    const entered = fixture.editor();
    fireEvent.change(entered, { target: { value: "team-folder" } });
    fireEvent.keyDown(entered, { key: "Enter" });
    await fixture.producer;
    fixture.view.rerender(fixture.tree(false));
    await act(async () => { fixture.release(); });
    expect(await fixture.contents()).toEqual(["team-folder"]);
    expect(fixture.openTab).not.toHaveBeenCalled();
  });
});
