// @vitest-environment jsdom
// Outcome: Studio on Electron shows the open chats, terminals and apps as tabs, keyboard-first, and
// switching views keeps them. Faults detected: Studio not sharing the tab workspace (state lost on
// switch), "Nothing open" showing a spinner, ⌘W/⌘1 acting on Desktop windows instead of Studio tabs,
// Studio written into desktopShell (breaks downgrade).
import { librarySessions } from "./library-sessions-fixture";
import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browseFolderComputer, browseThisComputer, chooseCurrentLocalFolder } from "./studio-folder-browser-fixture";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
// The Inbox and scope page context values each render of the Inbox tab saw (WS-3 react-doctor: stable host objects).
vi.mock("@desktop/renderer/src/features/terminal/TerminalView", () => ({default: () => null}));
const hostProbe = vi.hoisted(() => ({ realPanes: false, inbox: [] as unknown[], scope: [] as unknown[] }));
vi.mock("@desktop/renderer/src/features/mission-control/TabContent", async () => {
  const { StudioTerminalPanes } = await import("@desktop/renderer/src/features/studio/StudioTerminalPanes");
  const { useSurfaceChromeHost } = await import("@desktop/renderer/src/features/desktop-shell/SurfaceChrome");
  const { InStudioPaneContext } = await import("@desktop/renderer/src/features/studio/studio-pane-context");
  const { useContext } = await import("react");
  const { useStudioPageBack, StudioInboxSurface, isStudioInboxRef, FolderPageSurface, isFolderPageRef, isStudioScopePageRef, StudioSpacePageSurface, StudioComputerPageSurface, STUDIO_SPACE_PAGE_PATH, isStudioQueuePageRef, StudioQueuePageSurface, StudioInboxContext, StudioScopePageContext, isStudioSharedRef, StudioSharedSurface, studioProjectPageId, StudioProjectPageSurface } = await import("@matrix-os/ui/studio");
  function HostProbe() {
    hostProbe.inbox.push(useContext(StudioInboxContext));
    hostProbe.scope.push(useContext(StudioScopePageContext));
    return null;
  }
  function TabPane({ tab, active, settingsSection, onSettingsClose }: { tab: { title: string; studioRef?: Parameters<typeof isStudioInboxRef>[0] }; active: boolean; settingsSection?: string; onSettingsClose?: () => void }) {
    // WorkTab drops its standalone Chat navigation only when a chrome host exists (D38).
    const hosted = useSurfaceChromeHost() !== null;
    const inStudio = useContext(InStudioPaneContext);
    if (hostProbe.realPanes && "sessionName" in tab && typeof tab.sessionName === "string" && "id" in tab && typeof tab.id === "string") {
      return <StudioTerminalPanes active={active} tabId={tab.id} sessionName={tab.sessionName}/>;
    }
    // A full-page surface (4.3) draws Back to app from the host's context.
    const back = useStudioPageBack();
    if (tab.title === "Page test" && active && back) return <button type="button" onClick={back}>Back to app</button>;
    // The real Inbox surface, so the host's StudioInboxContext is exercised.
    if (isStudioInboxRef(tab.studioRef)) return <><StudioInboxSurface /><HostProbe /></>;
    // The real folder page surface, so the host's StudioFolderPageContext is exercised.
    if (isFolderPageRef(tab.studioRef)) return <FolderPageSurface tabRef={tab.studioRef} />;
    if (tab.studioRef && studioProjectPageId(tab.studioRef)) return <StudioProjectPageSurface tabId="fixture" tabRef={tab.studioRef} active={active} />;
    // The real shared-item surface (spec 2789 §19), so the host's StudioSharedContext is exercised.
    if (tab.studioRef && isStudioSharedRef(tab.studioRef)) return <StudioSharedSurface tabRef={tab.studioRef} />;
    // The real status queue page (97.6), so the host's StudioInboxContext reaches it.
    if (tab.studioRef && isStudioQueuePageRef(tab.studioRef)) return <StudioQueuePageSurface tabRef={tab.studioRef} />;
    // The real scope pages (slice 5), so the host's StudioScopePageContext is exercised.
    if (tab.studioRef && isStudioScopePageRef(tab.studioRef)) {
      return tab.studioRef.kind === "builtin" && tab.studioRef.path === STUDIO_SPACE_PAGE_PATH ? <StudioSpacePageSurface tabRef={tab.studioRef} /> : <StudioComputerPageSurface tabRef={tab.studioRef} />;
    }
    return <div data-testid="pane" data-hosted={hosted || undefined} data-in-studio={inStudio || undefined} data-section={settingsSection}>{`${tab.title}:${active ? "active" : "bg"}`}<textarea aria-label={`${tab.title} input`} />
      {/* The real Settings header draws its × from this handler (SettingsPageArea onClose, shared with Web). */}
      {onSettingsClose && active ? <button type="button" onClick={onSettingsClose}>Close Settings</button> : null}</div>;
  }
  return { TabPane, TabErrorBoundary: ({ children }: { children: React.ReactNode }) => children };
});
vi.mock("@desktop/renderer/src/features/settings/SettingsView", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  SettingsSidebar: ({ section, onSectionChange }: { section: string; onSectionChange: (id: string) => void }) => (
    <nav aria-label="Settings sections" data-section={section}>
      <button type="button" onClick={() => onSectionChange("appearance")}>Appearance</button>
    </nav>
  ),
}));

// WS-16 growth surfaces, recorded at the producer boundary: each registration's client options, and unregisters.
const growth = vi.hoisted(() => ({ registered: [] as Array<{ baseUrl?: string; fetchImpl?: typeof fetch }>, unregistered: 0 }));
vi.mock("@matrix-os/ui/growth", async (load) => ({
  ...(await load<object>()),
  createGatewayGrowthClient: (options: { baseUrl?: string; fetchImpl?: typeof fetch } = {}) => ({ options }),
  registerGrowthStudioSurfaces: (client: { options: { baseUrl?: string; fetchImpl?: typeof fetch } }) => { growth.registered.push(client.options); return () => { growth.unregistered += 1; }; },
}));

