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
import { WebComputerBindingProvider } from "../../shell/src/components/settings/sections/WebComputerBindingProvider";
import { useWebTerminalBinding, type HostedWebTerminalBinding } from "../../shell/src/lib/web-terminal-binding";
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
const explicitGateway = "/vm/main/~runtime/primary";

let home: string | undefined;
let unbind: (() => void) | undefined;
let priorUrl: string | undefined;

afterEach(async () => {
  cleanup();
  unbind?.();
  useConnection.setState({ api: null, runtimeSlot: null, status: "signed-out", userId: null });
  vi.unstubAllGlobals();
  if (priorUrl) window.history.replaceState(null, "", priorUrl);
  priorUrl = undefined;
  if (home) await rm(home, { recursive: true, force: true });
  home = undefined;
});

async function setup(host: "Web" | "Electron", { deferResponse = false, deferToken = false, rootDocument = false } = {}) {
  const fixtureHome = await mkdtemp(join(tmpdir(), "matrix-space-folder-"));
  home = fixtureHome;
  const ownerHome = join(fixtureHome, "main");
  const otherHome = join(fixtureHome, "other");
  await mkdir(join(ownerHome, parentFolder), { recursive: true });
  await mkdir(join(otherHome, parentFolder), { recursive: true });
  const folders = createProjectFolders({ homePath: ownerHome });
  const otherFolders = createProjectFolders({ homePath: otherHome });
  const ownerId = "owner-step12";
  let cookieTarget = "main";
  let scopeCurrent = true;
  const tokenRequested = Promise.withResolvers<void>();
  const token = Promise.withResolvers<string>();
  let release: () => void = () => undefined;
  let reachedProducer: () => void = () => undefined;
  const producer = new Promise<void>((resolve) => { reachedProducer = resolve; });
  const deferred = new Promise<void>((resolve) => { release = resolve; });
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    const req = new Request(url, init);
    const path = new URL(url).pathname;
    if (path === (rootDocument ? "" : explicitGateway) + "/api/system/info" && req.method === "GET") {
      const handle = rootDocument ? cookieTarget : "main";
      return Response.json({ runtime: { handle, runtimeSlot: "primary", machineId: `${handle}-machine` } });
    }
    if (req.method !== "POST" || !path.endsWith("/api/projects/mkdir")) return new Response(null, { status: 404 });
    const target = host === "Web" && path === "/api/projects/mkdir" ? cookieTarget
      : path === "/vm/other/~runtime/primary/api/projects/mkdir" ? "other" : "main";
    const result = await (target === "main" ? folders : otherFolders)
      .createFolder({ ...await req.json(), ownerScope: { type: "user", id: ownerId } });
    const response = Response.json(result.ok ? { path: result.path } : { error: result.error }, { status: result.status });
    reachedProducer();
    if (deferResponse) await deferred;
    return response;
  });
  if (host === "Web") {
    priorUrl = window.location.href;
    window.history.replaceState(null, "", rootDocument ? "/" : "/vm/main?runtime=primary");
    vi.stubGlobal("fetch", request);
  }
  else useConnection.setState({ api: createApiClient({ baseUrl: "https://fixture.invalid", getRuntimeSlot: () => "primary", fetchFn: request }),
    runtimeSlot: "primary", status: "signed-in", userId: ownerId });
  const resolvedBound = (binding: HostedWebTerminalBinding | null, runtimeSlot: string, scopeOwner = ownerId) => {
    const folder = { computer: { kind: "runtime" as const, runtimeSlot }, path: parentFolder };
    return host === "Web" ? web.createWebSpaceFolderAction(folder, { binding, ownerId: scopeOwner, computerId, computerLabel: "Main computer" }, () => scopeCurrent)
      : desktop.createDesktopSpaceFolderAction(folder, "Main computer", () => scopeCurrent);
  };
  const openTab = vi.fn();
  unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
  const scope: StudioScopePageHost = {
    sources: { computers: [{ id: computerId, label: "Main computer", kind: "matrix", connection: "connected",
      projects: [{ id: "linked", name: "linked", folder: parentFolder }], terminals: [] }], chats: [] },
    config: DEFAULT_SIDEBAR_CONFIG,
    onOpen: vi.fn(),
  };
  let bound: HostedWebTerminalBinding | null = null;
  function Page({ active }: { active: boolean }) {
    bound = useWebTerminalBinding();
    const folder = resolvedBound(bound, "primary");
    const scopeForPage = { ...scope, createActionsForSpace: (id: string) => id === spaceId && folder ? { folder } : {} };
    return <StudioScopePageContext.Provider value={scopeForPage}>
      <StudioSpacePageSurface tabRef={ref} active={active} />
    </StudioScopePageContext.Provider>;
  }
  const session = { key: "session-a", isCurrent: () => true, token: async () => {
    tokenRequested.resolve();
    return deferToken ? token.promise : "fixture-token";
  } };
  const tree = (active: boolean) => host === "Web"
    ? <WebComputerBindingProvider gatewayUrl={window.location.origin + (rootDocument ? "" : explicitGateway)} ownerId={ownerId} session={session}><Page active={active} /></WebComputerBindingProvider>
    : <Page active={active} />;
  const view = render(tree(true));
  const trigger = await screen.findByRole("button", { name: "New folder" });
  const editor = () => {
    expect(trigger).toBeInTheDocument();
    if (!trigger) throw new Error("The linked folder create control is missing");
    fireEvent.click(trigger);
    return screen.getByRole("textbox", { name: "Folder name" });
  };
  return {
    view, tree, trigger, editor, producer, release, openTab, request,
    resolved: (runtimeSlot: string, owner?: string) => resolvedBound(bound, runtimeSlot, owner),
    tokenRequested: tokenRequested.promise,
    releaseToken: () => token.resolve("fixture-token"),
    retireScope: () => { scopeCurrent = false; },
    switchCookie: () => { cookieTarget = "other"; },
    contents: () => readdir(join(ownerHome, parentFolder)),
    otherContents: () => readdir(join(otherHome, parentFolder)),
  };
}