import { invoke } from "@desktop/renderer/src/lib/operator";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useNativeDesktopMode } from "@desktop/renderer/src/stores/native-desktop-mode";
import { useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";
import { useAppearance } from "@desktop/renderer/src/stores/appearance";
import { DEFAULT_THEME_ID } from "@desktop/renderer/src/design/themes";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { activateStudioTab, openNewStudioTerminal, runStudioShortcut, useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";

const browserRequestFrame = window.requestAnimationFrame.bind(window);

function sidebarScopes() {
  return within(screen.getByRole("region", { name: "Sidebar scopes" }));
}

function librarySidebar() {
  return within(screen.getByRole("complementary", { name: "Library" }));
}

async function openNativeFolderPicker() {
  const { studioCommands } = await import("@matrix-os/ui/studio");
  const command = studioCommands.get("studio.open-folder");
  expect(command).toBeDefined();
  act(() => command?.run());
}

function studioRail() {
  return within(screen.getByRole("navigation", { name: "Studio" }));
}

async function openInboxFromRail() {
  const direct = studioRail().queryByRole("button", { name: /^Inbox/ });
  if (direct) fireEvent.click(direct);
  else {
    fireEvent.keyDown(studioRail().getByRole("button", { name: "More" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Inbox" }));
  }
}


beforeEach(() => {
  hostProbe.realPanes = false;
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("studio.library.layout.v1:")) localStorage.removeItem(key);
  }
  localStorage.removeItem("matrix.studio.open-tabs.v1"); // Studio restores saved tabs at startup; each test starts clean.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  useTabs.setState({ tabs: [], activeTabId: null });
  useStudioTabsView.setState({ paletteOpen: false });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Electron Studio root", () => {
  it("keeps the exact Library chat selected only while its conversation is active, including after refresh", async () => {
    const { createApiClient } = await import("@desktop/renderer/src/lib/api");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previous = useConnection.getState();
    const now = vi.spyOn(Date, "now");
    const updatedAt = new Date().toISOString();
    const record = (id: string, title: string, revision = 1) => ({
      chat: { id, title, titleVersion: revision, revision, lifecycle: "active", attention: "input_required", messageCount: 0, createdAt: updatedAt, updatedAt },
      classification: { kind: "ordinary" }, persistence: "personal",
      readState: { unread: false, markedUnread: false, version: 0, readThroughSeq: 0, latestIncomingSeq: 0 },
    });
    let items = [record("chat_smoke_exact", "Approve release"), record("chat_smoke_sibling", "Review queue")];
    const reads = vi.fn(() => Response.json({ version: 1, truncated: false, items }));
    const api = createApiClient({
      baseUrl: "https://fixture.invalid",
      getRuntimeSlot: () => "primary",
      fetchFn: async (url) => new URL(url).pathname === "/api/chat-navigation" ? reads() : new Response(null, { status: 404 }),
    });
    useConnection.setState({ status: "signed-in", userId: "owner_chat_fixture", platformHost: api.baseUrl, runtimeSlot: "primary", authGeneration: 7, api });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      const row = await librarySessions().findByRole("button", { name: /^Approve release/ });
      expect(row).not.toHaveAttribute("aria-current");
      fireEvent.click(row);
      expect(useTabs.getState().tabs.find(({ id }) => id === useTabs.getState().activeTabId)).toMatchObject({
        chatView: "conversation", chatId: "chat_smoke_exact",
      });
      const sessions = librarySessions();
      expect(sessions.getByRole("button", { name: /^Approve release/ })).toHaveAttribute("aria-current", "true");
      expect(sessions.getByRole("button", { name: /^Review queue/ })).not.toHaveAttribute("aria-current");

      items = [items[1]!, record("chat_smoke_exact", "Approve refreshed release", 2)];
      now.mockReturnValue(Date.now() + 61_000);
      fireEvent.focus(window);
      const refreshedRow = await sessions.findByRole("button", { name: /^Approve refreshed release/ });
      expect(reads).toHaveBeenCalledTimes(2);
      expect(refreshedRow).toHaveAttribute("aria-current", "true");
      act(() => { useTabs.getState().openTab({ kind: "notes", title: "Notes" }); });
      expect(librarySessions().getByRole("button", { name: /^Approve refreshed release/ })).not.toHaveAttribute("aria-current");
    } finally { view.unmount(); useConnection.setState(previous); now.mockRestore(); }
  });

  it("shows accepted installation Projects in the signed-in Projects section", async () => {
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previousStatus = useConnection.getState().status;
    const operator = vi.mocked(invoke);
    const before = operator.getMockImplementation()!;
    const deviceId = "00000000-0000-4000-8000-000000000001";
    const project = { projectId: "proj_native_fixture", name: "Accepted local folder", homeComputerId: "local" };
    operator.mockImplementation(async (channel, payload) => {
      if (channel === "studio:device-id") return { deviceId } as never;
      if (channel === "studio:project-checkout-list") return { status: "ok", result: { projects: [project] } } as never;
      return before(channel, payload);
    });
    try {
      useConnection.setState({ status: "signed-in" });
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      const projects = within(sidebarScopes().getByRole("region", { name: "Projects" }));
      const row = await projects.findByRole("button", { name: project.name, exact: true });
      fireEvent.click(row);
      expect(row).toHaveAttribute("aria-current", "page");
      expect(within(screen.getByRole("tablist", { name: "Open places" })).getByRole("tab", { name: `Project · ${project.name}` })).toHaveAttribute("aria-selected", "true");
      expect(operator).toHaveBeenCalledWith("studio:project-checkout-list", {});
    } finally {
      cleanup();
      useConnection.setState({ status: previousStatus });
      operator.mockImplementation(before);
    }
  });

  it.each([
    ["local", "All computers"], ["local", "This computer"], ["local", "ci"], ["ssh:ci", "ci"],
  ])("opens a browsed %s Project from %s before recording Home", async (target, scopeName) => {
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previous = useConnection.getState();
    const operator = vi.mocked(invoke);
    const before = operator.getMockImplementation()!;
    operator.mockClear();
    const ref = { projectId: "proj_picked", checkoutId: "checkout_picked", computerId: target };
    const expectedBinding = { computerId: "ssh:ci", bindingId: "b".repeat(43) };
    const lease = target === "ssh:ci" ? { expectedBinding } : {};
    const path = target === "ssh:ci" ? "projects/picked" : "/home/fixture/projects/picked";
    let home = false;
    const firstList = Promise.withResolvers<unknown>();
    let delayList = true;
    const requests: string[] = [];
    operator.mockImplementation(async (method, args) => {
      switch (method) {
        case "studio:device-id": return { deviceId: "00000000-0000-4000-8000-000000000001" } as never;
        case "local-terminal:machines": return { status: "ready", machines: [{ name: "ci", target: "owner@ci", state: "connected" }] } as never;
        case "studio:ssh-folder-inventory": return { status: "ok", bindings: [expectedBinding] } as never;
        case "studio:list-folders": {
          const { path, computerId, bindingId } = args as { path: string; computerId: string; bindingId?: string };
          requests.push(`list:${path}`);
          // The dialog may first list its default computer; every listing of the chosen one carries its binding.
          if (!delayList && computerId === target) expect(bindingId).toBe(target === "ssh:ci" ? expectedBinding.bindingId : undefined);
          return delayList ? firstList.promise as never : { status: "ok", computerId, path, entries: [], truncated: false } as never;
        }
        case "studio:project-checkout-resolve":
          expect(args).toEqual({ computerId: target, path: "projects/picked", ...lease });
          return { status: "ok", result: { ...ref, path } } as never;
        case "studio:project-checkout-read":
          expect(args).toEqual({ projectId: ref.projectId, ...(!home ? lease : {}) });
          return { status: "ok", result: { projectId: ref.projectId, name: "Picked repository", homeComputerId: home ? target : null, homeState: home ? "ready" : "unset",
            checkouts: [{ ...ref, path, git: { branch: "main", ahead: 0, behind: 0, status: "clean" } }],
            targets: [{ computerId: target, state: { status: "ready", checkouts: [ref] } }],
          } } as never;
        case "studio:project-checkout-opened":
          expect(args).toEqual({ ...ref, ...lease });
          expect(useTabs.getState().tabs.find((item) => item.id === useTabs.getState().activeTabId)?.studioRef).toMatchObject({ path: "__project__", instance: ref.projectId });
          requests.push("accepted");
          home = true;
          return { status: "ok", result: { projectId: ref.projectId, homeComputerId: target } } as never;
        case "studio:project-checkout-list":
          requests.push(home ? "refresh" : "initial");
          return { status: "ok", result: { projects: home ? [{ projectId: ref.projectId, name: "Picked repository", homeComputerId: target }] : [] } } as never;
        default: return before(method, args);
      }
    });
    useConnection.setState({ status: "signed-in", runtimeSlot: "primary" });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      const scopes = sidebarScopes();
      const projects = within(scopes.getByRole("region", { name: "Projects" }));
      const picker = projects.getByRole("button", { name: "New project" });
      await scopes.findByRole("button", { name: "ci", exact: true });
      const chooseScope = (name: string) => fireEvent.click(scopes.getByRole("button", { name, exact: true }));
      chooseScope(scopeName);
      expect(picker).toBeEnabled();
      expect(requests).toEqual(["initial"]);
      await openNativeFolderPicker();
      expect(operator).not.toHaveBeenCalledWith("studio:pick-local-project-folder", expect.anything());
      await browseThisComputer();
      // From the ci scope the dialog first lists ci (its default, Hamed 2026-12-13), then This computer once chosen.
      await waitFor(() => expect(requests).toEqual(scopeName === "ci" ? ["initial", "list:", "list:"] : ["initial", "list:"]));
      chooseScope(scopeName === "ci" ? "This computer" : "ci");
      await act(async () => { firstList.resolve({ status: "ok", computerId: "local", path: "", entries: [], truncated: false }); });
      expect(screen.queryByRole("dialog", { name: "Open folder" })).toBeNull();
      expect(operator).not.toHaveBeenCalledWith("studio:project-checkout-resolve", expect.anything());
      delayList = false;
      chooseScope(scopeName);
      await openNativeFolderPicker();
      if (target === "ssh:ci") {
        const dialog = await browseFolderComputer("ci");
        const field = await dialog.findByRole("textbox", { name: "Folder path" });
        fireEvent.change(field, { target: { value: "~/projects/picked" } });
        fireEvent.submit(field.closest("form")!);
        const open = dialog.getByRole("button", { name: "Open as project" });
        await waitFor(() => expect(open).toBeEnabled());
        fireEvent.click(open);
      } else await chooseCurrentLocalFolder("projects/picked");
      expect(await screen.findByRole("heading", { name: "Picked repository" })).toBeVisible();
      expect(await screen.findByText(target === "ssh:ci" ? "Home: ci" : "Home: This computer")).toBeVisible();
      const project = await projects.findByRole("button", { name: "Picked repository", exact: true });
      if (target === "local" && scopeName === "All computers") {
        // No second sidebar click should be necessary after accepting the folder.
        await act(async () => { runStudioShortcut("tabs.new"); });
        await waitFor(() => expect(operator).toHaveBeenCalledWith("local-terminal:create", expect.objectContaining({ checkoutPath: path })));
      }
      fireEvent.click(project);
      expect(picker).toBeEnabled();
      expect(requests[0]).toBe("initial");
      expect(requests.slice(-3)).toEqual(["list:projects/picked", "accepted", "refresh"]);
    } finally { view.unmount(); useConnection.setState(previous); operator.mockImplementation(before); }
  });

  it("ignores a folder listing after selecting the same owner Space on another computer", async () => {
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previous = useConnection.getState();
    const operator = vi.mocked(invoke);
    const before = operator.getMockImplementation()!;
    operator.mockClear();
    const deviceId = "00000000-0000-4000-8000-000000000001";
    const space = { id: "fe34e9de-c642-4d97-a30b-12075d85f104", name: "Shared release", revision: 1, color: null,
      placement: { kind: "all" }, linkedProject: null, pinned: false, source: { kind: "created" }, updatedAt: new Date().toISOString() };
    const createdAtMs = 1712345678900;
    const terminal = (id: string) => ({ id, title: "Release terminal", terminalName: "Release terminal", createdAtMs,
      status: "idle", statusAt: null, turn: 0, seenTurn: null, finished: false });
    const members = [null, "ci"].map((sshHost) => ({ spaceId: space.id, present: true, item: {
      kind: "native-terminal", computer: { kind: "native", deviceId, sshHost }, address: sshHost ? `${sshHost}/t7` : "t7", createdAtMs,
    } }));
    const listing = Promise.withResolvers<unknown>();
    operator.mockImplementation(async (method, args) => {
      if (method === "studio:device-id") return { deviceId } as never;
      if (method === "local-terminal:watch") return { status: "ready", terminals: [terminal("t7"), terminal("ci/t7")] } as never;
      if (method === "local-terminal:machines") return { status: "ready", machines: [{ name: "ci", target: "owner@ci", state: "connected" }] } as never;
      if (method === "studio:project-checkout-list") return { status: "ok", result: { projects: [] } } as never;
      if (method === "studio:list-folders") return listing.promise as never;
      return before(method, args);
    });
    const post = vi.fn(async (path: string) => {
      if (path === "/api/v1/studio.spaces.list") return { ok: true, result: { spaces: [space] } };
      if (path === "/api/v1/studio.spaces.members") return { ok: true, result: { memberships: members } };
      return { ok: false };
    });
    const api = { baseUrl: "https://fixture.invalid", get: vi.fn(async () => ({})), post, forRuntime: () => api, forSession: () => api };
    useConnection.setState({ status: "signed-in", userId: "owner", platformHost: api.baseUrl, runtimeSlot: "primary", authGeneration: 7, api: api as never });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      const scopes = sidebarScopes();
      fireEvent.click(await scopes.findByRole("button", { name: space.name, exact: true }));
      fireEvent.click(await scopes.findByRole("button", { name: "This computer", exact: true }));
      await openNativeFolderPicker();
      await browseThisComputer();
      await waitFor(() => expect(operator).toHaveBeenCalledWith("studio:list-folders", expect.objectContaining({ computerId: "local", path: "" })));
      fireEvent.click(await scopes.findByRole("button", { name: "ci", exact: true }));
      fireEvent.click(await scopes.findByRole("button", { name: space.name, exact: true }));
      await act(async () => { listing.resolve({ status: "ok", computerId: "local", path: "", entries: [{ name: "late", isDir: true, isGitRepo: false }], truncated: false }); });
      expect(screen.queryByRole("dialog", { name: "Open folder" })).toBeNull();
      expect(operator).not.toHaveBeenCalledWith("studio:pick-local-project-folder", expect.anything());
      expect(operator).not.toHaveBeenCalledWith("studio:project-checkout-resolve", expect.anything());
      expect(operator).not.toHaveBeenCalledWith("studio:project-checkout-opened", expect.anything());
    } finally { view.unmount(); useConnection.setState(previous); operator.mockImplementation(before); }
  });

  it("routes Files and the registered folder command into one native picker", async () => {
    const { runStudioShortcut } = await import("@desktop/renderer/src/features/studio/studio-actions");
    const { bindThisComputerFiles } = await import("@desktop/renderer/src/features/files/this-computer-files");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previous = useConnection.getState();
    const operator = vi.mocked(invoke);
    const before = operator.getMockImplementation()!;
    operator.mockClear();
    operator.mockImplementation(async (method, args) => {
      if (method === "studio:device-id") return { deviceId: "00000000-0000-4000-8000-000000000001" } as never;
      if (method === "studio:project-checkout-list") return { status: "ok", result: { projects: [] } } as never;
      if (method === "studio:list-folders") return { status: "ok", computerId: "local", path: (args as { path: string }).path, truncated: false,
        entries: [{ name: "docs", isDir: true, isGitRepo: false }, { name: "README.md", isDir: false, isGitRepo: false }] } as never;
      return before(method, args);
    });
    useConnection.setState({ status: "signed-in", runtimeSlot: "primary" });
    const fetchLocal = vi.fn(async (input: RequestInfo | URL) => {
      const request = new URL(String(input));
      expect(request.origin).toBe("http://this-computer.invalid");
      expect(request.searchParams.get("path")).toBe("projects/local-folder");
      return Response.json({ path: "projects/local-folder", entries: [{ name: "README.md", type: "file", gitStatus: null }] });
    });
    const releaseLocal = bindThisComputerFiles({ fetch: fetchLocal });
    const tab = useTabs.getState().openTab({ kind: "studio", title: "Local folder", studioRef: {
      kind: "builtin", computerId: "local", path: "__folder__", params: { path: "projects/local-folder" },
    } });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      expect((await screen.findAllByText("README.md")).some((file) => file.closest("[data-folder-files]"))).toBe(true);
      expect(fetchLocal).toHaveBeenCalled();
      fireEvent.click(await screen.findByRole("button", { name: "Browse folders" }));
      const browser = await browseThisComputer();
      expect(await browser.findByRole("option", { name: /docs/ })).toBeVisible();
      expect(browser.queryByRole("option", { name: /README.md/ })).toBeNull();
      expect(operator).toHaveBeenCalledWith("studio:list-folders", expect.objectContaining({ computerId: "local", path: "projects/local-folder" }));
      fireEvent.click(browser.getByRole("button", { name: "Cancel" }));

      await openNativeFolderPicker();
      expect(screen.getAllByRole("dialog", { name: "Open folder" })).toHaveLength(1);
      expect(useTabs.getState().activeTabId).toBe(tab);
      expect(operator).not.toHaveBeenCalledWith("studio:pick-local-project-folder", expect.anything());
      expect(operator).not.toHaveBeenCalledWith("studio:project-checkout-opened", expect.anything());
    } finally { view.unmount(); releaseLocal(); useConnection.setState(previous); operator.mockImplementation(before); }
  });

  it.each(["auth generation", "machine identity", "target refusal"] as const)("browses and creates on the verified Matrix runtime after %s retires a choice, preserving the local scope", async (replacement) => {
    vi.mocked(invoke).mockClear();
    const { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } = await import("@matrix-os/contracts");
    const { createApiClient } = await import("@desktop/renderer/src/lib/api");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const { useStudioTarget } = await import("@desktop/renderer/src/features/studio/studio-actions");
    const previous = useConnection.getState();
    let target = { ownerId: "fixture-owner", machineId: "fixture-hosted-machine", runtimeSlot: "primary" };
    const expected = () => encodeChatExpectedTargetHeader(target);
    const projectId = "proj_hosted_browse";
    const checkout = { projectId, checkoutId: "checkout_hosted_browse", computerId: "computer:primary" };
    const createCalls: unknown[] = [];
    const openCalls: unknown[] = [];
    const listCalls: { computerId: string | null; path: string | null }[] = [];
    const oldListing = Promise.withResolvers<Response>();
    const api = createApiClient({ baseUrl: "https://folder-browser.fixture", getRuntimeSlot: () => "primary", async fetchFn(url, init) {
      const request = new URL(String(url));
      if (request.pathname === "/api/system/info") return Response.json({ runtime: target });
      if (request.pathname === "/api/files/list" && request.searchParams.get("view") === "folders") {
        expect(new Headers(init?.headers).get(CHAT_EXPECTED_TARGET_HEADER)).toBe(expected());
        const computerId = request.searchParams.get("computerId");
        const path = request.searchParams.get("path");
        listCalls.push({ computerId, path });
        if (listCalls.length === 1) return oldListing.promise;
        const name = createCalls.length ? "new-folder" : "repo";
        return Response.json({ status: "ok", computerId, path, truncated: false, entries: [{ name, isDir: true, isGitRepo: !createCalls.length,
          ...(!createCalls.length ? { branch: "hosted-release" } : {}) }] });
      }
      if (request.pathname === "/api/projects/mkdir") {
        expect(new Headers(init?.headers).get(CHAT_EXPECTED_TARGET_HEADER)).toBe(expected());
        createCalls.push(JSON.parse(String(init?.body)));
        return Response.json({ path: "projects/new-folder" });
      }
      if (request.pathname === "/api/projects/folder-open") {
        expect(new Headers(init?.headers).get(CHAT_EXPECTED_TARGET_HEADER)).toBe(expected());
        openCalls.push(JSON.parse(String(init?.body)));
        return Response.json({ path: "projects/new-folder", projectId, projectSlug: "new-folder" });
      }
      if (request.pathname === "/api/projects/new-folder/files-location") {
        expect(request.searchParams.get("projectId")).toBe(projectId);
        expect(new Headers(init?.headers).get(CHAT_EXPECTED_TARGET_HEADER)).toBe(expected());
        return Response.json({ path: "projects/new-folder" });
      }
      if (request.pathname === `/api/projects/${projectId}/studio-checkout`) {
        expect(new Headers(init?.headers).get(CHAT_EXPECTED_TARGET_HEADER)).toBe(expected());
        return Response.json({ project: { projectId, name: "Bound Matrix Project", homeComputerId: null, homeState: "unset",
          checkouts: [{ ...checkout, runtimeProjectId: projectId, path: "projects/new-folder", git: { branch: "main", ahead: 0, behind: 0, status: "clean" } }],
          targets: [{ computerId: checkout.computerId, state: { status: "ready", checkouts: [checkout] } }],
        } });
      }
      return Response.json(request.pathname === "/api/workspace/projects" ? { projects: [] } : {});
    } });
    useConnection.setState({ status: "signed-in", userId: target.ownerId, platformHost: api.baseUrl, authGeneration: 14, runtimeSlot: target.runtimeSlot, api });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      const sidebar = sidebarScopes();
      fireEvent.click(await sidebar.findByRole("button", { name: "This computer", exact: true }));
      const browseMain = async (reselect = false) => {
        if (!reselect) await openNativeFolderPicker();
        return browseFolderComputer("Main computer");
      };
      const first = await browseMain();
      await waitFor(() => expect(listCalls).toEqual([{ computerId: "computer:primary", path: "" }]));
      if (replacement === "machine identity") target = { ...target, machineId: "replacement-hosted-machine" };
      if (replacement === "auth generation") act(() => useConnection.setState({ authGeneration: 15 }));
      await act(async () => { oldListing.resolve(replacement === "target refusal"
        ? Response.json({ error: { code: "target_changed" } }, { status: 409 })
        : Response.json({ status: "ok", computerId: "computer:primary", path: "", truncated: false,
          entries: [{ name: "retired-project", isDir: true, isGitRepo: true }] })); });
      if (replacement !== "auth generation") {
        const chooseAgain = await first.findByRole("button", { name: "Browse again" });
        expect(first.queryByText("retired-project")).toBeNull();
        expect(useConnection.getState().authGeneration).toBe(14);
        fireEvent.click(chooseAgain);
      } else expect(screen.queryByRole("dialog", { name: "Open folder" })).toBeNull();
      const dialog = await browseMain(replacement !== "auth generation");
      expect(await dialog.findByText("hosted-release")).toBeVisible();
      expect(dialog.queryByText("retired-project")).toBeNull();
      expect(dialog.getByRole("button", { name: "New folder" })).toBeDisabled();
      const input = dialog.getByRole("textbox", { name: "Folder path" });
      fireEvent.change(input, { target: { value: "~/projects" } });
      fireEvent.submit(input.closest("form")!);
      const newFolder = dialog.getByRole("button", { name: "New folder" });
      await waitFor(() => expect(newFolder).toBeEnabled());
      fireEvent.click(newFolder);
      const name = dialog.getByRole("textbox", { name: "Folder name" });
      fireEvent.change(name, { target: { value: "new-folder" } });
      fireEvent.submit(name.closest("form")!);
      await waitFor(() => expect(dialog.getByRole("textbox", { name: "Folder path" })).toHaveValue("~/projects/new-folder"));
      await waitFor(() => expect(dialog.getByRole("button", { name: "Open as project" })).toBeEnabled());
      expect(createCalls).toEqual([{ mode: "studio-folder-browser", folder: { parent: "projects", name: "new-folder", clientRequestId: expect.stringMatching(/^req_/) } }]);
      expect(listCalls.length).toBeGreaterThanOrEqual(3);
      expect(listCalls.every(({ computerId }) => computerId === "computer:primary")).toBe(true);
      expect(openCalls).toEqual([]);
      fireEvent.click(dialog.getByRole("button", { name: "Open as project" }));
      expect(await screen.findByRole("heading", { name: "Bound Matrix Project" })).toBeVisible();
      expect(useTabs.getState().tabs.find(({ id }) => id === useTabs.getState().activeTabId)?.studioRef).toMatchObject({ computerId: "computer:primary", path: "__project__", instance: projectId });
      expect(openCalls).toEqual([{ path: "projects/new-folder" }]);
      expect(useStudioTarget.getState().selection).toBe("local");
      expect(useConnection.getState().runtimeSlot).toBe("primary");
      expect(invoke).not.toHaveBeenCalledWith("studio:list-folders", expect.anything());
      expect(invoke).not.toHaveBeenCalledWith("studio:pick-local-project-folder", expect.anything());
    } finally { view.unmount(); useConnection.setState(previous); }
  });

  it("returns from another tab to the exact split pane picked in Sessions", async () => {
    const { useStudioPaneTrees } = await import("@desktop/renderer/src/stores/studio/studio-pane-trees");
    const { singlePaneTab, splitPane } = await import("@matrix-os/ui/terminal-pane-tree");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previousConnection = useConnection.getState();
    const previousTrees = useStudioPaneTrees.getState();
    const operator = vi.mocked(invoke);
    const previousInvoke = operator.getMockImplementation()!;
    const terminals = ["First agent", "Second agent"].map((title, index) => ({ id: `t${71 + index}`, title, terminalName: title,
      status: "idle", statusAt: null, turn: 0, seenTurn: null, finished: false, foreground: { name: "codex" } }));
    operator.mockImplementation((method, args) => method === "local-terminal:watch"
      ? Promise.resolve({ status: "ready", terminals } as never) : previousInvoke(method, args));
    useConnection.setState({ status: "signed-in", runtimeSlot: "primary" });
    const terminal = useTabs.getState().openTab({ kind: "terminal", title: "First agent", sessionName: "local:t71" });
    const initial = singlePaneTab("local:t71", () => "left");
    let node = 0;
    const split = splitPane(initial, initial.focus, "right", "local:t72", () => `split-${++node}`)!;
    useStudioPaneTrees.getState().save(terminal, { origin: "local:t71", tab: { ...split, focus: initial.focus } });
    useTabs.getState().openTab({ kind: "notes", title: "Notes" });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      const inventory = () => librarySessions();
      expect(within(screen.getByRole("navigation", { name: "Studio" })).queryByRole("button", { name: "Agents", exact: true })).toBeNull();
      const second = await inventory().findByRole("button", { name: /^Second agent/ });
      fireEvent.click(second);
      expect(useTabs.getState().activeTabId).toBe(terminal);
      expect(useTabs.getState().tabs).toHaveLength(2);
      expect(useStudioPaneTrees.getState().trees[terminal]?.tab).toMatchObject({ root: split.root, focus: split.focus });
      expect(inventory().getByRole("button", { name: /^Second agent/ })).toHaveAttribute("aria-current", "true");
      fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
      fireEvent.click(screen.getByRole("tab", { name: /First agent/ }));
      expect(inventory().getByRole("button", { name: /^Second agent/ })).toHaveAttribute("aria-current", "true");
      expect(useStudioPaneTrees.getState().trees[terminal]?.tab.focus).toBe(split.focus);
      fireEvent.click(inventory().getByRole("button", { name: /^First agent/ }));
      expect(useTabs.getState().activeTabId).toBe(terminal);
      expect(useStudioPaneTrees.getState().trees[terminal]?.tab.focus).toBe(initial.focus);
      fireEvent.contextMenu(inventory().getByRole("button", { name: /^Second agent/ }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Open in new tab" }));
      expect(useTabs.getState().tabs).toHaveLength(3);
      expect(useTabs.getState().tabs.find(({ id }) => id === useTabs.getState().activeTabId)?.sessionName).toBe("local:t72");
    } finally {
      view.unmount();
      useConnection.setState(previousConnection);
      useStudioPaneTrees.setState(previousTrees);
      operator.mockImplementation(previousInvoke);
    }
  });

  it("keeps a newer focused main pane when a deferred Project checkout read returns", async () => {
    const { useStudioMainTerminal } = await import("@desktop/renderer/src/features/studio/studio-main-terminal");
    const { useStudioPaneTrees } = await import("@desktop/renderer/src/stores/studio/studio-pane-trees");
    const { singlePaneTab, splitPane } = await import("@matrix-os/ui/terminal-pane-tree");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previousConnection = useConnection.getState();
    const previousMain = useStudioMainTerminal.getState();
    const previousTrees = useStudioPaneTrees.getState();
    const platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
    const operator = vi.mocked(invoke);
    const before = operator.getMockImplementation()!;
    const checkout = { projectId: "proj_delayed", checkoutId: "checkout_delayed", computerId: "local" };
    const path = "/home/fixture/projects/delayed";
    const read = Promise.withResolvers<unknown>();
    const terminals = ["First agent", "Second agent"].map((title, index) => ({ id: `t${71 + index}`, title, terminalName: title,
      status: "idle", statusAt: null, turn: 0, seenTurn: null, finished: false, foreground: { name: "codex" } }));
    operator.mockImplementation(async (method, args) => {
      switch (method) {
        case "studio:device-id": return { deviceId: "00000000-0000-4000-8000-000000000001" } as never;
        case "local-terminal:watch": return { status: "ready", terminals } as never;
        case "studio:project-checkout-list": return { status: "ok", result: { projects: [] } } as never;
        case "studio:list-folders": return { status: "ok", computerId: "local", path: (args as { path: string }).path, entries: [], truncated: false } as never;
        case "studio:project-checkout-resolve": return { status: "ok", result: { ...checkout, path } } as never;
        case "studio:project-checkout-read": return read.promise as never;
        default: return before(method, args);
      }
    });
    const anchor = useTabs.getState().openTab({ kind: "terminal", title: "First agent", sessionName: "local:t71" });
    const initial = singlePaneTab("local:t71", () => crypto.randomUUID());
    const split = splitPane(initial, initial.focus, "right", "local:t72", () => crypto.randomUUID())!;
    useStudioPaneTrees.getState().save(anchor, { origin: "local:t71", tab: { ...split, focus: initial.focus } });
    useConnection.setState({ status: "signed-in", runtimeSlot: "primary" });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      const scopes = sidebarScopes();
      fireEvent.click(await scopes.findByRole("button", { name: "This computer", exact: true }));
      librarySessions();
      await librarySessions().findByRole("button", { name: /^Second agent/ });
      const next = () => fireEvent.keyDown(window, { code: "BracketRight", key: "]", ctrlKey: true, shiftKey: true });
      next();
      const initialView = useStudioMainTerminal.getState().selection;
      expect(initialView?.rowKey).toBe("t:local:t72");
      await openNativeFolderPicker();
      await chooseCurrentLocalFolder("projects/delayed");
      await waitFor(() => expect(operator).toHaveBeenCalledWith("studio:project-checkout-read", { projectId: checkout.projectId }));
      next();
      const newer = useStudioMainTerminal.getState().selection;
      expect(newer?.rowKey).toBe("t:local:t71");
      expect(newer?.tab.id).toBe(initialView?.tab.id);
      expect(useTabs.getState().activeTabId).toBe(anchor);
      await act(async () => { read.resolve({ status: "ok", result: { projectId: checkout.projectId, name: "Late Project", homeComputerId: null, homeState: "unset",
        checkouts: [{ ...checkout, path, git: { branch: "main", ahead: 0, behind: 0, status: "clean" } }],
        targets: [{ computerId: "local", state: { status: "ready", checkouts: [checkout] } }],
      } }); });
      expect(operator).not.toHaveBeenCalledWith("studio:project-checkout-opened", checkout);
      expect(screen.queryByRole("heading", { name: "Late Project" })).toBeNull();
      expect(useStudioMainTerminal.getState().selection).toBe(newer);
    } finally {
      view.unmount();
      useConnection.setState(previousConnection);
      useStudioMainTerminal.setState(previousMain);
      useStudioPaneTrees.setState(previousTrees);
      platform.mockRestore();
      operator.mockImplementation(before);
    }
  });

  it.each([false, true])("adds a newly published canonical Chat from the existing Electron event stream (pending old read: %s)", async (pendingOldRead) => {
    const { NativeChatEventsProvider } = await import("@desktop/renderer/src/features/chat/NativeChatBadge");
    const { createApiClient } = await import("@desktop/renderer/src/lib/api");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const { default: DesktopViewHost } = await import("@desktop/renderer/src/features/studio/DesktopViewHost");
    const { useDesktopStudioGate } = await import("@desktop/renderer/src/features/studio/use-desktop-studio-flags");
    const previous = useConnection.getState();
    const previousShell = useStudioShell.getState();
    const previousGate = useDesktopStudioGate.getState();
    const beforeInvoke = vi.mocked(invoke).getMockImplementation()!;
    const createdAt = new Date().toISOString();
    const id = "chat_from_web";
    const title = "Published from Web";
    const row = {
      chat: { id, title, titleVersion: 1, revision: 1, lifecycle: "active", attention: "none", messageCount: 0, createdAt, updatedAt: createdAt },
      classification: { kind: "ordinary" }, persistence: "personal",
      readState: { unread: false, markedUnread: false, version: 0, readThroughSeq: 0, latestIncomingSeq: 0 },
    };
    let items: typeof row[] = [];
    let incoming!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { incoming = controller; } });
    const openStream = vi.fn(() => new Response(stream, { headers: { "content-type": "text/event-stream" } }));
    const navigation = vi.fn<() => Response | Promise<Response>>(() => Response.json({ version: 1, truncated: false, items }));
    const badgeReads = vi.fn(() => Response.json({ items: [] }));
    const api = createApiClient({
      baseUrl: "https://fixture.invalid",
      getRuntimeSlot: () => "primary",
      fetchFn: async (url) => {
        switch (new URL(url).pathname) {
          case "/api/chats/events": return openStream();
          case "/api/chat-navigation": return navigation();
          case "/api/chats": return badgeReads();
          default: return new Response(null, { status: 404 });
        }
      },
    });
    vi.stubGlobal("operator", {});
    vi.mocked(invoke).mockImplementation(async (channel, payload) => {
      if (channel === "navigation-cache:context") return { scope: `desktop-qa-chat-events:${pendingOldRead}`, authGeneration: 45 } as never;
      if (channel === "navigation-cache:load") return { snapshot: null } as never;
      if (channel === "navigation-cache:save" || channel === "badge:set") return {} as never;
      return beforeInvoke(channel, payload);
    });
    useConnection.setState({ status: "signed-in", userId: "owner_event_fixture", platformHost: api.baseUrl, runtimeSlot: "primary", authGeneration: 45, api });
    useStudioShell.setState({ active: false, hydrated: true });
    useDesktopStudioGate.setState({ shell: true });
    const view = render(<NativeChatEventsProvider><DesktopViewHost overlayOpen={false} /></NativeChatEventsProvider>);
    try {
      fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
      await waitFor(() => { expect(navigation).toHaveBeenCalledOnce(); expect(openStream).toHaveBeenCalledOnce(); });
      expect(librarySessions().queryByRole("button", { name: new RegExp(title) })).toBeNull();
      items = [row];
      const frames = [
        { type: "chat.stream.attached" },
        { type: "chat.replay.end", nextCursor: 1 },
        { type: "chat.event", event: { cursor: 2, chatId: id, revision: 1, eventType: "chat.created", createdAt } },
      ];
      incoming.enqueue(new TextEncoder().encode(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("")));
      librarySessions();
      const fresh = await librarySessions().findByRole("button", { name: new RegExp(title) });
      expect(fresh).not.toHaveAttribute("aria-current");
      expect(navigation).toHaveBeenCalledTimes(2);
      expect(openStream).toHaveBeenCalledOnce();

      const emit = (event: { cursor: number; chatId: string; revision: number; eventType: "chat.created" }) => {
        incoming.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "chat.event", event: { ...event, createdAt } })}\n\n`));
      };
      let releaseRead: (() => void) | undefined;
      if (pendingOldRead) {
        const staleResponse = Response.json({ version: 1, truncated: false, items });
        navigation.mockImplementationOnce(() => new Promise<Response>((resolve) => { releaseRead = () => resolve(staleResponse); }));
        emit({ cursor: 3, chatId: id, revision: 2, eventType: "chat.created" });
        await waitFor(() => expect(releaseRead).toBeTypeOf("function"));
      }
      act(() => useStudioShell.getState().setView("desktop"));
      expect(screen.queryByRole("region", { name: "Sidebar scopes" })).toBeNull();
      const lastBadgeRead = badgeReads.mock.calls.length;
      const nextId = "chat_published_while_away";
      items = [{ ...row, chat: { ...row.chat, id: nextId, title: "Published while in Desktop" } }];
      emit({ cursor: 4, chatId: nextId, revision: 1, eventType: "chat.created" });
      await waitFor(() => expect(badgeReads.mock.calls.length).toBeGreaterThan(lastBadgeRead));
      fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
      if (pendingOldRead) {
        expect(navigation).toHaveBeenCalledTimes(3);
        await act(async () => { releaseRead?.(); });
      }
      librarySessions();
      const returned = await librarySessions().findByRole("button", { name: /^Published while in Desktop/ });
      fireEvent.click(returned);
      expect(useTabs.getState().tabs.find(tab => tab.id === useTabs.getState().activeTabId)?.chatId).toBe(nextId);
      expect(librarySessions().queryByRole("button", { name: new RegExp(title) })).toBeNull();
      expect(navigation).toHaveBeenCalledTimes(pendingOldRead ? 4 : 3);
      expect(openStream).toHaveBeenCalledOnce();
    } finally {
      view.unmount();
      useConnection.setState(previous);
      useStudioShell.setState(previousShell);
      useDesktopStudioGate.setState(previousGate);
      vi.mocked(invoke).mockImplementation(beforeInvoke);
      vi.unstubAllGlobals();
    }
  });

  // WS-16 (requests/ws16-ws3-growth-banner-host.md): growth surfaces bind to the signed-in platform host and reach the
  // selected computer; a new owner or selected computer registers them again. Faults: the side-effect registration's
  // same-origin client (no platform host), a previous computer's client reused after a switch.
  it("registers growth surfaces with the platform host and selected computer, again on a switch", async () => {
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previous = useConnection.getState();
    growth.registered.length = 0; growth.unregistered = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    try {
      useConnection.setState({ userId: "user_a", platformHost: "https://app.example", runtimeSlot: "primary" });
      const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      expect(growth.registered.map((options) => options.baseUrl)).toEqual(["https://app.example"]);
      act(() => { useConnection.setState({ runtimeSlot: "owned-7" }); });
      expect(growth.registered).toHaveLength(2);
      expect(growth.unregistered).toBe(1);
      await growth.registered[1]!.fetchImpl!("https://app.example/api/growth/first-run", { method: "GET" });
      expect(fetchSpy).toHaveBeenCalledWith("https://app.example/api/growth/first-run?runtime=owned-7", { method: "GET" });
      act(() => { useConnection.setState({ userId: "user_b" }); });
      expect(growth.registered).toHaveLength(3);
      view.unmount();
      expect(growth.unregistered).toBe(3);
    } finally {
      fetchSpy.mockRestore();
      useConnection.setState({ userId: previous.userId, platformHost: previous.platformHost, runtimeSlot: previous.runtimeSlot });
    }
  });

  // Figma 4.3/4.4 (fid-polish): Agents opened as a tab under the computer sidebar instead of a full page.
  it("the rail marks a page surface and Back returns to the previous Library tab", async () => {
    const { registerRailItem, registerStudioBuiltins, registerTabSurface, railItems, STUDIO_RAIL_ICONS, tabSurfaces } = await import("@matrix-os/ui/studio");
    registerStudioBuiltins();
    if (!railItems.get("page-rail")) registerRailItem({ id: "page-rail", label: "Page rail", icon: STUDIO_RAIL_ICONS.agents });
    if (!tabSurfaces.get("builtin:__page-test__")) registerTabSurface({ id: "builtin:__page-test__", kind: "builtin", path: "__page-test__", title: "Page test", railId: "page-rail", page: true, component: () => null });
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: "fix-ci" });
    const first = useTabs.getState().activeTabId;
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const railButton = (name: string) => within(screen.getByRole("navigation", { name: "Studio" })).getByRole("button", { name });
    const openPage = () => act(() => {
      useTabs.getState().openTab({ kind: "studio", title: "Page test", studioRef: { kind: "builtin", computerId: "local", path: "__page-test__" } });
      activateStudioTab(useTabs.getState().activeTabId!);
    });
    openPage();
    expect(screen.getByRole("tablist", { name: "Open places" })).toBeInTheDocument();
    // QA receipt (fid-polish 5a15ef5): the rail kept Studio current on the Agents page; the page's rail is current.
    expect(railButton("Page rail")).toHaveAttribute("aria-current", "page");
    expect(railButton("Studio")).not.toHaveAttribute("aria-current");
    fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
    expect(useTabs.getState().activeTabId).toBe(first);
    expect(screen.getByRole("tab", { name: "fix-ci" })).toHaveAttribute("aria-selected", "true");
    openPage();
    fireEvent.click(within(screen.getByRole("navigation", { name: "Studio" })).getByRole("button", { name: "Studio" }));
    expect(useTabs.getState().activeTabId).toBe(first);
    expect(screen.getByRole("tab", { name: "fix-ci" })).toHaveAttribute("aria-selected", "true");
    let release!: ReturnType<typeof registerRailItem>;
    act(() => { release = registerRailItem({ id: "rabbit-test", label: "Rabbit test", icon: STUDIO_RAIL_ICONS.rabbits,
      onSelect: () => useTabs.getState().openTab({ kind: "studio", title: "Rabbit test", studioRef: { kind: "builtin", computerId: "local", path: "__rabbit-test__" } }) }); });
    try {
      openPage();
      fireEvent.click(railButton("Rabbit test"));
      const state = useTabs.getState();
      expect(state.tabs.find((tab) => tab.id === state.activeTabId)?.title).toBe("Rabbit test");
    } finally {
      act(release);
    }
  });

  it("shows the Library overview and launch actions when no tab is open", () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "All computers", level: 1 })).toBeVisible();
    expect(librarySidebar().getByRole("button", { name: /^New chat/ })).toBeEnabled();
    expect(librarySidebar().getByRole("button", { name: /^New terminal/ })).toBeEnabled();
    expect(document.querySelector("[aria-busy='true'], .animate-spin")).toBeNull();
  });

  it("⌘K opens Library session search and Escape returns to the workspace", async () => {
    vi.stubGlobal("requestAnimationFrame", browserRequestFrame);
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: "tws_0123:t1" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const terminal = screen.getByRole("textbox", { name: "fix-ci input" });
    terminal.focus();
    fireEvent.keyDown(terminal, { code: "KeyK", key: "k", metaKey: true });
    const picker = within(await screen.findByRole("dialog", { name: "Find a session" }));
    const input = picker.getByRole("combobox", { name: "Search sessions" });
    expect(input).toHaveFocus();
    expect(screen.queryByPlaceholderText("Type a command or search…")).toBeNull();
    fireEvent.keyDown(input, { code: "Escape", key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Find a session" })).toBeNull();
  });

  it("searches file names through the signed-in Electron runtime and drops a previous account's reply", async () => {
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previous = useConnection.getState();
    const path = "/api/files/search?q=anchor&limit=100";
    const result = (name: string) => ({ query: "anchor", results: [{ path: `src/${name}`, name, type: "file",
      matches: [{ text: name, type: "name" }] }], truncated: false });
    let replyFromPreviousAccount: (response: ReturnType<typeof result>) => void = () => undefined;
    const oldGet = vi.fn(async (url: string, _options?: { signal: AbortSignal }) => url === path
      ? new Promise<ReturnType<typeof result>>((resolve) => { replyFromPreviousAccount = resolve; }) : {});
    const nextGet = vi.fn(async (url: string) => url === path ? result("anchor-current.ts") : {});
    const first = { forRuntime: vi.fn(() => ({ get: oldGet })), get: oldGet };
    const second = { forRuntime: vi.fn(() => ({ get: nextGet })), get: nextGet };
    const fileRequest = () => oldGet.mock.calls.find(([url]) => url === path);
    try {
      useConnection.setState({ api: first as never, runtimeSlot: "staging", authGeneration: 1 });
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      act(() => useStudioTabsView.getState().setPaletteOpen(true));
      const input = screen.getByRole("combobox", { name: "Search terminals, chats, files and actions" });
      fireEvent.change(input, { target: { value: "  anchor  " } });
      await waitFor(() => expect(fileRequest()?.[1]?.signal).toBeInstanceOf(AbortSignal));
      expect(first.forRuntime).toHaveBeenCalledWith("staging");

      act(() => { useConnection.setState({ api: second as never, authGeneration: 2 }); });
      expect(fileRequest()?.[1]?.signal.aborted).toBe(true);
      expect(await screen.findByRole("option", { name: /anchor-current.ts.*src/ })).toBeVisible();
      await act(async () => { replyFromPreviousAccount(result("anchor-old.ts")); });
      expect(screen.queryByText("anchor-old.ts")).toBeNull();
    } finally { useConnection.setState(previous); }
  });

  // Fault (D38): the Chat tab rendered WorkTab with no chrome host, so it showed the legacy Chat
  // navigation as a second sidebar and no Studio subheader.
  it("hosts a Chat tab in the Studio subheader; other tabs get no chrome host", () => {
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: "fix-ci" });
    useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "chat" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const [terminal, chat] = screen.getAllByTestId("pane");
    expect(terminal).not.toHaveAttribute("data-hosted");
    expect(chat).toHaveAttribute("data-hosted");
    expect(screen.getByRole("group", { name: "Chat" })).toHaveTextContent("New chat");
  });

  // Integration lead on 197e0661bb (Figma 3g.1): the Settings sidebar lacked its "← Back to app" row.
  it("Back to app returns to the tab open before Settings, and Computers comes back", () => {
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: "fix-ci" });
    useTabs.getState().openTab({ kind: "notes", title: "Notes" });
    useTabs.getState().openTab({ kind: "settings", title: "Settings" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
    expect(useTabs.getState().tabs.find((t) => t.id === useTabs.getState().activeTabId)?.title).toBe("Notes");
    expect(librarySidebar().getByRole("button", { name: /^All sessions/ })).toBeInTheDocument();
  });

  it("closing the Settings surface returns to the previously active Library session", async () => {
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: "fix-ci" });
    useTabs.getState().openTab({ kind: "settings", title: "Settings" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
    expect(within(screen.getByRole("tablist", { name: "Session tabs" })).getByRole("tab", { name: "fix-ci" })).toHaveAttribute("aria-selected", "true");
    act(() => { useTabs.getState().openTab({ kind: "settings", title: "Settings" }); });
    fireEvent.click(within(screen.getByRole("complementary", { name: "Settings sidebar" })).queryByRole("button", { name: "Close Settings" })
      ?? (await screen.findAllByRole("button", { name: "Close Settings" })).at(-1)!);
    expect(within(screen.getByRole("tablist", { name: "Session tabs" })).getByRole("tab", { name: "fix-ci" })).toHaveAttribute("aria-selected", "true");
  });

  // Item 13 / row 15 (Figma 3g.1 `3048:9886`): Settings opened a tab with its own 240 px nav beside Studio's
  // Computers sidebar. While Settings is active, its nav takes Studio's sidebar and the tab shows only the page.
  it("Settings takes over the Studio sidebar while its tab is active, with deep links and tab changes", async () => {
    const { useUi } = await import("@desktop/renderer/src/stores/ui");
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: "fix-ci" });
    useTabs.getState().openTab({ kind: "settings", title: "Settings" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(screen.queryByRole("region", { name: "Sessions" })).toBeNull();
    const settingsPane = () => screen.getAllByTestId("pane").find((pane) => pane.textContent?.startsWith("Settings"))!;
    expect(settingsPane()).toHaveAttribute("data-section", "agents-providers");
    fireEvent.click(within(nav).getByRole("button", { name: "Appearance" }));
    expect(settingsPane()).toHaveAttribute("data-section", "appearance");
    act(() => { useUi.getState().requestSettingsSection("shortcuts"); });
    expect(settingsPane()).toHaveAttribute("data-section", "shortcuts");
    fireEvent.click(screen.getByRole("button", { name: "Back to app", exact: true }));
    expect(librarySidebar().getByRole("button", { name: /^All sessions/ })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
  });

  // D42: Studio-hosted panes know they are in Studio, so its terminal follows the app Light/Dark mode.
  it("marks every Studio tab pane as hosted in Studio", () => {
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: "fix-ci" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    expect(screen.getByTestId("pane")).toHaveAttribute("data-in-studio", "true");
  });

  // Item 15 follow-up: every tab carried the Matrix computer's chip, so a This Mac terminal said "Main computer"
  // in its tab and pane header.
  it("a local terminal identifies its computer in its tab and pane header", async () => {
    hostProbe.realPanes = true;
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    useConnection.setState({ handle: "hamed" });
    try {
      useTabs.getState().openTab({ kind: "terminal", title: "zsh", sessionName: "local:t9" });
      useTabs.getState().openTab({ kind: "terminal", title: "api", sessionName: "main:t1" });
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      // jsdom's platform is not a Mac, so the local computer is "This computer".
      expect(screen.getByRole("tab", { name: /zsh/ })).toHaveAccessibleDescription(/This computer/);
      expect(screen.getByRole("tab", { name: /api/ })).toHaveAccessibleDescription(/Main computer/);
      fireEvent.click(screen.getByRole("tab", { name: "zsh", exact: true }));
      expect(screen.getByRole("group", { name: "zsh pane" })).toHaveTextContent("This computer");
    } finally {
      useConnection.setState({ handle: null });
    }
  });

  // Integration row 11 (Figma 3b.1): a Studio terminal showed the legacy floating "Pane controls" bar, with no
  // title, directory, computer or close.
  it("a terminal tab gets the Studio pane header with its directory and one close", async () => {
    hostProbe.realPanes = true;
    const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
    useShellSessions.setState({ sessions: [{ name: "main:t1", subtitle: "fix-ci", cwd: "~/matrix-os", workspaceId: "main", tabId: "t1", revision: 1, workspaceRevision: 1 }] as never });
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: "main:t1" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const header = screen.getByRole("group", { name: "fix-ci pane" });
    expect(header).toHaveTextContent("~/matrix-os");
    // The left tab close hides a session. The pane close ends its process.
    expect(within(header).getByRole("button", {name: "Close pane fix-ci"})).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Close fix-ci" }));
    expect(useTabs.getState().tabs.filter((t) => t.kind === "terminal")).toHaveLength(0);
  });

  it("a local terminal identifies this computer in its pane header", async () => {
    hostProbe.realPanes = true;
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previous = useConnection.getState().handle;
    useConnection.setState({ handle: "studio-dev" });
    try {
      useTabs.getState().openTab({ kind: "terminal", title: "Local shell", sessionName: "local:t1" });
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      const header = screen.getByRole("group", { name: "Local shell pane" });
      expect(header).toHaveTextContent("This computer");
      expect(header).not.toHaveTextContent("Main computer");
    } finally { useConnection.setState({ handle: previous }); }
  });

  // Fault (D37): Team's registered sidebar pane was never rendered, so its navigation sat inside the tab
  // while the stale Computers pane kept the sidebar.
  it("the Team rail puts Team's registered pane in the sidebar; Studio brings Computers back", async () => {
    const { registerRailItem, registerSidebarPane, registerStudioBuiltins } = await import("@matrix-os/ui/studio");
    const { Users } = await import("lucide-react");
    registerStudioBuiltins();
    const undoRail = registerRailItem({ id: "team", label: "Team", icon: Users });
    const undoPane = registerSidebarPane({ id: "team", railId: "team", title: "Team", component: () => <div>Team people</div> });
    try {
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      expect(librarySidebar().getByRole("button", { name: /^All sessions/ })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Team" }));
      expect(screen.getByText("Team people")).toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Sidebar scopes" })).toBeNull();
      expect(screen.queryByRole("button", { name: /^All sessions/ })).toBeNull();
      expect(within(screen.getByRole("main")).getByText("Team", { selector: ".st-lib-current-page" })).toBeVisible();
      expect(screen.getByRole("button", { name: "Team" })).toHaveAttribute("aria-current", "page");
      fireEvent.click(studioRail().getByRole("button", { name: "Studio", exact: true }));
      expect(librarySidebar().getByRole("button", { name: /^All sessions/ })).toBeInTheDocument();
    } finally {
      cleanup();
      undoPane();
      undoRail();
    }
  });

  it("opens a Rabbit using the current Chat bot registry and keeps Rabbits as its sidebar", async () => {
    const { registerRailItem, registerSidebarPane, registerStudioBuiltins } = await import("@matrix-os/ui/studio");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const { Rabbit } = await import("lucide-react");
    registerStudioBuiltins();
    const unregister = registerRailItem({ id: "rabbits", label: "Rabbits", icon: Rabbit });
    const unregisterPane = registerSidebarPane({ id: "rabbits", railId: "rabbits", title: "Rabbits", component: () => <div>Old Rabbit gallery</div> });
    const previous = useConnection.getState();
    const stamp = "2026-12-14T01:00:00.000Z";
    const definition = { id: "bot_grok0001", name: "Grok bot", description: "Research assistant", instructions: "Research topics.",
      selection: { instanceId: "matrix-ai", model: "grok" }, revision: 1, archived: false, createdAt: stamp, updatedAt: stamp };
    const org = { ...definition, id: "bot_orgdot001", name: "Org Dot" };
    const profile = { rabbitId: definition.id, handle: "grok", name: definition.name, career: "Researcher", isMatrixRabbit: false,
      scope: "personal", look: { colour: "sky", ears: "up", eyes: "pill", accessory: "none" },
      status: { state: "working", asOf: stamp }, home: { computerId: null, label: "Research computer", kind: "matrix" },
      today: { kind: "usd", microUsd: 230_000, day: "2026-12-14" }, revision: 1, createdAt: stamp, updatedAt: stamp };
    const chatId = "chat_rabbit_001";
    const get = vi.fn(async (path: string) => {
      if (path.startsWith("/api/chat-agents?")) return { enabled: true, agents: [definition, org, { ...definition, id: "bot_archived1", name: "Archived bot", archived: true }] };
      if (path === "/api/chat-agents/bot-recipes") return { recipes: [] };
      if (path === "/api/bot-routines") return { items: [], pending: [], nextCursor: null };
      return {};
    });
    const post = vi.fn(async (path: string) => {
      if (path === "/api/v1/rabbits.list") return { ok: true, result: { rabbits: [profile,
        { ...profile, rabbitId: org.id, handle: "dot", name: org.name, scope: "org" },
        { ...profile, rabbitId: "bot_other0001", handle: "other", name: "Unlinked Rabbit" }], nextCursor: null, asOf: stamp } };
      if (path === "/api/v1/rabbits.warrens.list") return { ok: true, result: { warrens: [{
        warrenId: "wrn_research00000001", name: "Research", revision: 1, rabbitIds: [definition.id, "bot_other0001"], people: 0,
      }] } };
      return { chatId };
    });
    const api = { baseUrl: "https://example.test", get, post, forRuntime: () => api, forSession: () => api };
    useConnection.setState({ status: "signed-in", userId: "rabbit-owner", runtimeSlot: "primary", api: api as never });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      fireEvent.click(studioRail().getByRole("button", { name: "Rabbits" }));
      const sidebar = within(await screen.findByRole("complementary", { name: "Rabbits sidebar" }));
      const personal = within(sidebar.getByRole("region", { name: "Your Rabbits" }));
      const rabbit = await personal.findByRole("button", { name: /Grok bot.*Researcher.*Research computer.*\$0\.23/ });
      expect(personal.queryByRole("button", { name: /Org Dot/ })).toBeNull();
      expect(within(sidebar.getByRole("region", { name: "Org Rabbits" })).getByRole("button", { name: /Org Dot/ })).toBeVisible();
      const warren = within(sidebar.getByRole("region", { name: "Warrens" }));
      const group = await warren.findByRole("button", { name: /Research/ });
      expect(group).toHaveTextContent("1 Rabbit");
      fireEvent.click(group);
      expect(warren.getByRole("button", { name: /Grok bot/ })).toBeVisible();
      expect(sidebar.queryByRole("button", { name: /Unlinked Rabbit/ })).toBeNull();
      expect(sidebar.queryByRole("button", { name: /Archived bot/ })).toBeNull();
      expect(sidebar.queryByText("Old Rabbit gallery")).toBeNull();
      expect(screen.queryByRole("region", { name: "Sidebar scopes" })).toBeNull();
      fireEvent.click(rabbit);
      await waitFor(() => expect(post).toHaveBeenCalledWith("/api/chat-agents/bot_grok0001/direct-chat", {}));
      await waitFor(() => expect(useTabs.getState().tabs.find(tab => tab.id === useTabs.getState().activeTabId)?.chatId).toBe(chatId));
      expect(screen.getByRole("complementary", { name: "Rabbits sidebar" })).toBeVisible();
      expect(screen.getByRole("complementary", { name: "Rabbit details" })).toHaveTextContent("Grok bot");
    } finally { view.unmount(); useConnection.setState(previous); unregisterPane(); unregister(); }
  });

  // Spec 2789 §19 (ENG-767). Fault: a restored shared-item tab leaving the Computers pane instead of Team (where Shared
  // with me lives), the tab getting no shared host (it would say "Open … in Studio"), or a reopen adding a second tab.
  it("a restored shared tab selects the Team rail and re-authorizes; reopening the item focuses its one tab, a newer generation updates it in place", async () => {
    const { openStudioShared, registerRailItem, registerSidebarPane, registerStudioBuiltins, studioSharedRef } = await import("@matrix-os/ui/studio");
    const { bindDesktopStudioHost } = await import("@desktop/renderer/src/features/studio/desktop-studio-host");
    const { Users } = await import("lucide-react");
    registerStudioBuiltins();
    const undoRail = registerRailItem({ id: "team", label: "Team", icon: Users });
    const undoPane = registerSidebarPane({ id: "team", railId: "team", title: "Team", component: () => <div>Team people</div> });
    const unbind = bindDesktopStudioHost();
    const locator = { scopeId: "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a", runtimeId: "vps:0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f", ownerId: "user_Owner", kind: "chat" as const, authorityGeneration: 3 };
    try {
      useTabs.getState().openTab({ kind: "studio", title: "Shared item", studioRef: studioSharedRef(locator)! });
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      expect(screen.getByText("Team people")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Team" })).toHaveAttribute("aria-current", "page");
      expect(screen.queryByRole("region", { name: "Open this shared item in Studio" })).toBeNull();
      // The restored tab keeps its exact locator and waits on the host's check (the organization is still loading here).
      expect(screen.getByRole("status", { name: "Opening shared chat" })).toBeInTheDocument();
      act(() => { openStudioShared(locator); openStudioShared({ ...locator }); });
      const shared = () => useTabs.getState().tabs.filter((tab) => tab.kind === "studio" && tab.studioRef?.kind === "shared");
      expect(shared()).toHaveLength(1);
      const id = shared()[0]!.id;
      act(() => { openStudioShared({ ...locator, authorityGeneration: 5, runtimeId: "owned-new" }); });
      expect(shared()).toHaveLength(1);
      expect(shared()[0]).toMatchObject({ id, studioRef: { kind: "shared", authorityGeneration: 5, runtimeId: "owned-new" } });
      // An older generation never rolls the tab back.
      act(() => { openStudioShared(locator); });
      expect(shared()[0]!.studioRef).toMatchObject({ authorityGeneration: 5 });
    } finally {
      cleanup();
      unbind();
      undoPane();
      undoRail();
    }
  });

  // Visual QA P1 (bugs/ux-shortcuts-focus-215a05d947.md item 1): Ctrl+N did nothing in an empty Studio;
  // Figma 3b.13 advertises ⌘N for a new chat.
  it("⌘N opens a new chat draft, even with nothing open", () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    act(() => { expect(runStudioShortcut("tabs.new-context")).toBe(true); });
    const active = useTabs.getState().tabs.find((t) => t.id === useTabs.getState().activeTabId);
    expect(active?.kind === "work" || active?.kind === "chat").toBe(true);
    expect(active?.chatView ?? "draft").toBe("draft");
  });

  it("⌘N and the New chat button open Library drafts without reusing an existing draft", () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(librarySidebar().getByRole("button", { name: /^New chat/ }));
    const first = useTabs.getState().activeTabId;
    act(() => { runStudioShortcut("tabs.new-context"); });
    const { tabs, activeTabId } = useTabs.getState();
    expect(activeTabId).not.toBe(first);
    for (const id of [first, activeTabId]) {
      expect(tabs.find(tab => tab.id === id)).toMatchObject({ kind: "work", workRoute: "chat", chatView: "draft" });
    }
  });

  // Visual QA P1 (item 2): after ⌘W (or ⌘T, ⌘1) focus fell to <body>, so typing went nowhere. Studio moves
  // focus into the active pane when nothing else holds it.
  it("moves focus into the newly active pane after ⌘W, without stealing focus held elsewhere", () => {
    useTabs.getState().openTab({ kind: "terminal", title: "a", sessionName: "a" });
    useTabs.getState().openTab({ kind: "terminal", title: "b", sessionName: "b" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => { runStudioShortcut("tabs.close"); });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "a input" }));

    useTabs.getState().openTab({ kind: "terminal", title: "c", sessionName: "c" });
    const outside = document.createElement("input");
    document.body.appendChild(outside);
    outside.focus();
    act(() => { runStudioShortcut("app.switch-1"); });
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("tab selection hands focus to its input, then respects later navigation until an explicit request", () => {
    useTabs.getState().openTab({ kind: "terminal", title: "a", sessionName: "a" });
    useTabs.getState().openTab({ kind: "terminal", title: "b", sessionName: "b" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const first = screen.getByRole("tab", { name: /a/ });
    act(() => { first.focus(); });
    fireEvent.click(first);
    expect(first.closest("[data-studio-nav]")).not.toBeNull();
    const input = screen.getByRole("textbox", { name: "a input" });
    expect(document.activeElement).toBe(input);
    fireEvent.input(document.activeElement!, { target: { value: "unsent tab draft" } });
    expect(input).toHaveValue("unsent tab draft");
    act(() => { first.focus(); });
    expect(document.activeElement).toBe(first);
    act(() => { useStudioTabsView.getState().requestPaneFocus(); });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "a input" }));
  });

  it("new chat takes focus from Studio chrome", () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const button = librarySidebar().getByRole("button", { name: /^New chat/ });
    button.focus();
    fireEvent.click(button);
    expect(screen.getByRole("textbox", { name: /Ask anything|Chat input/ })).toHaveFocus();
  });

  it("Terminal focus returns from Search to an already active terminal", async () => {
    const { runShortcutAction } = await import("@desktop/renderer/src/features/mission-control/shortcuts");
    useTabs.getState().openTab({ kind: "terminal", title: "shell", sessionName: "main:t1" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    librarySidebar().getByRole("button", { name: /^Search Studio/ }).focus();
    act(() => { runShortcutAction("terminal.focus"); });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "shell input" }));
  });

  it("renders the shared workspace tabs and keeps background tabs mounted", () => {
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: "fix-ci" });
    useTabs.getState().openTab({ kind: "notes", title: "Notes" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    expect(within(screen.getByRole("tablist", { name: "Session tabs" })).getByRole("tab", { name: "fix-ci" })).toBeInTheDocument();
    expect(within(screen.getByRole("tablist", { name: "Open places" })).getByRole("tab", { name: "Notes" })).toBeInTheDocument();
    expect(screen.getAllByTestId("pane").map((p) => p.textContent)).toEqual(["fix-ci:bg", "Notes:active"]);
  });

  it("Session number keys and the session close key act on Library session tabs while Studio is mounted", () => {
    useTabs.getState().openTab({ kind: "terminal", title: "a", sessionName: "a" });
    useTabs.getState().openTab({ kind: "terminal", title: "b", sessionName: "b" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.keyDown(window, { code: "Digit1", key: "1", altKey: true });
    expect(useTabs.getState().tabs.find((t) => t.id === useTabs.getState().activeTabId)?.title).toBe("a");
    fireEvent.keyDown(window, { code: "KeyW", key: "w", altKey: true });
    expect(useTabs.getState().tabs.map((t) => t.title)).toEqual(["b"]);
  });

  it("does not take Desktop shortcuts once Studio unmounts", () => {
    const { unmount } = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    unmount();
    expect(runStudioShortcut("tabs.close")).toBe(false);
  });

  // Fault (bugs/electron-studio-hosted-apps.md 3/6): a segmented Desktop | Canvas | Studio control in the
  // titlebar clipped "Studio" against the tab strip. Figma 21.6: the Matrix mark opens the View picker.
  it("switches view from the picker under the Matrix mark, with no segmented control in the titlebar", async () => {
    const onViewChange = vi.fn();
    render(<DesktopStudioRoot onViewChange={onViewChange} />);
    expect(screen.queryByRole("radiogroup", { name: "View" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Matrix.*switch view/i }));
    fireEvent.click(await screen.findByRole("option", { name: /^Desktop, / }));
    expect(onViewChange).toHaveBeenCalledWith("desktop");
  });

  it("⇧⌃⌘2 asks for Canvas and ⌘B collapses the sidebar", () => {
    const onViewChange = vi.fn();
    render(<DesktopStudioRoot onViewChange={onViewChange} />);
    fireEvent.keyDown(window, { code: "Digit2", ctrlKey: true, metaKey: true, shiftKey: true });
    expect(onViewChange).toHaveBeenCalledWith("canvas");
    const before = useStudioShell.getState().layout.sidebarCollapsed;
    // ⌘B on macOS; Ctrl+Shift+B elsewhere, where bare Ctrl+B is the shell's (t14m, Herdr).
    const mac = /mac/i.test(navigator.platform);
    fireEvent.keyDown(window, { key: "b", code: "KeyB", ...(mac ? { metaKey: true } : { ctrlKey: true, shiftKey: true }) });
    expect(useStudioShell.getState().layout.sidebarCollapsed).toBe(!before);
    if (!mac) {
      fireEvent.keyDown(window, { key: "b", code: "KeyB", ctrlKey: true });
      expect(useStudioShell.getState().layout.sidebarCollapsed).toBe(!before);
    }
  });

  // Hamed (13:0x): ⌘⇧N New agent session works on Electron too (Ctrl+Alt+Shift+N off macOS). A registered command's
  // key runs from Studio's keys unless the catalog binds that id itself (brain.capture), so nothing runs twice.
  // Faults: a registered key that does nothing on Electron; a catalog command run a second time.
  it("a registered command's key runs on Electron; a command the catalog binds is left to the catalog", async () => {
    const { registerStudioCommand, studioCommands } = await import("@matrix-os/ui/studio");
    const newSession = vi.fn();
    const capture = vi.fn();
    const offSession = registerStudioCommand({ id: "agents.new-session", title: "New agent session", group: "Agents", shortcut: "Mod+Shift+N", run: newSession });
    const offCapture = studioCommands.get("brain.capture") ? () => undefined : registerStudioCommand({ id: "brain.capture", title: "Capture", group: "Brain", shortcut: "Mod+Shift+C", run: capture });
    try {
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      const mac = /mac/i.test(navigator.platform);
      fireEvent.keyDown(window, { code: "KeyN", key: "n", ...(mac ? { metaKey: true, shiftKey: true } : { ctrlKey: true, altKey: true, shiftKey: true }) });
      expect(newSession).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(window, { code: "KeyC", key: "c", ...(mac ? { metaKey: true, shiftKey: true } : { ctrlKey: true, altKey: true, shiftKey: true }) });
      expect(capture).not.toHaveBeenCalled();
    } finally {
      offSession();
      offCapture();
    }
  });

  it("⌘⌥B opens and closes the right panel without touching the tabs", () => {
    useTabs.getState().openTab({ kind: "notes", title: "Notes" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    expect(screen.queryByRole("complementary", { name: "Right panel" })).toBeNull();
    // ⌘⌥B on macOS, Ctrl+Alt+B elsewhere.
    const mac = /mac/i.test(navigator.platform);
    const chord = { code: "KeyB", key: "∫", altKey: true, metaKey: mac, ctrlKey: !mac };
    fireEvent.keyDown(window, chord);
    expect(screen.getByRole("complementary", { name: "Right panel" })).toBeInTheDocument();
    expect(screen.getByTestId("pane")).toHaveTextContent("Notes:active");
    fireEvent.keyDown(window, chord);
    expect(screen.queryByRole("complementary", { name: "Right panel" })).toBeNull();
  });

  it("Apps round trip restores the previous Studio tab and its sidebar on Electron", async () => {
    (await import("@matrix-os/ui/studio")).registerStudioBuiltins();
    useTabs.getState().openTab({ kind: "notes", title: "Notes" });
    const previous = useTabs.getState().activeTabId;
    render(<QueryClientProvider client={new QueryClient()}><DesktopStudioRoot onViewChange={vi.fn()} /></QueryClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Apps" }));
    expect(screen.getByRole("tree", { name: "Apps" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Sidebar scopes" })).toBeNull();
    expect(within(screen.getByRole("main")).getByText("Apps", { selector: ".st-lib-current-page" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Studio" }));
    expect(useTabs.getState().activeTabId).toBe(previous);
    expect(screen.queryByRole("tree", { name: "Apps" })).toBeNull();
    expect(useTabs.getState().tabs.some(tab => tab.kind === "apps")).toBe(true);
  });

  it("⌘T opens a terminal and the launcher shortcut opens Apps, as Studio tabs", () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    act(() => { expect(runStudioShortcut("tabs.new")).toBe(true); });
    act(() => { expect(runStudioShortcut("app.launcher")).toBe(true); });
    expect(useTabs.getState().tabs.map((t) => t.kind)).toEqual(["terminals", "apps"]);
  });

  // Fault: ⌘T reaching Desktop's handler (another Chat, or nothing) instead of Studio. Goes through the real
  // main-process shortcut dispatch, not runStudioShortcut directly.
  it("⌘T from the native shortcut path opens a terminal tab while Studio is mounted", async () => {
    const { runShortcutAction } = await import("@desktop/renderer/src/features/mission-control/shortcuts");
    useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    act(() => { runShortcutAction("tabs.new"); });
    const active = useTabs.getState().tabs.find((t) => t.id === useTabs.getState().activeTabId);
    expect(active?.kind).toBe("terminals");
    expect(useTabs.getState().tabs.filter((t) => t.kind === "work" || t.kind === "chat")).toHaveLength(1);
  });

  it("native shortcuts switch and close place tabs while Ctrl+Tab still advances sessions", async () => {
    const { runShortcutAction } = await import("@desktop/renderer/src/features/mission-control/shortcuts");
    useTabs.getState().openTab({ kind: "terminal", title: "a", sessionName: "a" });
    useTabs.getState().openTab({ kind: "terminal", title: "b", sessionName: "b" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(await sidebarScopes().findByRole("button", { name: "This computer", exact: true }));
    const places = within(screen.getByRole("tablist", { name: "Open places" }));
    const main = places.getByRole("tab", { name: "Computer · All computers" });
    const local = places.getByRole("tab", { name: "Computer · This computer" });
    act(() => { runShortcutAction("app.switch-1"); });
    expect(main).toHaveAttribute("aria-selected", "true");
    act(() => { runShortcutAction("app.switch-2"); });
    expect(local).toHaveAttribute("aria-selected", "true");
    act(() => { runShortcutAction("tabs.close"); });
    expect(local).not.toBeInTheDocument();
    expect(main).toHaveAttribute("aria-selected", "true");
    act(() => { runShortcutAction("app.next"); });
    expect(useTabs.getState().tabs.find(t => t.id === useTabs.getState().activeTabId)?.title).toBe("a");
  });

  // Faults (Codex P2/P3): New chat opened the Chat index instead of a draft; "Customize in Settings" landed on
  // whatever Settings section was last open.
  it("New chat opens a draft and Shortcuts opens Library settings at its trigger", async () => {
    vi.stubGlobal("requestAnimationFrame", browserRequestFrame);
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const library = within(screen.getByRole("complementary", { name: "Library" }));
    fireEvent.click(library.getByRole("button", { name: /^New chat/ }));
    const chat = useTabs.getState().tabs.find(t => t.id === useTabs.getState().activeTabId);
    expect(chat?.chatView).toBe("draft");
    fireEvent.click(screen.getByRole("button", { name: /^Shortcuts/ }));
    const shortcuts = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    fireEvent.click(within(shortcuts).getByRole("button", { name: "Customize" }));
    expect(await screen.findByRole("dialog", { name: "Studio settings" })).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
  });

  // Fault: with the palette open over Studio, an app's native view stayed attached above it and took clicks.
  it("an open overlay deactivates the active native app pane, and closing it reactivates the pane", () => {
    useTabs.getState().openTab({ kind: "app", title: "Notes", appPath: "apps/notes/index.html" } as never);
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} overlayOpen />);
    expect(screen.getByTestId("pane")).toHaveTextContent("Notes:bg");
    view.rerender(<DesktopStudioRoot onViewChange={vi.fn()} overlayOpen={false} />);
    expect(screen.getByTestId("pane")).toHaveTextContent("Notes:active");
  });

  // Fault: the view host, launcher and gallery each opened their own PostHog subscriptions (cap 8, oldest
  // evicted), so a kill switch could be missed. They read the one shared gate.
  it("the view host follows the shared Studio gate", async () => {
    const { default: DesktopViewHost } = await import("@desktop/renderer/src/features/studio/DesktopViewHost");
    const { useDesktopStudioGate } = await import("@desktop/renderer/src/features/studio/use-desktop-studio-flags");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const connection = useConnection.getState();
    useConnection.setState({ status: "signed-in", userId: "owner_studio_gate", api: null });
    useStudioShell.setState({ active: false, hydrated: true });
    useDesktopStudioGate.setState({ shell: true });
    render(<DesktopViewHost overlayOpen={false} desktopHeader={<header>Desktop chrome</header>} />);
    fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
    expect(screen.getByRole("complementary", { name: "Library" })).toBeInTheDocument();
    expect(screen.queryByText("Desktop chrome")).toBeNull();
    act(() => { useDesktopStudioGate.setState({ shell: false }); });
    expect(screen.getByText("Desktop chrome")).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Library" })).toBeNull();
    act(() => useConnection.setState(connection));
  });

  // Hamed P0 (215a05d947): the Desktop view menu (in NavigationHeader, a sibling of the view host) lost its
  // Studio row. The host publishes its Studio entry renderer-wide while the gate is on.
  it("the view host publishes the Studio entry outside its tree, only while Studio is available", async () => {
    const { default: DesktopViewHost } = await import("@desktop/renderer/src/features/studio/DesktopViewHost");
    const { useDesktopStudioGate } = await import("@desktop/renderer/src/features/studio/use-desktop-studio-flags");
    const { usePublishedStudioViewMenu } = await import("@matrix-os/ui/studio");
    function Probe() {
      return <span data-testid="published">{usePublishedStudioViewMenu() ? "studio" : "none"}</span>;
    }
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const connection = useConnection.getState();
    useConnection.setState({ status: "signed-in", userId: "owner_studio_gate", api: null });
    useStudioShell.setState({ active: false, hydrated: true });
    useDesktopStudioGate.setState({ shell: true });
    render(<><Probe /><DesktopViewHost overlayOpen={false} /></>);
    expect(screen.getByTestId("published")).toHaveTextContent("studio");
    act(() => { useDesktopStudioGate.setState({ shell: false }); });
    expect(screen.getByTestId("published")).toHaveTextContent("none");
    act(() => useConnection.setState(connection));
  });

  // Fault (D42, bugs/visual-terminal-pane-theme-and-chrome.md item 4): New terminal opened the multi-session
  // Terminals tab, whose own session list duplicated Studio's sidebar, instead of one terminal pane.
  it("New terminal creates a session and opens it as one terminal pane; ⌘T does the same", async () => {
    const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const realCreate = useShellSessions.getState().create;
    let n = 0;
    const create = vi.fn(async () => ({ name: `tws_0123:t${++n}`, subtitle: `shell ${n}`, workspaceId: "tws_0123", tabId: `t${n}`, revision: 1, workspaceRevision: 1, cwd: "~" }));
    useShellSessions.setState({ create: create as never });
    useConnection.setState({ api: { get: vi.fn(async () => ({})), forRuntime: () => ({ get: vi.fn(async () => ({})) }) } as never });
    try {
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      await act(async () => { fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: /^New terminal$/ })); });
      await act(async () => { runStudioShortcut("tabs.new"); });
      expect(create).toHaveBeenCalledTimes(2);
      // Integration lead (gen 81): the tab title showed the workspace id "tws_…", not the session name.
      expect(useTabs.getState().tabs.map((t) => [t.kind, t.sessionName, t.title])).toEqual([["terminal", "tws_0123:t1", "shell 1"], ["terminal", "tws_0123:t2", "shell 2"]]);
      expect(useTabs.getState().tabs.find((t) => t.id === useTabs.getState().activeTabId)?.sessionName).toBe("tws_0123:t2");
    } finally {
      useShellSessions.setState({ create: realCreate });
      useConnection.setState({ api: null });
    }
  });

  // Hamed P0 (item 15): with This Mac selected, ⌘T created the terminal on the VPS Main Computer. New
  // terminal targets the selected computer, else the active tab's computer, from every entry point.
  describe("New terminal targets the right computer", () => {
    async function setup(localResult: unknown) {
      const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
      const { useConnection } = await import("@desktop/renderer/src/stores/connection");
      const { useStudioTarget } = await import("@desktop/renderer/src/features/studio/studio-actions");
      const realCreate = useShellSessions.getState().create;
      const vpsCreate = vi.fn(async () => ({ name: "tws_0123:t1", subtitle: "shell 1", workspaceId: "tws_0123", tabId: "t1", revision: 1, workspaceRevision: 1, cwd: "~" }));
      useShellSessions.setState({ create: vpsCreate as never });
      useConnection.setState({ api: { get: vi.fn(async () => ({})), forRuntime: () => ({ get: vi.fn(async () => ({})) }) } as never });
      vi.mocked(invoke).mockImplementation(async (channel: string) => (channel === "local-terminal:create" ? localResult : { value: null }) as never);
      const restore = () => {
        useShellSessions.setState({ create: realCreate });
        useConnection.setState({ api: null });
        useStudioTarget.setState({ selection: "all" });
        vi.mocked(invoke).mockImplementation(async () => ({ value: null }) as never);
      };
      return { vpsCreate, useStudioTarget, restore };
    }
    async function openNewSession() {
      const library = librarySidebar();
      fireEvent.click(library.getByRole("button", { name: /^New tab in / }));
      return within(await screen.findByRole("dialog", { name: "New session" }));
    }
    const localCalls = () => vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "local-terminal:create");

    // fid-harness 25.1 (t1jb ruling): the session + is L7.1's New… menu, and its New terminal opens the agent chooser
    // in place (useDesktopTerminalChooser, 859b2bb41e), with Electron's ⌘T on the plain Shell row. Faults: New terminal
    // starting a bare shell with no choice on Electron while Web offers it, or the chooser missing the Shell row.
    it("the session menu's New agent opens the chooser on This computer", async () => {
      const { restore, useStudioTarget } = await setup({ status: "ready", id: "t9" });
      vi.mocked(invoke).mockImplementation(async (channel: string) => (channel === "local-terminal:agents" ? { status: "unavailable" } : { value: null }) as never);
      try {
        useStudioTarget.setState({ selection: "local" });
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        const menu = await openNewSession();
        await act(async () => { fireEvent.click(menu.getByRole("button", { name: /New agent/ })); });
        const shell = within(await screen.findByRole("dialog", { name: "New agent" })).getByRole("button", { name: /^Shell/ });
        expect(shell).toHaveTextContent(/⌘T|Ctrl\+T/);
        expect(localCalls()).toHaveLength(0);
      } finally { restore(); }
    });

    it("All computers opens the chooser for the focused local terminal's computer", async () => {
      const { vpsCreate, restore, useStudioTarget } = await setup({ status: "ready", id: "t9" });
      vi.mocked(invoke).mockClear();
      try {
        useStudioTarget.setState({ selection: "all" });
        vi.stubGlobal("requestAnimationFrame", browserRequestFrame);
        useTabs.getState().openTab({ kind: "terminal", title: "zsh", sessionName: "local:t1" });
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        const menu = await openNewSession();
        await act(async () => { fireEvent.click(menu.getByRole("button", { name: /New agent/ })); });
        const shell = within(await screen.findByRole("dialog", { name: "New agent" })).getByRole("button", { name: /^Shell/ });
        expect(localCalls()).toHaveLength(0);
        await act(async () => { fireEvent.click(shell); });
        expect(localCalls().map(([, payload]) => payload)).toEqual([{ cols: 100, rows: 30 }]);
        expect(vpsCreate).not.toHaveBeenCalled();
        expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.sessionName).toBe("local:t9");
      } finally { restore(); }
    });

    it("This Mac selected: ⌘T starts a local login shell (no machine) and opens it, never on the VPS", async () => {
      const { vpsCreate, useStudioTarget, restore } = await setup({ status: "ready", id: "t9" });
      vi.mocked(invoke).mockClear();
      try {
        useStudioTarget.setState({ selection: "local" });
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        await act(async () => { runStudioShortcut("tabs.new"); });
        expect(localCalls().map(([, payload]) => payload)).toEqual([{ cols: 100, rows: 30 }]);
        expect(vpsCreate).not.toHaveBeenCalled();
        expect(useTabs.getState().tabs.find((t) => t.id === useTabs.getState().activeTabId)?.sessionName).toBe("local:t9");
      } finally { restore(); }
    });

    it("an SSH machine selected: the shell starts on that machine", async () => {
      const { useConnection } = await import("@desktop/renderer/src/stores/connection");
      const { vpsCreate, restore } = await setup({ status: "ready", id: "build-server/t3" });
      const original = vi.mocked(invoke).getMockImplementation()!;
      vi.mocked(invoke).mockClear();
      vi.mocked(invoke).mockImplementation(async (method, args) => method === "local-terminal:machines"
        ? { status: "ready", machines: [{ name: "build-server", target: "owner@build-server", state: "connected" }] } as never
        : original(method, args));
      const api = { get: vi.fn(async () => ({})), forRuntime: () => api, forSession: () => api };
      useConnection.setState({ api: api as never });
      try {
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        fireEvent.click(await sidebarScopes().findByRole("button", { name: "build-server", exact: true }));
        await act(async () => { fireEvent.click(librarySidebar().getByRole("button", { name: /^New terminal/ })); });
        expect(localCalls().map(([, payload]) => payload)).toEqual([{ cols: 100, rows: 30, machine: "build-server" }]);
        expect(vpsCreate).not.toHaveBeenCalled();
      } finally { restore(); }
    });

    it("the tab-bar New terminal keeps the SSH host's shell action", async () => {
      const { vpsCreate, restore, useStudioTarget } = await setup({ status: "ready", id: "build-server/t3" });
      vi.mocked(invoke).mockClear();
      try {
        useStudioTarget.setState({ selection: "ssh:build-server" });
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        const menu = await openNewSession();
        await act(async () => { fireEvent.click(menu.getByRole("button", { name: /New terminal/ })); });
        expect(localCalls().map(([, payload]) => payload)).toEqual([{ cols: 100, rows: 30, machine: "build-server" }]);
        expect(vpsCreate).not.toHaveBeenCalled();
        expect(screen.queryByRole("dialog", { name: "New agent" })).toBeNull();
      } finally { restore(); }
    });

    it("All computers: the active tab's computer decides (a This Mac tab → This Mac)", async () => {
      const { vpsCreate, restore } = await setup({ status: "ready", id: "t4" });
      vi.mocked(invoke).mockClear();
      try {
        useTabs.getState().openTab({ kind: "terminal", title: "zsh", sessionName: "local:t1" });
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        await act(async () => { runStudioShortcut("tabs.new"); });
        expect(localCalls()).toHaveLength(1);
        expect(vpsCreate).not.toHaveBeenCalled();
      } finally { restore(); }
    });

    it("All computers keeps the active SSH terminal's machine for the next terminal", async () => {
      const { vpsCreate, restore } = await setup({ status: "ready", id: "build-server/t4" });
      vi.mocked(invoke).mockClear();
      try {
        useTabs.getState().openTab({ kind: "terminal", title: "remote shell", sessionName: "local:build-server/t1" });
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        await act(async () => { runStudioShortcut("tabs.new"); });
        expect(localCalls().map(([, payload]) => payload)).toEqual([{ cols: 100, rows: 30, machine: "build-server" }]);
        expect(vpsCreate).not.toHaveBeenCalled();
        expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.sessionName).toBe("local:build-server/t4");
      } finally { restore(); }
    });

    // Integrator 115dfee5ae (sc-docs-focused-keys): a new terminal takes 1.5–3 s to start. Ctrl+1 pressed in that
    // time was undone when the terminal arrived, because opening it always took over the active tab.
    it("a tab the user switches to while a new terminal starts stays active; the terminal opens behind it", async () => {
      const { vpsCreate, restore } = await setup({ status: "ready", id: "t7" });
      let finish: (value: unknown) => void = () => undefined;
      vpsCreate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }) as never);
      try {
        const first = useTabs.getState().openTabInstance({ kind: "chat", title: "Chat", chatView: "draft", closable: true });
        useTabs.getState().openTab({ kind: "settings", title: "Settings" });
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        let pending: Promise<void> = Promise.resolve();
        act(() => { pending = openNewStudioTerminal(); });
        act(() => { activateStudioTab(first); });
        // UI review (86f09e597b nit): the late terminal must never be the active tab, not even for one store update,
        // or a subscriber (the shared pane-focus hook) could act on it.
        const activeSeen: Array<string | null> = [];
        const stop = useTabs.subscribe((state) => { activeSeen.push(state.activeTabId); });
        await act(async () => {
          finish({ name: "tws_0123:t7", subtitle: "shell 7", workspaceId: "tws_0123", tabId: "t7", revision: 1, workspaceRevision: 1, cwd: "~" });
          await pending;
        });
        stop();
        const terminal = useTabs.getState().tabs.find((t) => t.sessionName === "tws_0123:t7");
        expect(terminal).toBeDefined();
        expect(activeSeen).not.toContain(terminal!.id);
        expect(useTabs.getState().activeTabId).toBe(first);
      } finally { restore(); }
    });

    it("All computers with no This Mac tab: the Matrix computer", async () => {
      const { vpsCreate, restore } = await setup({ status: "ready", id: "t5" });
      vi.mocked(invoke).mockClear();
      try {
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        await act(async () => { runStudioShortcut("tabs.new"); });
        expect(vpsCreate).toHaveBeenCalledTimes(1);
        expect(localCalls()).toHaveLength(0);
      } finally { restore(); }
    });

    it("another Matrix computer selected: nothing starts on the wrong computer", async () => {
      const { vpsCreate, useStudioTarget, restore } = await setup({ status: "ready", id: "t6" });
      vi.mocked(invoke).mockClear();
      try {
        useStudioTarget.setState({ selection: "computer:other-slot" });
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        await act(async () => { runStudioShortcut("tabs.new"); });
        expect(vpsCreate).not.toHaveBeenCalled();
        expect(localCalls()).toHaveLength(0);
        expect(useTabs.getState().tabs).toHaveLength(0);
      } finally { restore(); }
    });

    it("starting a terminal in a Library computer uses that computer", async () => {
      const { vpsCreate, restore } = await setup({ status: "ready", id: "t8" });
      vi.mocked(invoke).mockClear();
      try {
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        fireEvent.click(await sidebarScopes().findByRole("button", { name: "This computer", exact: true }));
        await act(async () => { fireEvent.click(librarySidebar().getByRole("button", { name: /^New terminal/ })); });
        expect(localCalls()).toHaveLength(1);
        expect(vpsCreate).not.toHaveBeenCalled();
        fireEvent.click(await sidebarScopes().findByRole("button", { name: "Main computer", exact: true }));
        await act(async () => { fireEvent.click(librarySidebar().getByRole("button", { name: /^New terminal/ })); });
        expect(vpsCreate).toHaveBeenCalledTimes(1);
        expect(localCalls()).toHaveLength(1);
      } finally { restore(); }
    });

    it("New project puts the New folder form in the Library workspace and Cancel closes it", async () => {
      const { restore } = await setup({ status: "ready", id: "t9" });
      const before = vi.mocked(invoke).getMockImplementation()!;
      vi.mocked(invoke).mockImplementation(async (method, args) => {
        if (method === "studio:device-id") return { deviceId: "00000000-0000-4000-8000-000000000001" } as never;
        if (method === "studio:project-checkout-list") return { status: "ok", result: { projects: [] } } as never;
        return before(method, args);
      });
      try {
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        fireEvent.click(await sidebarScopes().findByRole("button", { name: "This computer", exact: true }));
        fireEvent.click(librarySidebar().getByRole("button", { name: "New project" }));
        const page = within(await screen.findByRole("region", { name: "New project" }));
        expect(page.getByRole("button", { name: "New folder" })).toHaveAttribute("aria-pressed", "true");
        expect(page.getByRole("combobox", { name: "Computer" })).toHaveTextContent("This computer");
        expect(page.getByRole("textbox", { name: "Location" })).toHaveValue("~");
        const space = page.getByRole("checkbox", { name: "Create a Space for this project" });
        expect(space).toBeChecked();
        expect(space).toBeDisabled();
        expect(page.getByRole("button", { name: "Add another computer" })).toBeDisabled();
        expect(screen.queryByRole("dialog", { name: "New project" })).toBeNull();
        fireEvent.click(page.getByRole("button", { name: "Cancel" }));
        expect(screen.queryByRole("region", { name: "New project" })).toBeNull();
        expect(screen.getByRole("heading", { name: "This computer" })).toBeVisible();
      } finally { restore(); }
    });

    it.each(["open", "leave", "unmount"] as const)("keeps a native checkout bound to its Library New Project page (%s)", async (action) => {
      const { restore } = await setup({ status: "ready", id: "t9" });
      const operator = vi.mocked(invoke);
      const before = operator.getMockImplementation()!;
      const ref = { projectId: "proj_library", checkoutId: "checkout_library", computerId: "local" };
      const path = "/home/fixture/projects/library";
      const result = Promise.withResolvers<unknown>();
      let accepted = false;
      operator.mockClear();
      operator.mockImplementation(async (method, args) => {
        if (method === "studio:device-id") return { deviceId: "00000000-0000-4000-8000-000000000001" } as never;
        if (method === "studio:project-checkout-list") return { status: "ok", result: { projects: [] } } as never;
        if (method === "studio:project-checkout-resolve") return result.promise as never;
        if (method === "studio:project-checkout-read") return { status: "ok", result: {
          projectId: ref.projectId, name: "Library checkout", homeComputerId: accepted ? "local" : null,
          homeState: accepted ? "ready" : "unset",
          checkouts: [{ ...ref, path, git: { branch: "main", ahead: 0, behind: 0, status: "clean" } }],
          targets: [{ computerId: "local", state: { status: "ready", checkouts: [ref] } }],
        } } as never;
        if (method === "studio:project-checkout-opened") {
          accepted = true;
          return { status: "ok", result: { projectId: ref.projectId, homeComputerId: "local" } } as never;
        }
        return before(method, args);
      });
      const root = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      try {
        fireEvent.click(await sidebarScopes().findByRole("button", { name: "This computer", exact: true }));
        fireEvent.click(librarySidebar().getByRole("button", { name: "New project" }));
        const page = within(await screen.findByRole("region", { name: "New project" }));
        fireEvent.click(page.getByRole("button", { name: "Existing folder" }));
        fireEvent.change(page.getByRole("textbox", { name: "Project name" }), { target: { value: "Library checkout" } });
        fireEvent.change(page.getByRole("textbox", { name: "Project folder" }), { target: { value: "~/projects/library" } });
        fireEvent.click(page.getByRole("button", { name: "Open project" }));
        await waitFor(() => expect(operator).toHaveBeenCalledWith("studio:project-checkout-resolve", { computerId: "local", path: "projects/library" }));

        if (action === "leave") fireEvent.click(librarySidebar().getByRole("button", { name: /^All sessions/ }));
        if (action === "unmount") root.unmount();
        await act(async () => { result.resolve({ status: "ok", result: { ...ref, path } }); });

        if (action === "open") {
          expect(await screen.findByRole("heading", { name: "Library checkout" })).toBeVisible();
          await waitFor(() => expect(operator).toHaveBeenCalledWith("studio:project-checkout-opened", ref));
        } else {
          expect(screen.queryByRole("region", { name: "New project" })).toBeNull();
          expect(operator).not.toHaveBeenCalledWith("studio:project-checkout-read", expect.anything());
          expect(operator).not.toHaveBeenCalledWith("studio:project-checkout-opened", expect.anything());
        }
      } finally { root.unmount(); restore(); }
    });

    it("a This Mac start that fails stays on This Mac: no VPS fallback, no tab", async () => {
      const { vpsCreate, useStudioTarget, restore } = await setup({ status: "unavailable" });
      vi.mocked(invoke).mockClear();
      try {
        useStudioTarget.setState({ selection: "local" });
        render(<DesktopStudioRoot onViewChange={vi.fn()} />);
        await act(async () => { runStudioShortcut("tabs.new"); });
        expect(localCalls()).toHaveLength(1);
        expect(vpsCreate).not.toHaveBeenCalled();
        expect(useTabs.getState().tabs).toHaveLength(0);
      } finally { restore(); }
    });
  });

  it("New terminal falls back to the Terminals tab, with its error states, when no session can be created", async () => {
    const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const realCreate = useShellSessions.getState().create;
    useShellSessions.setState({ create: vi.fn(async () => null) as never });
    useConnection.setState({ api: { get: vi.fn(async () => ({})), forRuntime: () => ({ get: vi.fn(async () => ({})) }) } as never });
    try {
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      await act(async () => { fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: /^New terminal$/ })); });
      expect(useTabs.getState().tabs.map((t) => t.kind)).toEqual(["terminals"]);
    } finally {
      useShellSessions.setState({ create: realCreate });
      useConnection.setState({ api: null });
    }
  });

  // Fault: the sidebar never marked the row for what is on screen (selectedKey was always null).
  it("the sidebar marks the active agent's terminal row as selected", async () => {
    const { useTerminalAgentEvents } = await import("@desktop/renderer/src/stores/terminal-agent-events");
    const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const { reduceTerminalEvents, EMPTY_TERMINAL_EVENTS_STATE } = await import("@matrix-os/ui/terminal-agents");
    const previousEvents = useTerminalAgentEvents.getState();
    const previousSessions = useShellSessions.getState().sessions;
    const previousConnection = useConnection.getState();
    const ref = { workspaceId: `tws_${"c".repeat(32)}`, tabId: `tt_${"1".repeat(32)}` };
    const incarnation = `ti_${"2".repeat(32)}`;
    const name = `${ref.workspaceId}:${ref.tabId}`;
    useConnection.setState({ status: "signed-in", runtimeSlot: "primary" });
    useShellSessions.setState({ sessions: [{ ...ref, name, subtitle: "api", incarnation, revision: 1, workspaceRevision: 1 }] });
    const events = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [{
      ref, name: "api", cwd: "api", state: "live", sidebar: {
        incarnation, workspaceTab: { ...ref, tabName: "api" }, foreground: { name: "codex" },
      },
    }] });
    useTerminalAgentEvents.setState({ ...events, runtimeSlot: "primary" });
    useTabs.getState().openTab({ kind: "terminal", title: "api", sessionName: name });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      librarySessions();
      expect(librarySessions().getByRole("button", { name: /^api/ })).toHaveAttribute("aria-current", "true");
    } finally {
      view.unmount();
      useTerminalAgentEvents.setState(previousEvents);
      useShellSessions.setState({ sessions: previousSessions });
      useConnection.setState(previousConnection);
    }
  });

  it("marks the exact V1 SSH row when the same bare terminal ID exists locally", async () => {
    const native = (id: string, title: string) => ({
      id, title, terminalName: title, status: "idle", statusAt: null, turn: 0, seenTurn: null, finished: false, foreground: { name: "codex", agent: "codex" },
    });
    const restoreInvoke = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (method, args) => {
      if (method === "local-terminal:watch") return { status: "ready", terminals: [native("t7", "Local agent"), native("ci/t7", "SSH agent")] } as never;
      if (method === "local-terminal:machines") return { status: "ready", machines: [{ name: "ci", target: "owner@ci", state: "connected" }] } as never;
      return restoreInvoke(method, args);
    });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      librarySessions();
      const row = await librarySessions().findByRole("button", { name: /^SSH agent/ });
      fireEvent.click(row);
      expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.sessionName).toBe("local:ci/t7");
      expect(librarySessions().getByRole("button", { name: /^SSH agent/ })).toHaveAttribute("aria-current", "true");
      expect(librarySessions().getByRole("button", { name: /^Local agent/ })).not.toHaveAttribute("aria-current");
    } finally { view.unmount(); vi.mocked(invoke).mockImplementation(restoreInvoke); }
  });

  it("keeps plain native shells reachable through Library Space tabs and scoped session keys", async () => {
    const { useStudioMainTerminal } = await import("@desktop/renderer/src/features/studio/studio-main-terminal");
    const previousMain = useStudioMainTerminal.getState();
    const platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
    const restoreInvoke = vi.mocked(invoke).getMockImplementation()!;
    const invocationStart = vi.mocked(invoke).mock.calls.length;
    const make = (id: string, title: string, foreground?: { name: string; agent?: string }) => ({
      id, title, terminalName: title, foreground, agent: "codex", status: "idle", statusAt: null, turn: 0,
      seenTurn: null, finished: false, createdAtMs: 1712345678900,
      space: { id: "ws_release", name: "Release Ops" }, tab: { id: `tab_${id.split("/").at(-1)}`, name: title },
    });
    const inventory = [
      make("t7", "Mac shell", { name: "zsh" }),
      make("ci/t7", "Deploy shell", { name: "bash" }),
      make("ci/t8", "Review agent", { name: "codex", agent: "codex" }),
      make("ci/t9", "Legacy label"),
      make("ci/t10", "Unknown foreground", { name: "vim" }),
    ];
    vi.mocked(invoke).mockImplementation(async (method, args) => {
      if (method === "local-terminal:watch") return { status: "ready", terminals: inventory } as never;
      if (method === "local-terminal:machines") return { status: "ready", machines: [{ name: "ci", target: "owner@ci", state: "connected" }] } as never;
      return restoreInvoke(method, args);
    });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      const scopes = sidebarScopes();
      await scopes.findByRole("button", { name: "ci", exact: true });
      const space = (await scopes.findAllByRole("button", { name: "Release Ops", exact: true }))
        .find(button => button.getAttribute("aria-description") === "ci")!;
      fireEvent.click(space);
      const overview = () => within(screen.getByRole("main"));
      const shell = overview().getByTitle("Deploy shell");
      expect(overview().queryByRole("button", { name: /^Mac shell/ })).toBeNull();
      fireEvent.click(shell);
      expect(useTabs.getState().tabs.find(tab => tab.id === useTabs.getState().activeTabId)?.sessionName).toBe("local:ci/t7");
      fireEvent.click(librarySidebar().getByRole("button", { name: "Tabs · Release Ops" }));
      fireEvent.click(overview().getByTitle("Review agent"));
      expect(useTabs.getState().tabs.find(tab => tab.id === useTabs.getState().activeTabId)?.sessionName).toBe("local:ci/t8");
      const strip = within(librarySidebar().getByRole("tablist", { name: "Session tabs" }));
      expect(strip.getByRole("tab", { name: "Deploy shell" })).toBeInTheDocument();
      expect(strip.queryByRole("tab", { name: "Mac shell" })).toBeNull();
      fireEvent.keyDown(window, { code: "Digit1", key: "1", altKey: true });
      expect(useTabs.getState().tabs.find(tab => tab.id === useTabs.getState().activeTabId)?.sessionName).toBe("local:ci/t7");
      expect(useTabs.getState().tabs.filter((tab) => tab.sessionName === "local:ci/t7")).toHaveLength(1);
      expect(vi.mocked(invoke).mock.calls.slice(invocationStart).some(([channel]) => channel === "local-terminal:create")).toBe(false);
    } finally {
      view.unmount();
      useStudioMainTerminal.setState(previousMain);
      vi.mocked(invoke).mockImplementation(restoreInvoke);
      platform.mockRestore();
    }
  });

  it("uses the visible All scope for New terminal after leaving and returning to V1", async () => {
    const { default: DesktopViewHost } = await import("@desktop/renderer/src/features/studio/DesktopViewHost");
    const { useDesktopStudioGate } = await import("@desktop/renderer/src/features/studio/use-desktop-studio-flags");
    const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previous = useConnection.getState();
    const oldCreate = useShellSessions.getState().create;
    const hosted = vi.fn(async () => ({ name: "main:t99", subtitle: "New hosted tab" }));
    const restoreInvoke = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (method, args) => {
      if (method === "local-terminal:machines") return { status: "ready", machines: [{ name: "ci", target: "owner@ci", state: "connected" }] } as never;
      if (method === "local-terminal:create") return { status: "ready", id: "ci/t99" } as never;
      return restoreInvoke(method, args);
    });
    const get = vi.fn(async () => ({}));
    const api = { baseUrl: "https://fixture.invalid", get, forRuntime: () => api, forSession: () => api };
    useConnection.setState({ status: "signed-in", userId: "owner_scoped_new_fixture", authGeneration: 7, api: api as never });
    useShellSessions.setState({ create: hosted as never });
    useStudioShell.setState({ active: false, hydrated: true });
    useDesktopStudioGate.setState({ shell: true });
    const view = render(<DesktopViewHost overlayOpen={false} />);
    try {
      fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
      fireEvent.click(await sidebarScopes().findByRole("button", { name: "ci", exact: true }));
      act(() => useStudioShell.getState().setView("desktop"));
      expect(screen.queryByRole("region", { name: "Sidebar scopes" })).toBeNull();
      fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
      expect(sidebarScopes().getByRole("button", { name: "All computers", exact: true })).toHaveAttribute("aria-current", "page");
      await act(async () => { runStudioShortcut("tabs.new"); });
      expect(invoke).not.toHaveBeenCalledWith("local-terminal:create", expect.objectContaining({ machine: "ci" }));
      expect(hosted).toHaveBeenCalledTimes(1);
    } finally { view.unmount(); useConnection.setState(previous); useShellSessions.setState({ create: oldCreate }); vi.mocked(invoke).mockImplementation(restoreInvoke); }
  });

  it("opens a Space preview immediately and keeps the owner pin independent", async () => {
    const { registerStudioBuiltins } = await import("@matrix-os/ui/studio");
    const { bindDesktopStudioHost } = await import("@desktop/renderer/src/features/studio/desktop-studio-host");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previous = useConnection.getState();
    const id = "fe34e9de-c642-4d97-a30b-12075d85f104";
    const name = "V1 owner release Space";
    const record = { id, name, revision: 1, color: null,
      placement: { kind: "computer", computer: { kind: "runtime", runtimeSlot: "primary" } }, linkedProject: null,
      pinned: false, source: { kind: "created" }, updatedAt: new Date().toISOString() };
    const post = vi.fn(async (path: string, _input?: unknown, _options?: unknown) => {
      if (path === "/api/v1/studio.spaces.list") return { ok: true, result: { spaces: [record] } };
      if (path === "/api/v1/studio.spaces.members") return { ok: true, result: { memberships: [] } };
      if (path === "/api/v1/studio.spaces.update") return { ok: true, result: { ...record, pinned: true, revision: 2 } };
      return { ok: false };
    });
    const get = vi.fn(async () => ({}));
    const api = { baseUrl: "https://platform.example", get, post, forRuntime: () => ({ get, post }), forSession: () => ({ get, post }) };
    registerStudioBuiltins();
    const unbind = bindDesktopStudioHost();
    useConnection.setState({ status: "signed-in", userId: "owner", authGeneration: 7, runtimeSlot: "primary", platformHost: api.baseUrl, api: api as never });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      const scopes = within(screen.getByRole("region", { name: "Sidebar scopes" }));
      const row = await scopes.findByRole("button", { name, exact: true });
      fireEvent.click(row);
      expect(row).toHaveAttribute("aria-current", "page");
      const tabs = within(screen.getByRole("tablist", { name: "Open places" }));
      const preview = tabs.getByRole("tab", { name: `Space · ${name}` });
      expect(preview).toHaveAccessibleDescription(/Preview/);
      expect(screen.getByRole("heading", { name, level: 1 })).toBeVisible();
      fireEvent.contextMenu(row);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Pin Space", exact: true }));
      await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/studio.spaces.update", { id, baseRevision: 1, pinned: true }, expect.anything()));
      expect(post.mock.calls.some(([path]) => path === "/api/v1/studio.ui.patch")).toBe(false);
      fireEvent.click(preview);
      expect(preview).not.toHaveAccessibleDescription(/Preview/);
      fireEvent.contextMenu(scopes.getByRole("button", { name, exact: true }));
      expect(await screen.findByRole("menuitem", { name: "Unpin Space", exact: true })).toBeVisible();
    } finally { view.unmount(); unbind(); useConnection.setState(previous); }
  });

  it.each(["local", "ssh", "hosted"] as const)("shows linked Space folder actions only for the current hosted runtime (%s)", async (target) => {
    const { registerStudioBuiltins, studioScopeToken } = await import("@matrix-os/ui/studio");
    const { bindDesktopStudioHost } = await import("@desktop/renderer/src/features/studio/desktop-studio-host");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const previous = useConnection.getState();
    const previousInvoke = vi.mocked(invoke).getMockImplementation()!;
    const deviceId = "a292d9bf-0963-4803-9520-c1946df6ec64";
    const id = "3ca47c83-b717-440e-ad18-8b26a66b92c8";
    const computer = target === "hosted" ? { kind: "runtime", runtimeSlot: "primary" }
      : { kind: "native", deviceId, sshHost: target === "ssh" ? "fixture-ci" : null };
    const path = target === "hosted" ? "work/linked-repo" : "/srv/work/linked-repo";
    const name = "Linked release Space";
    const record = { id, name, revision: 1, color: null, placement: { kind: "all" },
      linkedProject: { folder: { computer, path } }, pinned: true, source: { kind: "created" }, updatedAt: new Date().toISOString() };
    const post = vi.fn(async (request: string) => {
      if (request === "/api/v1/studio.spaces.list") return { ok: true, result: { spaces: [record] } };
      if (request === "/api/v1/studio.spaces.members") return { ok: true, result: { memberships: [] } };
      return { ok: false };
    });
    const get = vi.fn(async () => ({}));
    const api = { baseUrl: "https://platform.example", get, post, forRuntime: () => ({ get, post }), forSession: () => ({ get, post }) };
    vi.mocked(invoke).mockImplementation(async (method) => {
      if (method === "studio:device-id") return { deviceId } as never;
      if (method === "local-terminal:watch") return { status: "ready", terminals: [] } as never;
      if (method === "local-terminal:machines") return { status: "ready", machines: [
        { name: "fixture-ci", target: "operator@fixture.invalid", state: "connected", temporary: false },
      ] } as never;
      return previousInvoke(method);
    });
    registerStudioBuiltins();
    const unbind = bindDesktopStudioHost();
    useConnection.setState({ status: "signed-in", userId: "owner", authGeneration: 7, runtimeSlot: "primary", platformHost: api.baseUrl, api: api as never });
    useTabs.getState().openTab({ kind: "studio", title: name, studioRef: {
      kind: "builtin", computerId: "local", path: "__space__", params: { space: studioScopeToken(`user:${id}`) },
    } });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      const heading = await screen.findByRole("heading", { name, level: 1 });
      const page = within(heading.closest(".st-scope-page")!);
      expect(page.getAllByText("linked-repo").length).toBeGreaterThan(0);
      if (target === "hosted") {
        expect(page.getByRole("button", { name: "New terminal", exact: true })).toBeVisible();
        fireEvent.click(page.getByRole("button", { name: "Open project linked-repo" }));
        expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.studioRef).toMatchObject({
          kind: "builtin", computerId: "computer:primary", params: { path },
        });
      } else {
        expect(page.queryByRole("button", { name: "Open project linked-repo" })).toBeNull();
        expect(page.queryByRole("button", { name: "New terminal", exact: true })).toBeNull();
      }
    } finally { view.unmount(); unbind(); useConnection.setState(previous); vi.mocked(invoke).mockImplementation(previousInvoke); }
  });

  it("a closed Chat tab that is reopened shows in the strip again", () => {
    useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false });
    useTabs.getState().openTab({ kind: "notes", title: "Notes" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const chat = useTabs.getState().tabs.find((t) => t.kind === "work")!;
    act(() => { useTabs.getState().focusTab(chat.id); });
    fireEvent.click(librarySidebar().getByRole("button", { name: "Close Chat" }));
    expect(screen.queryByRole("tab", { name: "Chat", exact: true })).toBeNull();
    expect(screen.getByRole("tab", { name: "Notes", exact: true })).toBeInTheDocument();
    act(() => { useTabs.getState().focusTab(chat.id); });
    expect(screen.getByRole("tab", { name: "Chat", exact: true })).toHaveAttribute("aria-selected", "true");
  });

  // Fault: a tab hidden by ⌘W in Studio and reopened while in Desktop stays active but invisible in Studio.
  it("a hidden tab reopened while Studio was away shows when Studio comes back", () => {
    useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false });
    useTabs.getState().openTab({ kind: "notes", title: "Notes" });
    const first = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const chat = useTabs.getState().tabs.find((t) => t.kind === "work")!;
    act(() => { useTabs.getState().focusTab(chat.id); runStudioShortcut("tabs.close"); });
    first.unmount();
    act(() => { useTabs.getState().focusTab(chat.id); });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("Chat");
  });

  it("closing the last (non-closable) tab shows Nothing open and it stays closed", () => {
    useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    act(() => { runStudioShortcut("tabs.close"); });
    expect(librarySidebar().queryByRole("tab", { name: "Chat", exact: true })).toBeNull();
    expect(librarySidebar().getByRole("button", { name: /^New chat/ })).toBeEnabled();
  });

  it("Ctrl+Tab cycles the visible Studio tabs, including newly opened ones", () => {
    useTabs.getState().openTab({ kind: "terminal", title: "a", sessionName: "a" });
    useTabs.getState().openTab({ kind: "terminal", title: "b", sessionName: "b" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    act(() => { runStudioShortcut("app.next"); });
    expect(useTabs.getState().tabs.find((t) => t.id === useTabs.getState().activeTabId)?.title).toBe("a");
  });

  it("dragging onto a later visible tab moves past hidden ones", async () => {
    useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false });
    useTabs.getState().openTab({ kind: "terminal", title: "A", sessionName: "a" });
    useTabs.getState().openTab({ kind: "terminal", title: "B", sessionName: "b" });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const chat = useTabs.getState().tabs.find((t) => t.kind === "work")!;
    act(() => { useTabs.getState().focusTab(chat.id); });
    fireEvent.click(librarySidebar().getByRole("button", { name: "Close Chat" }));
    const tabs = within(screen.getByRole("tablist", { name: "Session tabs" }));
    const buttons = tabs.getAllByRole("tab");
    const [a, b] = [buttons[0]!.parentElement!, buttons[1]!.parentElement!];
    fireEvent.dragStart(a, { dataTransfer: { effectAllowed: "", setData: vi.fn() } });
    fireEvent.drop(b);
    expect(tabs.getAllByRole("tab").map(tab => tab.getAttribute("aria-label"))).toEqual(["B", "A"]);
  });

  // Fault: the sidebar read shell sessions without the live agent facts, so an agent that needs help looked idle.
  // Slice 1c (Figma 97.9). Fault: the sidebar Inbox row missing its needs-you count, not opening an Inbox studio tab,
  // the tab not getting the host's sources (it would say "Open Studio…"), or an Inbox row not opening its terminal tab.
  it("the Library status counts work that needs you and the rail opens Inbox and its terminal", async () => {
    const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
    const { useTerminalAgentEvents } = await import("@desktop/renderer/src/stores/terminal-agent-events");
    const { bindDesktopStudioHost } = await import("@desktop/renderer/src/features/studio/desktop-studio-host");
    (await import("@matrix-os/ui/studio")).registerStudioBuiltins();
    const unbind = bindDesktopStudioHost();
    try {
      useShellSessions.setState({ sessions: [{ name: "main:t1", subtitle: "api", workspaceId: "main", tabId: "t1", revision: 1, workspaceRevision: 1 }] as never });
      useTerminalAgentEvents.setState({ tabs: { "main:t1": { state: "live", agentStatus: "blocked" } } as never });
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      expect(screen.getByRole("button", { name: "1 need you" })).toBeVisible();
      await openInboxFromRail();
      const inboxTab = useTabs.getState().tabs.find((tab) => tab.kind === "studio");
      expect(inboxTab?.studioRef).toEqual({ kind: "builtin", computerId: "local", path: "__inbox__" });
      expect(useTabs.getState().activeTabId).toBe(inboxTab?.id);
      expect(studioRail().getByRole("button", { name: /^(Inbox|More)$/ })).toHaveAttribute("aria-current", "page");
      expect(screen.getByRole("heading", { level: 1, name: "Inbox" })).toBeInTheDocument();
      fireEvent.click(within(screen.getByRole("listitem", { name: /^api/ })).getByRole("button", { name: "Open" }));
      expect(useTabs.getState().tabs.find((tab) => tab.kind === "terminal")?.sessionName).toBe("main:t1");
    } finally {
      unbind();
      useTerminalAgentEvents.setState({ tabs: {} } as never);
      useShellSessions.setState({ sessions: [] } as never);
    }
  });

  // WS-3 react-doctor. Fault: a fresh Inbox or scope page host object on every Studio render (typing in the sidebar
  // search) re-renders every Inbox and scope page consumer and restarts what they key on the host.
  it("keeps the Inbox and scope page host objects stable across an unrelated Studio render", async () => {
    const { bindDesktopStudioHost } = await import("@desktop/renderer/src/features/studio/desktop-studio-host");
    (await import("@matrix-os/ui/studio")).registerStudioBuiltins();
    const unbind = bindDesktopStudioHost();
    try {
      const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      await openInboxFromRail();
      const before = { inbox: hostProbe.inbox.at(-1), scope: hostProbe.scope.at(-1) };
      hostProbe.inbox.length = 0;
      hostProbe.scope.length = 0;
      view.rerender(<DesktopStudioRoot onViewChange={vi.fn()} overlayOpen />);
      expect(hostProbe.inbox.length).toBeGreaterThan(0);
      expect(before.inbox).toBeTruthy();
      expect(hostProbe.inbox.every((host) => host === before.inbox)).toBe(true);
      expect(hostProbe.scope.every((host) => host === before.scope)).toBe(true);
      // Scope page rows get the Inbox's row actions from the same adapters (ENG-756).
      expect((before.scope as { rowActions?: unknown } | null)?.rowActions).toBe(before.inbox);
    } finally {
      unbind();
    }
  });

  // Slice 5 (Figma 97.3, 97.5). Fault: the sidebar's ↗ hidden or dead on Electron, the scope tab opened but not shown,
  // the page not getting the host's sources (it would say "Open this … in Studio"), a page row not opening its terminal
  // tab, or a project ↗ with no known folder shown as a dead button.
  it("opens a Library computer overview and keeps a folderless Project place selectable", async () => {
    const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
    const { useBoard } = await import("@desktop/renderer/src/stores/board");
    const { bindDesktopStudioHost } = await import("@desktop/renderer/src/features/studio/desktop-studio-host");
    (await import("@matrix-os/ui/studio")).registerStudioBuiltins();
    const unbind = bindDesktopStudioHost();
    const projectsBefore = useBoard.getState().projects;
    try {
      useBoard.setState({ projects: [{ id: "p1", slug: "kiki", name: "kiki" }] } as never);
      useShellSessions.setState({ sessions: [{ name: "main:t1", subtitle: "api", workspaceId: "main", tabId: "t1", revision: 1, workspaceRevision: 1, projectId: "kiki" }] as never });
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      const projects = within(sidebarScopes().getByRole("region", { name: "Projects" }));
      const project = projects.getByRole("button", { name: "kiki", exact: true });
      fireEvent.click(project);
      expect(project).toHaveAttribute("aria-current", "page");
      expect(projects.queryByRole("button", { name: "Open kiki in tab" })).toBeNull();
      expect(useTabs.getState().tabs).toHaveLength(0);

      fireEvent.click(sidebarScopes().getByRole("button", { name: "Main computer", exact: true }));
      expect(screen.getByRole("heading", { level: 1, name: "Main computer" })).toBeVisible();
      const overview = within(screen.getByRole("main"));
      const target = overview.queryByRole("button", { name: /^api/ }) ?? await librarySessions().findByRole("button", { name: /^api/ });
      fireEvent.click(target);
      expect(useTabs.getState().tabs.find(tab => tab.id === useTabs.getState().activeTabId)?.sessionName).toBe("main:t1");
    } finally {
      unbind();
      useShellSessions.setState({ sessions: [] } as never);
      useBoard.setState({ projects: projectsBefore } as never);
    }
  });

  // Figma 97.6. Fault: a Status lens shelf header with no ↗ on Electron, the queue tab opened but not shown, or the page
  // not getting the host's Inbox sources (it would say "Open this queue in Studio").
  it("the registered Idle queue still reads the Electron sidebar sources", async () => {
    const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
    const { bindDesktopStudioHost } = await import("@desktop/renderer/src/features/studio/desktop-studio-host");
    const { registerStudioBuiltins, openStudioQueuePage } = await import("@matrix-os/ui/studio");
    registerStudioBuiltins();
    const unbind = bindDesktopStudioHost();
    try {
      useShellSessions.setState({ sessions: [{ name: "main:t1", subtitle: "api", workspaceId: "main", tabId: "t1", revision: 1, workspaceRevision: 1 }] as never });
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      const shelfName = "Idle";
      act(() => openStudioQueuePage("idle"));
      const queueTab = useTabs.getState().tabs.find((tab) => tab.kind === "studio" && tab.studioRef?.kind === "builtin" && tab.studioRef.path === "__queue__");
      expect(queueTab?.title).toBe(shelfName);
      expect(useTabs.getState().activeTabId).toBe(queueTab?.id);
      expect(screen.getByRole("heading", { level: 1, name: shelfName })).toBeInTheDocument();
      expect(within(screen.getByRole("list", { name: shelfName })).getByRole("listitem", { name: /^api/ })).toBeInTheDocument();
    } finally {
      unbind();
      useShellSessions.setState({ sessions: [] } as never);
    }
  });

  // Figma 99.1 (fid-team). Fault: openFolderPage not reaching Electron's host, or the folder tab not getting the host's
  // StudioFolderPageContext (it would say "Open this folder in Studio").
  it("openFolderPage opens a folder tab that renders the folder page from Electron's host", async () => {
    const { bindDesktopStudioHost } = await import("@desktop/renderer/src/features/studio/desktop-studio-host");
    const { openFolderPage, registerStudioBuiltins } = await import("@matrix-os/ui/studio");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    registerStudioBuiltins();
    const unbind = bindDesktopStudioHost();
    // A connected current computer (no offline card), whose gateway answers WS-4's folder metadata.
    useConnection.setState({ api: { forRuntime: () => ({ get: vi.fn(async () => ({ hasMetadata: false, tabs: ["files"] })) }) } as never });
    try {
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      act(() => { openFolderPage({ computerId: "computer:primary", path: "code/kiki-tools" }); });
      const folderTab = useTabs.getState().tabs.find((tab) => tab.kind === "studio");
      expect(folderTab?.studioRef).toEqual({ kind: "builtin", computerId: "computer:primary", path: "__folder__", params: { path: "code/kiki-tools" } });
      expect(await screen.findByRole("heading", { level: 1, name: "kiki-tools" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Open this folder in Studio" })).toBeNull();
    } finally {
      unbind();
      useConnection.setState({ api: null });
    }
  });

  // ui-review (569a1f8c41). Fault: a folder page tab leaves the sidebar with nothing selected, because Electron's
  // selectedKey only knew terminal tabs; the project group whose root the page shows must read as selected.
  it("keeps V1 Project selection independent of the currently open Folder page", async () => {
    const { bindDesktopStudioHost } = await import("@desktop/renderer/src/features/studio/desktop-studio-host");
    const { openFolderPage, registerStudioBuiltins } = await import("@matrix-os/ui/studio");
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const { useBoard } = await import("@desktop/renderer/src/stores/board");
    const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
    registerStudioBuiltins();
    const unbind = bindDesktopStudioHost();
    const projectsBefore = useBoard.getState().projects;
    useConnection.setState({ api: { forRuntime: () => ({ get: vi.fn(async () => ({ hasMetadata: false, tabs: ["files"] })) }) } as never });
    try {
      useBoard.setState({ projects: [{ id: "p1", slug: "kiki", name: "kiki", localPath: "code/kiki" }] } as never);
      useShellSessions.setState({ sessions: [{ name: "main:t1", subtitle: "api", workspaceId: "main", tabId: "t1", revision: 1, workspaceRevision: 1, projectId: "kiki" }] as never });
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      const projects = within(sidebarScopes().getByRole("region", { name: "Projects" }));
      const project = projects.getByRole("button", { name: "kiki", exact: true });
      expect(project).not.toHaveAttribute("aria-current");
      fireEvent.click(project);
      expect(project).toHaveAttribute("aria-current", "page");
      act(() => { openFolderPage({ computerId: "computer:primary", path: "code/kiki" }); });
      expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.studioRef).toMatchObject({ path: "__folder__", params: { path: "code/kiki" } });
      act(() => { openFolderPage({ computerId: "computer:primary", path: "code/other" }); });
      expect(project).toHaveAttribute("aria-current", "page");
      expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.studioRef).toMatchObject({ path: "__folder__", params: { path: "code/other" } });
    } finally {
      unbind();
      useConnection.setState({ api: null });
      useShellSessions.setState({ sessions: [] } as never);
      useBoard.setState({ projects: projectsBefore } as never);
    }
  });

  // Attention shelves (ENG-756). Fault: the host not reading studio.attention.counts for the signed-in account, no
  // "Archive N" row, or the row not opening the Inbox on its Archive tab.
  it("signed-in Inbox shows the owner Archive count and opens its history", async () => {
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const { bindDesktopStudioHost } = await import("@desktop/renderer/src/features/studio/desktop-studio-host");
    (await import("@matrix-os/ui/studio")).registerStudioBuiltins();
    const unbind = bindDesktopStudioHost();
    const previous = useConnection.getState();
    const post = vi.fn(async (path: string) => {
      if (path === "/api/v1/studio.attention.counts") return { ok: true, result: { archived: {}, archivedTotal: 4, snoozedTotal: 0 } };
      if (path === "/api/v1/studio.attention.list") return { ok: true, result: { states: [], nextCursor: null } };
      return { ok: false };
    });
    try {
      useConnection.setState({ userId: "user_attention", api: { post, forRuntime: () => ({ post, get: vi.fn(async () => ({})) }), get: vi.fn(async () => ({})), delete: vi.fn(async () => ({})) } as never });
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      await openInboxFromRail();
      const archive = await within(screen.getByRole("tablist", { name: "Inbox" })).findByRole("tab", { name: /^Archive/ });
      expect(archive).toHaveTextContent("4");
      fireEvent.click(archive);
      const inboxTab = useTabs.getState().tabs.find((tab) => tab.kind === "studio");
      expect(inboxTab?.studioRef).toEqual({ kind: "builtin", computerId: "local", path: "__inbox__" });
      expect(archive).toHaveAttribute("aria-selected", "true");
      expect(screen.getByText(/Done settles on its own: when you open it, when its PR merges, or after 7 idle days/)).toBeInTheDocument();
    } finally {
      unbind();
      useConnection.setState({ userId: previous.userId, api: previous.api });
    }
  });

  it("the sidebar shows live agent status from terminal agent events", async () => {
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
    const { useTerminalAgentEvents } = await import("@desktop/renderer/src/stores/terminal-agent-events");
    const { reduceTerminalEvents, EMPTY_TERMINAL_EVENTS_STATE } = await import("@matrix-os/ui/terminal-agents");
    const previousEvents = useTerminalAgentEvents.getState();
    const previousSessions = useShellSessions.getState().sessions;
    const previousConnection = useConnection.getState();
    const ref = { workspaceId: `tws_${"c".repeat(32)}`, tabId: `tt_${"1".repeat(32)}` };
    const incarnation = `ti_${"2".repeat(32)}`;
    useConnection.setState({ status: "signed-in", runtimeSlot: "primary" });
    useShellSessions.setState({ sessions: [{ ...ref, name: `${ref.workspaceId}:${ref.tabId}`, subtitle: "api", incarnation, revision: 1, workspaceRevision: 1 }] });
    const snapshot = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [{
      ref, name: "api", cwd: "api", state: "live", agentStatus: "blocked", sidebar: {
        incarnation, workspaceTab: { ...ref, tabName: "api" }, foreground: { name: "codex" },
      },
    }] });
    useTerminalAgentEvents.setState({ ...snapshot, runtimeSlot: "primary" });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      librarySessions();
      expect(librarySessions().getByRole("button", { name: /api.*Needs you/ })).not.toHaveAttribute("aria-current");
    } finally {
      view.unmount();
      useTerminalAgentEvents.setState(previousEvents);
      useShellSessions.setState({ sessions: previousSessions });
      useConnection.setState(previousConnection);
    }
  });

  it("uses hosted sidebar facts only for the current runtime and exact terminal incarnation", async () => {
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const { useShellSessions } = await import("@desktop/renderer/src/stores/shell-sessions");
    const { useTerminalAgentEvents } = await import("@desktop/renderer/src/stores/terminal-agent-events");
    const { EMPTY_TERMINAL_EVENTS_STATE, reduceTerminalEvents } = await import("@matrix-os/ui/terminal-agents");
    const previousConnection = useConnection.getState();
    const previousEvents = useTerminalAgentEvents.getState();
    const previousSessions = useShellSessions.getState().sessions;
    const ref = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
    const name = `${ref.workspaceId}:${ref.tabId}`;
    const incarnation = `ti_${"c".repeat(32)}`;
    const session = { ...ref, name, incarnation, revision: 1, workspaceRevision: 1, cwd: "projects/current", agent: "claude" as const };
    const childRef = { ...ref, tabId: `tt_${"e".repeat(32)}` };
    const child = { ...session, ...childRef, name: `${ref.workspaceId}:${childRef.tabId}`, incarnation: `ti_${"f".repeat(32)}`, cwd: "projects/worker" };
    const verified = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, {
      type: "snapshot", seq: 1, tabs: [{
        ref, name: "Legacy prompt", cwd: session.cwd, state: "live", sidebar: {
          incarnation, workspaceTab: { ...ref, workspaceName: "Hosted workspace", tabName: "Verified terminal" },
          foreground: { name: "codex", agent: "codex" },
        },
      }, {
        ref: childRef, name: "Worker prompt", cwd: child.cwd, state: "live", sidebar: {
          incarnation: child.incarnation, workspaceTab: { ...childRef, workspaceName: "Hosted workspace" },
          agentSessionTitle: "Check tests", foreground: { name: "claude", agent: "claude" }, parent: { key: name, incarnation },
        },
      }],
    });
    expect(verified.tabs[name]?.sidebar?.incarnation).toBe(incarnation);

    useConnection.setState({ status: "signed-in", runtimeSlot: "owned-7" });
    useShellSessions.setState({ sessions: [session, child] });
    useTerminalAgentEvents.setState({ ...verified, runtimeSlot: "primary" });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const mark = (pattern: RegExp, agent: string) => {
      const row = librarySessions().getByRole("button", { name: pattern });
      expect(row).toHaveTextContent(agent === "codex" ? /Codex/i : /Claude/i);
      return row;
    };
    try {
      const currentShell = () => librarySessions().getByRole("button", { name: /^current/ });
      expect(librarySessions().queryByRole("button", { name: /^Verified terminal/ })).toBeNull();
      expect(currentShell().getAttribute("title")).toMatch(/^current ·/);
      act(() => useTerminalAgentEvents.setState({ runtimeSlot: "owned-7" }));
      const terminal = mark(/^Verified terminal/, "codex");
      expect(mark(/^Check tests/, "claude")).toBeVisible();
      fireEvent.click(terminal);
      const tabId = useTabs.getState().activeTabId;
      expect(useTabs.getState().tabs.find((tab) => tab.id === tabId)?.sessionName).toBe(name);
      fireEvent.click(mark(/^Verified terminal/, "codex"));
      expect(useTabs.getState().activeTabId).toBe(tabId);
      expect(useTabs.getState().tabs.filter((tab) => tab.sessionName === name)).toHaveLength(1);
      expect(screen.getByRole("tab", { name: "Verified terminal" })).toBeInTheDocument();

      act(() => useShellSessions.setState({ sessions: [{ ...session, incarnation: `ti_${"d".repeat(32)}` }, child] }));
      expect(librarySessions().queryByRole("button", { name: /^Verified terminal/ })).toBeNull();
      expect(currentShell()).not.toHaveTextContent("Codex");
      expect(currentShell().getAttribute("title")).toMatch(/^current ·/);
      expect(mark(/^Check tests/, "claude")).toBeVisible();

      act(() => {
        useShellSessions.setState({ sessions: [session, child] });
        useTerminalAgentEvents.setState(reduceTerminalEvents(verified, { type: "missed", seq: 2 }));
      });
      expect(librarySessions().queryByRole("button", { name: /^Verified terminal/ })).toBeNull();
      expect(currentShell().getAttribute("title")).toMatch(/^current ·/);

      const legacySnapshot = { type: "snapshot", seq: 4, tabs: [{
        ref, name: "Old gateway prompt", cwd: session.cwd, state: "live", agentStatus: "blocked", statusMessage: "Old activity",
      }] };
      const legacy = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, legacySnapshot);
      act(() => useTerminalAgentEvents.setState({ ...legacy, runtimeSlot: "primary" }));
      expect(currentShell()).not.toHaveTextContent("Needs you");
      act(() => useTerminalAgentEvents.setState({ ...legacy, runtimeSlot: "owned-7" }));
      expect(currentShell()).toHaveTextContent("Needs you");
      expect(within(screen.getByRole("tab", { name: /^current/ })).getByLabelText("Needs you")).toBeInTheDocument();
      expect(screen.queryByText("Old gateway prompt")).toBeNull();
      expect(screen.queryByText("Old activity")).toBeNull();

      const gap = reduceTerminalEvents(legacy, { type: "missed", seq: 5 });
      act(() => useTerminalAgentEvents.setState(gap));
      expect(currentShell()).not.toHaveTextContent("Needs you");
      const resumed = reduceTerminalEvents(gap, { ...legacySnapshot, seq: 6 });
      act(() => useTerminalAgentEvents.setState(resumed));
      expect(currentShell()).toHaveTextContent("Needs you");

      act(() => useTerminalAgentEvents.setState(reduceTerminalEvents(resumed, {
        type: "event", seq: 7, event: { kind: "sidebar", ref, facts: null },
      })));
      expect(currentShell()).not.toHaveTextContent("Needs you");
    } finally {
      view.unmount();
      useTerminalAgentEvents.setState(previousEvents);
      useShellSessions.setState({ sessions: previousSessions });
      useConnection.setState(previousConnection);
    }
  });

  it("uses the current hosted label of an adopted Herdr terminal and opens its Matrix address", async () => {
    const { useConnection } = await import("@desktop/renderer/src/stores/connection");
    const { useTerminalAgentEvents } = await import("@desktop/renderer/src/stores/terminal-agent-events");
    const { EMPTY_TERMINAL_EVENTS_STATE, reduceTerminalEvents } = await import("@matrix-os/ui/terminal-agents");
    const previousConnection = useConnection.getState();
    const previousEvents = useTerminalAgentEvents.getState();
    const ref = { workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}` };
    const incarnation = `ti_${"3".repeat(32)}`;
    const adopted = { scope: "herdr", id: ref.workspaceId, herdrSession: "team", herdrSpace: { id: "space-1", name: "Team space" },
      tabs: [{ id: ref.tabId, name: "Legacy prompt", status: "running", incarnation, cwd: "projects/current", herdrTab: { id: "tab-1", name: "Previous imported label" } }] };
    const get = vi.fn(async (path: string) => {
      if (path === "/api/terminal/workspaces?scopes=herdr") return { workspaces: [adopted] };
      if (path === "/api/terminal/herdr-import") return { sessions: [] };
      return { workspaces: [], projects: [] };
    });
    const events = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [{
      ref, name: "Legacy prompt", cwd: "projects/current", state: "live", sidebar: {
        incarnation, workspaceTab: { workspaceId: ref.workspaceId, workspaceName: "Team space", tabId: "tab-1" },
        agentSessionTitle: "Review changes", foreground: { name: "codex", agent: "codex" },
      },
    }] });
    useConnection.setState({ status: "signed-in", runtimeSlot: "owned-7", api: { get, forRuntime: () => ({ get }) } as never });
    useTerminalAgentEvents.setState({ ...events, connected: true, runtimeSlot: "owned-7" });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      librarySessions();
      const row = await librarySessions().findByRole("button", { name: /^Review changes/ });
      expect(get).toHaveBeenCalledWith("/api/terminal/workspaces?scopes=herdr");
      expect(screen.queryByText("Previous imported label")).toBeNull();
      expect(row).toHaveTextContent("Codex");
      fireEvent.click(row);
      expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.sessionName).toBe(`${ref.workspaceId}:${ref.tabId}`);
      expect(screen.getByRole("tab", { name: "Review changes" })).toBeInTheDocument();
    } finally {
      view.unmount();
      useTerminalAgentEvents.setState(previousEvents);
      useConnection.setState(previousConnection);
    }
  });

  it("? opens the shortcut sheet outside inputs only", () => {
    render(<><input aria-label="field" /><DesktopStudioRoot onViewChange={vi.fn()} /></>);
    fireEvent.keyDown(screen.getByLabelText("field"), { key: "?" });
    expect(screen.queryByText("Keyboard shortcuts")).toBeNull();
    fireEvent.keyDown(document.body, { key: "?" });
    expect(screen.getByText("Toggle sidebar")).toBeInTheDocument();
  });

  // Hamed 16:2x: a new computer uses its own device name when meaningful. On Electron the local computer's device name
  // is the host name main reads (app:get-device-name), shown with the quiet "This computer" badge.
  // Faults detected: the local row still saying "This computer" when the host name is known; the host name not asked
  // for; the badge missing beside the device name.
  it("names the connected V1 local computer from the native host name", async () => {
    vi.mocked(invoke).mockImplementation(async (channel: string) => (channel === "app:get-device-name" ? { deviceName: "Hameds-MacBook-Pro" } : { value: null }) as never);
    try {
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      const local = await sidebarScopes().findByRole("button", { name: "Hameds-MacBook-Pro", exact: true });
      expect(within(local).getByRole("img", { name: "connected" })).toBeVisible();
      expect(vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "app:get-device-name").length).toBeGreaterThan(0);
    } finally {
      vi.mocked(invoke).mockImplementation(async () => ({ value: null }) as never);
    }
  });
});

// Fault: Electron Studio passed "system", so with the OS dark and Settings → Appearance on Light the
// shell was dark while hosted apps were light, and changing Appearance never reached Studio (item 7).
describe("Studio theme follows Settings → Appearance", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-theme-id");
    document.documentElement.removeAttribute("style");
    Reflect.deleteProperty(window, "matchMedia");
  });

  it("uses the applied mode on entry, follows a live change and clears on exit, independent of the OS", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    vi.mocked(invoke).mockImplementation(async (channel: string) => (
      channel === "state:get" ? { value: { theme: "light", themeId: DEFAULT_THEME_ID } } : { value: null }
    ) as never);
    await act(async () => { await useAppearance.getState().load(); });
    const root = document.documentElement;
    expect(useAppearance.getState().resolvedMode).toBe("light");

    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    expect(root.getAttribute("data-studio-theme")).toBe("light");
    expect(root.hasAttribute("data-studio-active")).toBe(true);

    await act(async () => { await useAppearance.getState().setMode("dark"); });
    expect(root.getAttribute("data-studio-theme")).toBe("dark");

    await act(async () => { await useAppearance.getState().setMode("light"); });
    expect(root.getAttribute("data-studio-theme")).toBe("light");

    view.unmount();
    expect(root.hasAttribute("data-studio-theme")).toBe(false);
    expect(root.hasAttribute("data-studio-v2")).toBe(false);
    expect(root.hasAttribute("data-studio-active")).toBe(false);
    vi.mocked(invoke).mockImplementation(async () => ({ value: null }) as never);
  });
});

describe("view switching", () => {
  it("persists the selected ordinary view and saves Studio layout with an inactive legacy hint", async () => {
    vi.useFakeTimers();
    vi.mocked(invoke).mockClear();
    useStudioShell.setState({ hydrated: true });
    useStudioShell.getState().setView("canvas");
    useStudioShell.getState().setLayout({ paneSplit: 0.6 });
    await vi.advanceTimersByTimeAsync(300);
    expect(invoke).toHaveBeenCalledWith("state:set", { key: "desktopShell", value: { mode: "canvas" } });
    expect(invoke).toHaveBeenCalledWith("state:set", { key: "studioShell", value: expect.objectContaining({
      active: false, lastNonStudioView: "canvas", layout: expect.objectContaining({ paneSplit: 0.6 }),
    }) });
    expect(useNativeDesktopMode.getState().mode).toBe("canvas");
  });
});