describe.each(["Web", "Electron"] as const)("%s Space page folder create", (host) => {
  it("cancels without touching the parent, then creates the folder under the exact bound parent", async () => {
    const fixture = await setup(host);
    expect(fixture.resolved("owned-12345678")).toBeUndefined();
    if (host === "Web") expect(fixture.resolved("primary", "other-owner")).toBeUndefined();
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
    expect(await fixture.otherContents()).toEqual([]);
    if (host === "Web") {
      expect(fixture.request.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
        explicitGateway + "/api/system/info", explicitGateway + "/api/system/info", explicitGateway + "/api/projects/mkdir",
      ]);
    }
    expect(fixture.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ computerId, params: { path: "projects/linked/team-folder" } }), expect.anything(),
    );
  });

  it("does not open a folder from a response that lands after the source page retires", async () => {
    const fixture = await setup(host, { deferResponse: true });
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

it("does not write to another Web computer after the root route cookie changes within the same document", async () => {
  const fixture = await setup("Web", { rootDocument: true });
  const entered = fixture.editor();
  fireEvent.change(entered, { target: { value: "after-switch" } });
  fixture.switchCookie();
  fireEvent.keyDown(entered, { key: "Enter" });
  await waitFor(() => expect(entered).not.toBeInTheDocument());
  expect(await fixture.otherContents()).toEqual([]);
  expect(await fixture.contents()).toEqual([]);
  expect(fixture.openTab).not.toHaveBeenCalled();
  expect(fixture.request.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    "/api/system/info",
    "/api/system/info",
  ]);
});

it("rechecks the linked Web Space scope after hosted identity and credential preflight", async () => {
  const fixture = await setup("Web", { deferToken: true });
  const entered = fixture.editor();
  fireEvent.change(entered, { target: { value: "obsolete-link" } });
  fireEvent.keyDown(entered, { key: "Enter" });
  await fixture.tokenRequested;
  fixture.retireScope();
  await act(async () => { fixture.releaseToken(); });
  expect(await fixture.contents()).toEqual([]);
  expect(fixture.openTab).not.toHaveBeenCalled();
  expect(fixture.request.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    explicitGateway + "/api/system/info", explicitGateway + "/api/system/info",
  ]);
});
