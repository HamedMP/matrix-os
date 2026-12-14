// @vitest-environment jsdom
// Outcome: Web Desktop users reach Studio from the launcher or ⌃⌘3 and see the same open windows as
// tabs; Desktop.tsx is not mounted while Studio is on; leaving Studio restores the chosen view.
// Faults detected: Studio and Desktop both mounted (duplicate terminals), Studio persisted into
// desktop-mode (older shells would drop it), built-in paths falling through to AppViewer, Studio
// launcher entry visible with the flags off.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, within, cleanup, fireEvent, render as rtlRender, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { STUDIO_SIDEBAR_WIDTH } from "@matrix-os/contracts/studio";
import { ComputerBindingContext, createComputerBindingStore } from "@matrix-os/ui/computers";
import type { HostedWebTerminalBinding } from "../../shell/src/lib/web-terminal-binding";
import { useWebPaneSnapshots } from "../../shell/src/stores/studio/web-pane-snapshots";
import { useTerminalAgentEvents } from "../../shell/src/stores/terminal-agent-events";
import type { WebTerminalSession } from "../../shell/src/components/studio/web-studio-terminals";
import { CommandPalette } from "../../shell/src/components/CommandPalette";
import { browseFolderComputer } from "../desktop/studio-folder-browser-fixture";

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const enterStudio = () => fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });

function openStudioCommandPalette() {
  const mac = /mac/i.test(navigator.platform);
  fireEvent.keyDown(window, { code: "KeyK", key: "k", ...(mac ? { metaKey: true } : { ctrlKey: true, shiftKey: true }) });
  return screen.getByRole("combobox", { name: "Search terminals, chats, files and actions" });
}

function renderInStudio(ui: React.ReactElement) {
  const view = render(ui);
  enterStudio();
  return view;
}
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/Desktop", () => ({ Desktop: () => <div data-testid="web-desktop" /> }));
const brainBinding = vi.hoisted(() => ({ enabled: false, bind: vi.fn() }));
vi.mock("@/components/settings/sections/WebComputerBindingProvider", async (load) => {
  const provider = await load<typeof import("../../shell/src/components/settings/sections/WebComputerBindingProvider")>();
  return { ...provider, useWebHostedComputerBindingFactory: () => {
    const installed = provider.useWebHostedComputerBindingFactory();
    return brainBinding.enabled ? brainBinding.bind : installed;
  } };
});
vi.mock("@/components/brain/LazyShellBrain", async () => {
  const { useComputerBinding } = await import("@matrix-os/ui/computers");
  return { LazyShellBrain: () => {
    const binding = useComputerBinding();
    if (binding.status === "connecting") return <p>Brain binding connecting</p>;
    return <p>{binding.status === "bound" ? `Brain binding: ${binding.binding.target.runtimeSlot}` : "Brain binding unavailable"}</p>;
  } };
});
// The Inbox and scope page context values each render of the Inbox tab saw (WS-3 react-doctor: stable host objects).
const hostProbe = vi.hoisted(() => ({ inbox: [] as unknown[], scope: [] as unknown[] }));
vi.mock("@/components/studio/WebTabSurfaces", async (load) => {
  const { useContext } = await import("react");
  const { WebProjectAgentContextNavigation } = await import("@/components/chat/WebProjectAgentContext");
  const { useStudioPageBack, StudioInboxSurface, StudioComputerPageSurface, StudioQueuePageSurface, StudioInboxContext, StudioScopePageContext, StudioSharedSurface, parseStudioSharedPath } = await import("@matrix-os/ui/studio");
  const { webHostedProjectWindowRef, webOwnerSpaceWindowRef, webWindowRef } = await import("@/components/studio/web-studio-model");
  const { WebTabSurface: RealWebTabSurface } = await load<typeof import("@/components/studio/WebTabSurfaces")>();
  function HostProbe() {
    hostProbe.inbox.push(useContext(StudioInboxContext));
    hostProbe.scope.push(useContext(StudioScopePageContext));
    return null;
  }
  function WebTabSurface({ win, active, projectComputers }: React.ComponentProps<typeof RealWebTabSurface>) {
    const nav = useContext(WebProjectAgentContextNavigation);
    const back = useStudioPageBack();
    if (win.path === "__brain__" || win.path === "__folder__" || win.path === "__space__" || webOwnerSpaceWindowRef(win.path, "local") || webHostedProjectWindowRef(win.path)) {
      return <RealWebTabSurface win={win} active={active} projectComputers={projectComputers} />;
    }
    return (
      <div data-testid="surface">
        {`${win.path}:${active ? "active" : "bg"}`}
        <textarea aria-label={`Input for ${win.title}`} />
        {nav && active && win.path === "__chat__" ? <><button type="button" onClick={nav.openMcpSettings}>nav mcp</button><button type="button" onClick={nav.openFiles}>nav files</button></> : null}
        {active && back && win.path === "__page-test__" ? <button type="button" onClick={back}>Back to app</button> : null}
        {/* The real Inbox surface, so the host's StudioInboxContext is exercised. */}
        {win.path === "__inbox__" ? <><StudioInboxSurface /><HostProbe /></> : null}
        {/* The real scope pages (slice 5), with the ref the window was opened with, so StudioScopePageContext is exercised. */}
        {win.path === "__computer__" ? <StudioComputerPageSurface tabRef={webWindowRef(win.path, "local")!} /> : null}
        {/* The real status queue page (97.6), so the host's StudioInboxContext reaches it. */}
        {win.path === "__queue__" ? <StudioQueuePageSurface tabRef={webWindowRef(win.path, "local")!} /> : null}
        {/* The real shared-item surface (spec 2789 §19), with the window's ref, so the host's StudioSharedContext is exercised. */}
        {parseStudioSharedPath(win.path) ? <StudioSharedSurface tabRef={webWindowRef(win.path, "local")!} /> : null}
      </div>
    );
  }
  return { WebTabSurface };
});
vi.mock("@/components/Settings", () => ({ Settings: ({ open, defaultSection, studioSlots }: { open: boolean; defaultSection?: string; studioSlots?: { sidebar: HTMLElement | null; main: HTMLElement | null } }) => (open ? <div><span>settings open</span><span>section:{defaultSection}</span><span>{studioSlots?.sidebar && studioSlots.main ? "studio slots" : "window"}</span></div> : null) }));
const startup = vi.hoisted(() => ({ settled: false }));
vi.mock("@/components/studio/use-web-studio-startup", () => ({ useWebStudioStartup: () => startup.settled }));
const navigateCreatedFolder = vi.hoisted(() => vi.fn<(url: string) => void>());
vi.mock("@/components/studio/web-folder-create-navigation", async (load) => {
  const actual = await load<typeof import("../../shell/src/components/studio/web-folder-create-navigation")>();
  return { ...actual, openWebCreatedFolder: (input: Parameters<typeof actual.openWebCreatedFolder>[0]) =>
    actual.openWebCreatedFolder({ ...input, navigate: navigateCreatedFolder }) };
});
// The sidebar lists this computer's real terminal tabs (GET /api/terminal/workspaces); one fixed tab here.
const terminalSessions: WebTerminalSession[] = [
  { name: "tws_a:tt_api", title: "api", status: "active" as const, visualStatus: "idle" as const },
  { name: "tws_a:tt_web", title: "web", status: "active" as const, visualStatus: "idle" as const },
];
// This computer's projects (empty unless a test adds some).
const terminalProjects = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));
const openWebTerminalRef = vi.fn();
const openWebTerminalInProject = vi.hoisted(() => vi.fn(async () => "tws_a:tt_new"));
const openNewWebTerminal = vi.fn();
vi.mock("@/components/studio/use-web-studio-terminals", () => ({
  useWebStudioTerminals: () => ({ sessions: terminalSessions, projects: terminalProjects.list, failed: false, refresh: () => undefined }),
  openWebTerminalRef: (ref: string) => openWebTerminalRef(ref),
  openWebTerminalInProject,
  openNewWebTerminal: () => openNewWebTerminal(),
  openWebTerminalInFolder: vi.fn(async () => true),
}));
// The inline New folder's exclusive mkdir (POST /api/projects/mkdir), mocked at the host call; the real module otherwise.
const createWebFolder = vi.hoisted(() => vi.fn());
vi.mock("@/lib/web-new-project", async (load) => ({ ...(await load<object>()), createWebFolder }));
// GET /api/system/info names this page's computer; a staging slot here, so nothing assumes computer:primary.
vi.mock("@/hooks/useWebRuntimeComputerId", () => ({ useWebRuntimeComputerId: () => "computer:staging" }));
vi.mock("@clerk/nextjs", async (importOriginal) => ({ ...(await importOriginal<object>()), useAuth: () => ({ userId: "user_web", sessionId: "sess_web" }) }));
vi.mock("@/components/studio/WebAppsPage", () => ({ WebAppsPage: ({ onBack }: { onBack: () => void }) => <button type="button" onClick={onBack}>apps page</button> }));
vi.mock("@/api/apps", () => ({ appsQueryOptions: () => ({ queryKey: ["apps-test"], queryFn: async () => [{ name: "Notes", path: "/files/apps/notes/index.html", slug: "notes" }] }) }));
vi.mock("@/lib/posthog-client", () => ({ getShellFeatureFlagSource: () => undefined }));
// The paired matrix-node machines the sidebar lists (empty unless a test adds some).
const pairedNodes = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));
vi.mock("@matrix-os/ui/compute-onboarding", async (load) => ({ ...(await load<object>()), useComputeNodeComputers: () => pairedNodes.list }));
// WS-16 growth surfaces, recorded at the producer boundary: which client each registration binds, and unregisters.
const growth = vi.hoisted(() => ({ registered: [] as Array<{ baseUrl?: string }>, unregistered: 0 }));
vi.mock("@matrix-os/ui/growth", async (load) => ({
  ...(await load<object>()),
  createGatewayGrowthClient: (options: { baseUrl?: string } = {}) => ({ options }),
  registerGrowthStudioSurfaces: (client: { options: { baseUrl?: string } }) => { growth.registered.push(client.options); return () => { growth.unregistered += 1; }; },
}));

let WebViewHost: typeof import("../../shell/src/components/studio/WebViewHost").WebViewHost;
let useWebStudioShell: typeof import("../../shell/src/stores/studio/studio-shell").useWebStudioShell;
let useWindowManager: typeof import("../../shell/src/hooks/useWindowManager").useWindowManager;
let useDesktopMode: typeof import("../../shell/src/stores/desktop-mode").useDesktopMode;
let launch: typeof import("../../shell/src/lib/web-desktop-app-launch");

beforeAll(async () => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell,studio_v2_terminals,studio_v2_brain");
  ({ WebViewHost } = await import("../../shell/src/components/studio/WebViewHost"));
  ({ useWebStudioShell } = await import("../../shell/src/stores/studio/studio-shell"));
  ({ useWindowManager } = await import("../../shell/src/hooks/useWindowManager"));
  ({ useDesktopMode } = await import("../../shell/src/stores/desktop-mode"));
  launch = await import("../../shell/src/lib/web-desktop-app-launch");
  (await import("@matrix-os/ui/studio")).registerStudioBuiltins();
  (await import("../../shell/src/components/studio/WebAppsTab")).registerWebAppsTab();
});

const tabNames = () => screen.getAllByRole("tab").map((tab) => tab.textContent);
const appsTab = () => screen.getByRole("tab", { name: /Apps/ });

function studioRailButton(name: string) {
  return within(screen.getByRole("navigation", { name: "Studio" })).getByRole("button", { name, exact: true });
}

async function openInboxFromRail() {
  fireEvent.keyDown(studioRailButton("More"), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Inbox", exact: true }));
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  localStorage.clear();
  useWebStudioShell.setState({ lastNonStudioView: "desktop" });
  useWindowManager.setState({ windows: [], focusedWindowId: null });
});
afterEach(cleanup);

/** Figma 21.6: the view switch is the picker under Studio's Matrix mark. */
async function pickView(title: string) {
  fireEvent.click(screen.getByRole("button", { name: /Matrix.*switch view/i }));
  const option = await screen.findByRole("option", { name: new RegExp(`^${title}, `) });
  act(() => { fireEvent.click(option); });
}

describe("Web Studio", () => {
  it.each(["rail", "palette", "unavailable"])("opens Brain on the selected sidebar computer via %s", async (entry) => {
    const slot = "owned-9a7e0001";
    const bindingFor = (runtimeSlot: string, signal = new AbortController().signal) => ({
      kind: "hosted" as const, generation: 1, signal, computerId: `computer:${runtimeSlot}`,
      target: { ownerId: "owner", machineId: `machine-${runtimeSlot}`, runtimeSlot },
      request: vi.fn(),
    });
    const main = createComputerBindingStore({ status: "bound", binding: bindingFor("primary") });
    brainBinding.enabled = true;
    brainBinding.bind.mockImplementation(async (selected: string, signal: AbortSignal) =>
      selected === slot && entry !== "unavailable" ? bindingFor(slot, signal) : null);
    pairedNodes.list = [{ id: `computer:${slot}`, label: "QA Laptop", kind: "matrix", connection: "connected", projects: [] }];
    const { registerBrainStudio } = await import("../../shell/src/components/brain/brain-registrations");
    const { studioHost } = await import("@matrix-os/ui/studio");
    const unregister = registerBrainStudio(studioHost.host);
    try {
      renderInStudio(<ComputerBindingContext.Provider value={main}><WebViewHost /></ComputerBindingContext.Provider>);
      fireEvent.click(within(screen.getByRole("region", { name: "Sidebar scopes" })).getByRole("button", { name: "QA Laptop", exact: true }));
      if (entry !== "palette") {
        fireEvent.click(screen.getByRole("button", { name: "Brain", exact: true }));
      } else {
        const search = openStudioCommandPalette();
        fireEvent.change(search, { target: { value: "Open Brain" } });
        fireEvent.click(await screen.findByRole("option", { name: /^Open Brain/ }));
      }
      await screen.findByText(entry === "unavailable" ? "Brain binding unavailable" : `Brain binding: ${slot}`);
      expect(screen.queryByText("Brain binding: primary")).toBeNull();
      expect(brainBinding.bind).toHaveBeenCalledWith(slot, expect.anything());
      expect(main.current()).toMatchObject({ binding: { target: { runtimeSlot: "primary" } } });
    } finally {
      pairedNodes.list = [];
      brainBinding.enabled = false;
      brainBinding.bind.mockReset();
      unregister();
    }
  });

  // Projects header → "opens one in-app folder browser from the Library Projects header".
  // Projects empty state → "opens one in-app folder browser from the empty Library Projects directory".
  // New menu before inventory → "opens one in-app folder browser from the Library new-session menu before project inventory".
  it.each(["Library Projects header", "empty Library Projects directory", "Command palette", "Folder page", "Library new-session menu before project inventory"] as const)("opens one in-app folder browser from the %s", async (entry) => {
    const { openFolderPage } = await import("@matrix-os/ui/studio");
    const { MatrixComputerSchema } = await import("@matrix-os/contracts");
    const { getShellMatrixClient } = await import("../../shell/src/lib/matrix-client");
    const projectFormEntry = entry !== "Command palette" && entry !== "Folder page";
    const root = window.location.origin;
    const lifetime = new AbortController();
    const binding: HostedWebTerminalBinding = {
      kind: "hosted", computerId: "computer:staging", generation: 1,
      documentGatewayUrl: root, gatewayUrl: `${root}/vm/owner/~runtime/staging`,
      signal: lifetime.signal, target: { ownerId: "user_web", machineId: "staging-machine", runtimeSlot: "staging" },
      request: vi.fn(async (path: string) => {
        if (!projectFormEntry) return Response.json({ entries: [], truncated: false });
        const url = new URL(path, root);
        if (url.pathname === "/api/files/list" && url.searchParams.get("view") === "folders") {
          return Response.json({ status: "ok", computerId: "computer:staging", path: url.searchParams.get("path"), entries: [], truncated: false });
        }
        return new Response(null, { status: 404 });
      }),
      requestWhen: vi.fn(),
    };
    const source = createComputerBindingStore({ status: "bound", binding });
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 404 }));
    if (entry === "Command palette") {
      act(() => { useWindowManager.getState().openWindow("Notes", "apps/notes/index.html", 0); });
    }
    const inventory = projectFormEntry ? vi.spyOn(getShellMatrixClient().computers, "list").mockResolvedValue({
      items: [MatrixComputerSchema.parse({ handle: "owner", runtimeSlot: "staging", gatewayPath: "/vm/owner?runtime=staging",
        kind: "owned", label: "Staging", availability: "available", capabilities: [] })],
      nextCursor: null,
    }) : undefined;
    if (projectFormEntry) {
      brainBinding.enabled = true;
      brainBinding.bind.mockImplementation(async (slot: string) => slot === "staging" ? binding : null);
    }
    const view = renderInStudio(<ComputerBindingContext.Provider value={source}><WebViewHost /></ComputerBindingContext.Provider>);
    try {
      if (entry === "Command palette") {
        openStudioCommandPalette();
        const palette = screen.getByRole("dialog", { name: "Command palette" });
        fireEvent.click(within(palette).getByRole("option", { name: /^Open folder/ }));
        expect(palette).not.toBeInTheDocument();
      } else if (entry === "Folder page") {
        act(() => openFolderPage({ computerId: "computer:primary", path: "projects/release" }));
        fireEvent.click(await screen.findByRole("button", { name: "Browse folders", exact: true }));
      } else {
        await act(async () => { await inventory?.mock.results[0]?.value; });
        const sidebar = within(screen.getByRole("complementary", { name: "Library" }));
        const projects = within(sidebar.getByRole("region", { name: "Projects" }));
        if (entry === "Library Projects header") {
          fireEvent.click(projects.getByRole("button", { name: "New project" }));
        } else if (entry === "empty Library Projects directory") {
          fireEvent.click(projects.getByRole("button", { name: "Manage projects" }));
          const directory = within(within(screen.getByRole("main")).getByRole("region", { name: "Projects" }));
          expect(directory.getByText("No projects yet.")).toBeVisible();
          fireEvent.click(directory.getByRole("button", { name: "New project" }));
        } else {
          expect(useWindowManager.getState().windows).toHaveLength(0);
          expect(terminalProjects.list).toHaveLength(0);
          fireEvent.click(sidebar.getByRole("button", { name: "New tab in All computers" }));
          const menu = screen.getByRole("dialog", { name: "New session" });
          fireEvent.click(within(menu).getByRole("button", { name: "New project" }));
          expect(menu).not.toBeInTheDocument();
        }
        const form = within(screen.getByRole("region", { name: "New project" }));
        fireEvent.click(form.getByRole("button", { name: "Existing folder" }));
        const chooser = form.getByRole("button", { name: "Choose folder" });
        chooser.focus();
        fireEvent.click(chooser);
        const picker = screen.getByRole("dialog", { name: "Choose folder", exact: true });
        const dialog = within(picker).getByRole("dialog", { name: "Open folder", exact: true });
        expect(screen.getAllByRole("dialog", { name: "Open folder", exact: true })).toEqual([dialog]);
        expect(dialog).toHaveAttribute("aria-modal", "false");
        const path = await within(dialog).findByRole("textbox", { name: "Folder path" });
        expect(path).toHaveValue("~/projects");
        expect(binding.request).toHaveBeenCalledWith(expect.stringContaining("/api/files/list?"), expect.anything());
        expect(brainBinding.bind).toHaveBeenCalledWith("staging", expect.any(AbortSignal));
        fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
        expect(picker).not.toBeInTheDocument();
        expect(form.getByRole("textbox", { name: "Project folder" })).toHaveValue("~/projects");
        await waitFor(() => expect(chooser).toHaveFocus());
        return;
      }
      const dialog = await screen.findByRole("dialog", { name: "Open folder", exact: true });
      expect(screen.getAllByRole("dialog")).toEqual([dialog]);
      expect(dialog).toHaveAttribute("aria-modal", "false");
      expect(screen.getByRole("main", { name: "" })).toContainElement(dialog);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(dialog).not.toBeInTheDocument();
    } finally {
      view.unmount();
      lifetime.abort();
      fetcher.mockRestore();
      if (projectFormEntry) {
        inventory?.mockRestore();
        brainBinding.enabled = false;
        brainBinding.bind.mockReset();
      }
    }
  });

  it.each(["accepted", "dismissed", "retargeted", "replaced", "replaced after dispatch", "changed catalog"] as const)("keeps the chosen hosted computer for a %s folder registration", async (outcome) => {
    const { WebComputerBindingProvider } = await import("../../shell/src/components/settings/sections/WebComputerBindingProvider");
    const { MatrixComputerSchema, parseChatExpectedTargetHeader } = await import("@matrix-os/contracts");
    const { getShellMatrixClient } = await import("../../shell/src/lib/matrix-client");
    const { openFolderPage } = await import("@matrix-os/ui/studio");
    const { webWindowRef } = await import("../../shell/src/components/studio/web-studio-model");
    const root = window.location.origin;
    const mainRoute = "/vm/owner/~runtime/primary";
    const stageRoute = "/vm/owner/~runtime/staging";
    const computers = [
      { handle: "owner", runtimeSlot: "primary", gatewayPath: "/vm/owner", kind: "customer", label: "Main Computer", availability: "available", capabilities: [] },
      { handle: "owner", runtimeSlot: "staging", gatewayPath: "/vm/owner?runtime=staging", kind: "owned", label: "Staging", availability: "available", capabilities: [] },
    ].map((computer) => MatrixComputerSchema.parse(computer));
    const inventory = vi.spyOn(getShellMatrixClient().computers, "list").mockResolvedValue({ items: computers, nextCursor: null });
    const privateFolder = "synthetic-private-project-74";
    const receipt = { path: privateFolder, projectId: "proj_release", projectSlug: "release" };
    let mainMachine = "main-machine";
    let releaseReadback: (() => void) | undefined;
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), root);
      if (url.pathname === "/api/v1/computers.get") {
        const request = JSON.parse(String(init?.body)) as { computer: string };
        return Response.json({ ok: true, result: computers.find(({ runtimeSlot }) => runtimeSlot === request.computer) });
      }
      if (url.pathname === stageRoute + "/api/system/info") return Response.json({ runtime: { handle: "owner", runtimeSlot: "staging", machineId: "staging-machine" } });
      if (url.pathname === mainRoute + "/api/system/info") return Response.json({ runtime: { handle: "owner", runtimeSlot: "primary", machineId: mainMachine } });
      if (url.pathname === mainRoute + "/api/files/list" && url.searchParams.get("view") === "folders") {
        const path = url.searchParams.get("path");
        const name = mainMachine === "main-machine" ? privateFolder : "replacement-folder";
        return Response.json({ status: "ok", computerId: "computer:primary", path, truncated: false,
          entries: [{ name, isDir: true, isGitRepo: false }] });
      }
      if (url.pathname === mainRoute + "/api/projects/folder-open") return Response.json(receipt);
      if (url.pathname === mainRoute + "/api/projects/proj_release/studio-checkout") {
        const checkout = { projectId: receipt.projectId, computerId: "computer:primary", checkoutId: "checkout_release" };
        return Response.json({ project: {
          projectId: receipt.projectId, name: "Verified release", homeComputerId: null, homeState: "unset",
          targets: [{ computerId: checkout.computerId, state: { status: "ready", checkouts: [checkout] } }],
          checkouts: [{ ...checkout, path: outcome === "changed catalog" ? "replacement" : receipt.path, runtimeProjectId: receipt.projectId,
            git: { branch: "release", ahead: null, behind: null, status: "clean" } }],
        } });
      }
      if (url.pathname === mainRoute + "/api/projects/release/files-location") {
        if (outcome === "accepted" || outcome === "changed catalog") return Response.json({ path: receipt.path });
        return new Response(new ReadableStream({ start(controller) {
          releaseReadback = () => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ path: receipt.path })));
            controller.close();
          };
        } }), { headers: { "content-type": "application/json" } });
      }
      return new Response(null, { status: 404 });
    });
    const address = window.location.href;
    window.history.replaceState(null, "", "/vm/owner?runtime=staging");
    const session = { key: "web-owner-session", isCurrent: () => true, token: async () => "test-owner-token" };
    const view = renderInStudio(<WebComputerBindingProvider enabled ownerId="user_web" session={session} gatewayUrl={root + stageRoute}>
      <WebViewHost sessionId="web-owner-session" />
    </WebComputerBindingProvider>);
    try {
      await waitFor(() => expect(inventory).toHaveBeenCalled());
      act(() => openFolderPage({ computerId: "computer:staging", path: "projects/original" }));
      const originalWindow = useWindowManager.getState().focusedWindowId;
      fireEvent.click(await screen.findByRole("button", { name: "Browse folders", exact: true }));
      // No computer step (Hamed 2026-12-13): it opens on the current computer (Staging); Main is chosen in the view.
      expect(await screen.findByRole("button", { name: "Computer: Staging" })).toBeVisible();
      const dialog = await browseFolderComputer("Main computer");
      const firstFolder = await dialog.findByRole("option", { name: privateFolder });
      expect(firstFolder).toBeVisible();
      fireEvent.click(firstFolder);
      expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/api/projects/folder-open"))).toBe(false);
      if (outcome === "replaced" || outcome === "replaced after dispatch") {
        const path = dialog.getByRole("textbox", { name: "Folder path" });
        fireEvent.change(path, { target: { value: `~/${privateFolder}` } });
        fireEvent.click(dialog.getByRole("button", { name: "Go", exact: true }));
        await waitFor(() => expect(fetcher.mock.calls.some(([url]) => new URL(String(url), root).searchParams.get("path") === privateFolder)).toBe(true));
        await dialog.findByRole("option", { name: privateFolder });
        if (outcome === "replaced") mainMachine = "replacement-machine";
        fireEvent.click(dialog.getByRole("button", { name: "Open as project", exact: true }));
        if (outcome === "replaced after dispatch") {
          await waitFor(() => expect(releaseReadback).toBeTypeOf("function"));
          mainMachine = "replacement-machine";
          await act(async () => { releaseReadback?.(); });
        }
        expect(await dialog.findByRole("alert")).toHaveTextContent(/connection changed/i);
        expect(dialog.queryByRole("option", { name: privateFolder })).toBeNull();
        fireEvent.click(dialog.getByRole("button", { name: "Browse again", exact: true }));
        expect(await dialog.findByRole("option", { name: "replacement-folder", exact: true })).toBeVisible();
        expect(dialog.getByRole("button", { name: "Computer: Main computer" })).toBeVisible();
        const lastList = fetcher.mock.calls.filter(([url]) => new URL(String(url), root).searchParams.get("view") === "folders").at(-1);
        expect(new URL(String(lastList?.[0]), root).searchParams.get("path")).toBe("");
        expect(parseChatExpectedTargetHeader(new Headers(lastList?.[1]?.headers).get("x-matrix-expected-target") ?? undefined)).toEqual({
          status: "present", target: { ownerId: "user_web", machineId: "replacement-machine", runtimeSlot: "primary" },
        });
        const writes = fetcher.mock.calls.filter(([url]) => String(url).endsWith("/api/projects/folder-open"));
        expect(writes).toHaveLength(outcome === "replaced" ? 0 : 1);
        for (const [, init] of writes) {
          expect(parseChatExpectedTargetHeader(new Headers(init?.headers).get("x-matrix-expected-target") ?? undefined)).toEqual({
            status: "present", target: { ownerId: "user_web", machineId: "main-machine", runtimeSlot: "primary" },
          });
        }
        expect(useWindowManager.getState().windows.map(({ id }) => id)).toEqual([originalWindow]);
        return;
      }
      fireEvent.click(dialog.getByRole("button", { name: "Open as project", exact: true }));
      if (outcome === "changed catalog") {
        expect(await dialog.findByRole("alert")).toHaveTextContent(/connection changed/i);
        expect(useWindowManager.getState().windows.map(({ id }) => id)).toEqual([originalWindow]);
      } else if (outcome !== "accepted") {
        await waitFor(() => expect(releaseReadback).toBeTypeOf("function"));
        if (outcome === "dismissed") fireEvent.click(dialog.getByRole("button", { name: "Cancel", exact: true }));
        else {
          const original = useWindowManager.getState().focusedWindowId;
          act(() => openFolderPage({ computerId: "computer:primary", path: "projects/replacement" }));
          expect(useWindowManager.getState().focusedWindowId).toBe(original);
        }
        await act(async () => { releaseReadback?.(); });
        expect(useWindowManager.getState().windows.some((win) => webWindowRef(win.path, "computer:staging")?.kind === "project")).toBe(false);
      } else {
        await waitFor(() => expect(useWindowManager.getState().windows.map((win) => webWindowRef(win.path, "computer:staging")))
          .toContainEqual({ kind: "project", computerId: "computer:primary", projectId: receipt.projectId }));
        expect(await screen.findByRole("heading", { name: "Verified release", exact: true })).toBeVisible();
        expect(screen.getByRole("region", { name: "Main computer", exact: true })).toHaveTextContent("release");
        const tab = screen.getByRole("tab", { name: privateFolder, exact: true });
        const tooltip = screen.getByTitle(new RegExp(`^${privateFolder} · `));
        const close = screen.getByRole("button", { name: `Close ${privateFolder}`, exact: true });
        const obscured = tooltip.closest(".ph-no-capture");
        expect(obscured).not.toBeNull();
        for (const element of [within(tab).getByText(privateFolder), tab, close]) expect(obscured).toContainElement(element);
        fireEvent.contextMenu(tab);
        const menu = await screen.findByRole("menu", { name: privateFolder, exact: true });
        expect(menu).toHaveClass("ph-no-capture");
        fireEvent.keyDown(menu, { key: "Escape" });
        const opened = useWindowManager.getState().windows.find((win) => webWindowRef(win.path, "computer:staging")?.kind === "project");
        act(() => { useWindowManager.getState().closeWindow(opened!.id); });
        act(() => { useWindowManager.getState().openWindow(opened!.title, opened!.path, 0); });
        expect(await screen.findByRole("heading", { name: "Verified release", exact: true })).toBeVisible();
      }

      // The dialog first lists the current computer (Staging); only the chosen computer's operations are counted.
      const operations = fetcher.mock.calls.map(([url, init]) => ({ url: new URL(String(url), root), init })).filter(({ url }) =>
        url.pathname.startsWith(mainRoute) && (url.searchParams.get("view") === "folders" || /\/(folder-open|files-location|studio-checkout)$/.test(url.pathname)));
      expect(operations.map(({ url }) => url.pathname)).toEqual([
        mainRoute + "/api/files/list", mainRoute + "/api/projects/folder-open", mainRoute + "/api/projects/release/files-location",
        ...Array.from({ length: outcome === "accepted" ? 3 : outcome === "changed catalog" ? 1 : 0 },
          () => mainRoute + "/api/projects/proj_release/studio-checkout"),
      ]);
      expect(operations[0]?.url.searchParams.get("computerId")).toBe("computer:primary");
      expect(JSON.parse(String(operations[1]?.init?.body))).toEqual({ path: privateFolder });
      if (outcome === "dismissed" || outcome === "retargeted") expect(operations[2]?.init?.signal?.aborted).toBe(true);
      for (const { init } of operations) {
        expect(init?.credentials).toBe("omit");
        expect(parseChatExpectedTargetHeader(new Headers(init?.headers).get("x-matrix-expected-target") ?? undefined)).toEqual({
          status: "present", target: { ownerId: "user_web", machineId: "main-machine", runtimeSlot: "primary" },
        });
      }
      expect(window.location.search).toBe("?runtime=staging");
      if (outcome !== "changed catalog") expect(screen.queryByRole("dialog", { name: "Open folder", exact: true })).not.toBeInTheDocument();
    } finally {
      view.unmount();
      inventory.mockRestore();
      fetcher.mockRestore();
      window.history.replaceState(null, "", address);
    }
  });

  it("retains separate Web Project windows for the same project ID on two hosted runtimes", async () => {
    const { studioHost } = await import("@matrix-os/ui/studio");
    const { webWindowRef } = await import("../../shell/src/components/studio/web-studio-model");
    const first = { kind: "project", computerId: "computer:primary", projectId: "proj_release" } as const;
    const second = { ...first, computerId: "computer:staging" };
    renderInStudio(<WebViewHost />);

    act(() => {
      studioHost.host.openTab(first, { title: "Release" });
      studioHost.host.openTab(second, { title: "Release" });
      studioHost.host.openTab(first, { title: "Release" });
    });
    const state = useWindowManager.getState();
    expect(state.windows.map((win) => webWindowRef(win.path, "computer:replacement"))).toEqual([first, second]);
    expect(state.focusedWindowId).toBe(state.windows[0]?.id);
  });

  // Default scope layout → "starts with expanded Library scopes, place tabs, and the default sidebar width"; the 69% split is a surface removed.
  it("starts with expanded Library scopes, place tabs, and the default sidebar width", () => {
    const previousLayout = useWebStudioShell.getState().layout;
    try {
      useWebStudioShell.setState({ layout: useWebStudioShell.getInitialState().layout });
      renderInStudio(<WebViewHost />);

      const sidebar = within(screen.getByRole("complementary", { name: "Library" }));
      const scopes = within(sidebar.getByRole("region", { name: "Sidebar scopes" }));
      const computers = scopes.getByRole("button", { name: "Computers", exact: true });
      const projects = scopes.getByRole("button", { name: "Projects", exact: true });
      expect(computers).toHaveAttribute("aria-expanded", "true");
      expect(projects).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole("tablist", { name: "Open places" })).toBeVisible();
      expect(screen.getByRole("separator", { name: "Resize sidebar" })).toHaveAttribute("aria-valuenow", String(STUDIO_SIDEBAR_WIDTH.default));
      expect(useWebStudioShell.getState().layout.sidebarCollapsed).toBe(false);

      fireEvent.click(projects);
      expect(projects).toHaveAttribute("aria-expanded", "false");
      expect(computers).toHaveAttribute("aria-expanded", "true");
      expect(scopes.getByRole("button", { name: "Main computer" })).toBeVisible();
      fireEvent.click(sidebar.getByRole("button", { name: /^All sessions/ }));
      expect(screen.getByRole("region", { name: "Sessions", exact: true })).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Back", exact: true }));
      expect(screen.queryByRole("region", { name: "Sessions", exact: true })).toBeNull();
      expect(screen.getByRole("tablist", { name: "Open places" })).toBeVisible();
    } finally {
      cleanup();
      useWebStudioShell.setState({ layout: previousLayout });
    }
  });

  // Divider persistence → "commits a Library sidebar resize and restores the explicit minimum"; the old drag threshold and 20% split are a surface removed.
  it("commits a Library sidebar resize and restores the explicit minimum", async () => {
    const previousLayout = useWebStudioShell.getState().layout;
    const initial = useWebStudioShell.getInitialState().layout;
    const key = "matrix.studio.shell.v1";
    const startWidth = STUDIO_SIDEBAR_WIDTH.default;
    try {
      useWebStudioShell.setState({ layout: initial });
      const view = renderInStudio(<WebViewHost />);
      const divider = screen.getByRole("separator", { name: "Resize sidebar" });
      Object.assign(divider, { setPointerCapture: vi.fn() });
      const pointer = (kind: string, clientX: number) => fireEvent(divider, Object.assign(
        new MouseEvent(kind, { bubbles: true, button: 0, clientX }), { pointerId: 1 },
      ));
      const before = localStorage.getItem(key);

      pointer("pointerdown", 300);
      pointer("pointerup", 300);
      expect(divider).toHaveAttribute("aria-valuenow", String(startWidth));
      expect(localStorage.getItem(key)).toBe(before);

      pointer("pointerdown", 300);
      pointer("pointermove", 350);
      expect(divider).toHaveAttribute("aria-valuenow", String(startWidth + 50));
      expect(localStorage.getItem(key)).toBe(before);
      pointer("lostpointercapture", 350);
      expect(divider).toHaveAttribute("aria-valuenow", String(startWidth));
      expect(localStorage.getItem(key)).toBe(before);

      pointer("pointerdown", 300);
      pointer("pointermove", 350);
      pointer("pointerup", 350);
      expect(divider).toHaveAttribute("aria-valuenow", String(startWidth + 50));
      expect(useWebStudioShell.getState().layout.sidebarWidth).toBe(startWidth + 50);
      expect(localStorage.getItem(key)).not.toBe(before);

      fireEvent.keyDown(divider, { key: "Home" });
      expect(divider).toHaveAttribute("aria-valuenow", String(STUDIO_SIDEBAR_WIDTH.min));
      const explicit = localStorage.getItem(key)!;
      view.unmount();
      useWebStudioShell.setState({ layout: initial });
      localStorage.setItem(key, explicit);
      await act(async () => { await useWebStudioShell.persist.rehydrate(); });
      renderInStudio(<WebViewHost />);
      expect(screen.getByRole("separator", { name: "Resize sidebar" })).toHaveAttribute("aria-valuenow", String(STUDIO_SIDEBAR_WIDTH.min));
    } finally {
      cleanup();
      useWebStudioShell.setState({ layout: previousLayout });
    }
  });

  // Unsorted reopen → "reopens an unassigned terminal from Library inventory without changing the selected place"; the disclosure is a surface removed.
  it("reopens an unassigned terminal from Library inventory without changing the selected place", () => {
    openWebTerminalRef.mockClear();
    renderInStudio(<WebViewHost />);

    const library = within(screen.getByRole("complementary", { name: "Library" }));
    const all = library.getByRole("button", { name: "All computers", exact: true });
    expect(all).toHaveAttribute("aria-current", "page");
    fireEvent.click(library.getByRole("button", { name: /^All sessions/ }));
    const inventory = within(screen.getByRole("region", { name: "Sessions", exact: true }));
    fireEvent.change(inventory.getByRole("searchbox", { name: "Filter sessions" }), { target: { value: "api" } });
    expect(inventory.queryByRole("button", { name: /^web\b/ })).toBeNull();
    fireEvent.click(inventory.getByRole("button", { name: /^api.*No project/ }));
    expect(openWebTerminalRef).toHaveBeenCalledExactlyOnceWith("tws_a:tt_api");
    expect(all).toHaveAttribute("aria-current", "page");
  });

  it("marks the exact canonical Chat as current only while that Chat is active", () => {
    const fixtureChat = "chat_same_runtime";
    const otherChat = "chat_other_row";
    const selected = vi.fn();
    function Host() {
      const [sessionId, setSessionId] = React.useState<string>();
      const chat = { connected: true, sessionId, messages: [], conversations: [
        { id: fixtureChat, preview: "Release planning", updatedAt: Date.now() },
        { id: otherChat, preview: "Other Chat", updatedAt: Date.now() },
      ], switchConversation: (id: string) => { selected(id); setSessionId(id); } } as unknown as import("../../shell/src/hooks/useChatState").ChatState;
      return <WebViewHost chat={chat} />;
    }
    useWindowManager.setState({ windows: [{ id: "terminal", title: "Shell", path: "__terminal__", x: 0, y: 0, width: 1,
      height: 1, minimized: false, zIndex: 1 }], focusedWindowId: "terminal" });
    renderInStudio(<Host />);

    const sessions = () => {
      fireEvent.click(screen.getByRole("button", { name: /^All sessions/ }));
      return within(screen.getByRole("region", { name: "Sessions", exact: true }));
    };
    const row = () => sessions().getByRole("button", { name: /^Release planning/ });
    expect(row()).not.toHaveAttribute("aria-current");
    fireEvent.click(row());
    expect(selected).toHaveBeenCalledExactlyOnceWith(fixtureChat);
    expect(row()).toHaveAttribute("aria-current", "true");
    expect(sessions().getByRole("button", { name: /^Other Chat/ })).not.toHaveAttribute("aria-current");

    fireEvent.click(screen.getByRole("tab", { name: /^Shell/ }));
    expect(row()).not.toHaveAttribute("aria-current");
    fireEvent.click(screen.getByRole("tab", { name: "Chat", exact: true }));
    expect(row()).toHaveAttribute("aria-current", "true");
  });

  it("shows a computer's sessions and keeps its existing preview tab when selected", () => {
    renderInStudio(<WebViewHost />);
    const scope = within(screen.getByRole("region", { name: "Sidebar scopes" }));
    const all = scope.getByRole("button", { name: "All computers" });
    fireEvent.click(scope.getByRole("button", { name: /^Main computer$/ }));
    expect(all).not.toHaveAttribute("aria-current");
    const overview = within(screen.getByRole("region", { name: "Main computer overview" }));
    expect(overview.getByRole("button", { name: /^api/ })).toBeVisible();
    expect(overview.getByRole("button", { name: /^web/ })).toBeVisible();
    const places = within(screen.getByRole("tablist", { name: "Open places" }));
    const preview = places.getByRole("tab", { name: "Computer · Main computer", selected: true });
    expect(preview).toHaveAccessibleDescription(/Preview/);
    fireEvent.click(preview);
    expect(places.getAllByRole("tab", { name: "Computer · Main computer", selected: true })).toEqual([preview]);
    expect(preview).not.toHaveAccessibleDescription(/Preview/);
    expect(screen.getByRole("separator", { name: "Resize sidebar" })).toBeVisible();
  });

  it("finds and opens a terminal from the inventory before it has a window", async () => {
    const previousFetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => new Response(null, { status: 404 })));
    openWebTerminalRef.mockClear();
    try {
      renderInStudio(<WebViewHost />);
      expect(useWindowManager.getState().windows).toHaveLength(0);
      const input = openStudioCommandPalette();
      const actions = within(screen.getByRole("group", { name: "Actions" }));
      expect(actions.getAllByRole("option").slice(0, 2).map((option) => option.textContent)).toEqual([
        expect.stringContaining("New terminal"), expect.stringContaining("New chat"),
      ]);
      fireEvent.change(input, { target: { value: "api" } });
      const terminals = within(screen.getByRole("group", { name: "Terminals & chats" }));
      const hit = terminals.getByRole("option", { name: /api.*Main computer/ });
      fireEvent.click(hit);
      expect(openWebTerminalRef).toHaveBeenCalledExactlyOnceWith("tws_a:tt_api");
    } finally {
      vi.stubGlobal("fetch", previousFetch);
    }
  });

  it("searches on the document's computer and leaves an unbound computer's files alone", async () => {
    const previousFetch = globalThis.fetch;
    const requests = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname !== "/api/files/search") return new Response(null, { status: 404 });
      return Response.json({
        query: url.searchParams.get("q"),
        results: [{ path: "src/anchor.ts", name: "anchor.ts", type: "file", matches: [{ text: "anchor.ts", type: "name" }] }],
        truncated: false,
      });
    });
    vi.stubGlobal("fetch", requests);
    pairedNodes.list = [{ id: "node:n1", label: "build-box", kind: "ssh", connection: "connected", meta: "ssh", projects: [] }];
    try {
      renderInStudio(<WebViewHost />);
      const input = openStudioCommandPalette();
      fireEvent.change(input, { target: { value: "  anchor  " } });
      expect(await screen.findByRole("option", { name: /anchor\.ts.*src/ })).toBeVisible();
      fireEvent.keyDown(input, { key: "Escape" });

      fireEvent.click(within(screen.getByRole("region", { name: "Computers" })).getByRole("button", { name: "build-box", exact: true }));
      expect(screen.getByRole("heading", { name: "build-box", level: 1 })).toBeVisible();
      fireEvent.change(openStudioCommandPalette(), { target: { value: "anchor" } });
      expect(await screen.findByText("No matches for “anchor”")).toBeVisible();
      const fileRequests = requests.mock.calls.filter(([url]) => String(url).includes("/api/files/search"));
      expect(fileRequests).toEqual([[expect.stringContaining("/api/files/search?q=anchor&limit=100"), expect.objectContaining({ signal: expect.any(AbortSignal) })]]);
    } finally {
      pairedNodes.list = [];
      vi.stubGlobal("fetch", previousFetch);
    }
  });

  // Keep the real WebStudio/window-manager/tab boundary; only pane content is a fixture.
  // Fault: Web tab activation/closing changes the selected panel without handing focus to its input.
  it("focuses the active Web pane on mount, a numbered shortcut and closing the active tab", () => {
    useWindowManager.setState({ windows: [
      { id: "t1", title: "First", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 },
      { id: "t2", title: "Second", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 2 },
    ], focusedWindowId: "t2" });
    renderInStudio(<WebViewHost />);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Input for Second" }));
    const first = screen.getByRole("tab", { name: /First/ });
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Input for First" }));
    fireEvent.input(document.activeElement!, { target: { value: "unsent web draft" } });
    expect(screen.getByRole("textbox", { name: "Input for First" })).toHaveValue("unsent web draft");
    fireEvent.keyDown(document.activeElement!, { key: "2", code: "Digit2", ctrlKey: true });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Input for Second" }));
    const previousInput = document.activeElement!;
    fireEvent.keyDown(previousInput, { key: "1", code: "Digit1", ctrlKey: true });
    expect(useWindowManager.getState().focusedWindowId).toBe("t1");
    expect(previousInput.closest("[role=tabpanel]")).toHaveAttribute("hidden");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Input for First" }));
    act(() => { useWindowManager.getState().closeWindow("t1"); });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Input for Second" }));
  });

  it("renders Desktop until Studio is chosen, then only Studio", () => {
    render(<WebViewHost />);
    expect(screen.getByTestId("web-desktop")).toBeInTheDocument();
    fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
    expect(screen.queryByTestId("web-desktop")).toBeNull();
    expect(screen.getByTestId("web-studio")).toBeInTheDocument();
  });

  // Fault: the feature marker stays on in Web Desktop/Canvas, so hosted apps could not tell
  // Studio was showing (D41).
  it("marks the root active only while Studio itself shows, with the applied Appearance theme", async () => {
    const root = document.documentElement;
    root.setAttribute("data-theme", "dark");
    try {
      render(<WebViewHost />);
      expect(root.hasAttribute("data-studio-v2")).toBe(true);
      expect(root.hasAttribute("data-studio-active")).toBe(false);
      fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
      expect(root.hasAttribute("data-studio-active")).toBe(true);
      expect(root.getAttribute("data-studio-theme")).toBe("dark");
      await pickView("Desktop");
      expect(root.hasAttribute("data-studio-active")).toBe(false);
    } finally {
      root.removeAttribute("data-theme");
    }
  });

  // Integration lead (3b.9–3b.11 on e500): Ctrl+K in Web Studio opened the legacy Web Desktop palette. Studio shows
  // its own palette and the shell's global ⌘K handler (which skips prevented events) never sees it.
  it("Ctrl+K in Studio opens the Studio palette, not the Desktop one, and lists open terminals and chats", () => {
    const onOpenCommandPalette = vi.fn();
    useWindowManager.setState({
      windows: [{ id: "w1", title: "fix-ci · claude", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }],
      focusedWindowId: "w1",
    });
    renderInStudio(<WebViewHost onOpenCommandPalette={onOpenCommandPalette} />);
    const event = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByRole("combobox", { name: "Search terminals, chats, files and actions" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /fix-ci · claude/ })).toBeInTheDocument();
    expect(onOpenCommandPalette).not.toHaveBeenCalled();
  });

  it("shows open windows as tabs: open = tab, minimized = background tab", () => {
    useWindowManager.setState({
      windows: [
        { id: "w1", title: "Terminal", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 },
        { id: "w2", title: "Notes", path: "apps/notes/index.html", x: 0, y: 0, width: 1, height: 1, minimized: true, zIndex: 2 },
      ],
      focusedWindowId: "w1",
    });
    renderInStudio(<WebViewHost />);
    expect(tabNames()).toEqual([expect.stringContaining("Terminal"), expect.stringContaining("All computers"), expect.stringContaining("Notes")]);
    expect(screen.getByRole("tab", { name: /^Terminal/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /^Notes/ })).toHaveAttribute("aria-selected", "false");
    expect(screen.getAllByTestId("surface").map((s) => s.textContent)).toEqual(["__terminal__:active", "apps/notes/index.html:bg"]);
  });

  it("leaving Studio for Canvas sets Desktop's mode and keeps Studio out of desktop-mode", async () => {
    renderInStudio(<WebViewHost />);
    expect(screen.queryByRole("radiogroup", { name: "View" })).toBeNull();
    await pickView("Canvas");
    expect(useDesktopMode.getState().mode).toBe("canvas");
    expect(screen.getByTestId("web-desktop")).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("matrix.studio.shell.v1") ?? "{}").state).toMatchObject({ active: false, lastNonStudioView: "canvas" });
  });

  // Both portal producers share the document's notification host while Studio is active.
  it("keeps concurrent Studio portal notices in the document notification stack", async () => {
    const { ShellNotificationPortal } = await import("../../shell/src/components/ShellNotificationPortal");
    const { Toaster } = await import("../../shell/src/components/ui/sonner");
    renderInStudio(<>
      <WebViewHost />
      <Toaster />
      <ShellNotificationPortal><div>first toast</div></ShellNotificationPortal>
      <ShellNotificationPortal><div>second toast</div></ShellNotificationPortal>
    </>);
    const stacks = screen.getAllByTestId("shell-notification-stack");
    expect(stacks).toHaveLength(1);
    expect(document.documentElement).toHaveAttribute("data-studio-active");
    expect(stacks[0]).toHaveClass("shell-notification-adaptive");
    expect(within(stacks[0]!).getByText("first toast")).toBeInTheDocument();
    expect(within(stacks[0]!).getByText("second toast")).toBeInTheDocument();
  });

  it("keeps Studio out of the launcher even when available and opens it through the view picker", async () => {
    const { DesktopViewMenu } = await import("@matrix-os/ui");
    render(<><WebViewHost /><DesktopViewMenu mode="desktop" onModeChange={vi.fn()} onShowDesktop={vi.fn()} /></>);
    expect(launch.buildWebDesktopLauncherApps([], "desktop", false).some((a) => a.path === "__studio__")).toBe(false);
    expect(useWebStudioShell.getState().available).toBe(true);
    const apps = launch.buildWebDesktopLauncherApps([], "desktop", useWebStudioShell.getState().available);
    expect(apps[0]?.name).toBe("Web Canvas");
    expect(apps.some((app) => app.path === "__studio__")).toBe(false);
    expect(launch.isOsViewDestinationPath("__studio__")).toBe(true);
    expect(launch.resolveWebDesktopBuiltInLaunch("__studio__")).toMatchObject({ kind: "os-view" });
    expect(screen.queryByTestId("web-studio")).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: "Workspace view" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Studio view" }));
    expect(screen.getByTestId("web-studio")).toBeInTheDocument();
    expect(useWindowManager.getState().windows).toHaveLength(0);
  });

  // Figma 3b.8 (integration lead QA): Apps is a Studio tab titled "Apps", as on Electron, not a full-page overlay.
  // Faults: Apps covering the tabs as a page; a second Apps click opening a duplicate tab instead of focusing it.
  it("the Apps rail item opens one Apps window and returns to it without replacing Notes", () => {
    useWindowManager.setState({ windows: [{ id: "w1", title: "Notes", path: "apps/notes/index.html", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: "w1" });
    renderInStudio(<WebViewHost />);
    fireEvent.click(studioRailButton("Apps"));
    expect(studioRailButton("Apps")).toHaveAttribute("aria-current", "page");
    expect(studioRailButton("Apps").querySelector("svg.lucide-layout-grid")).not.toBeNull();
    const appsId = useWindowManager.getState().focusedWindowId;
    expect(screen.queryByRole("button", { name: "apps page" })).toBeNull();
    fireEvent.click(studioRailButton("Studio"));
    expect(useWindowManager.getState().focusedWindowId).toBe("w1");
    fireEvent.click(studioRailButton("Apps"));
    expect(useWindowManager.getState().windows.map((w) => w.path)).toEqual(["apps/notes/index.html", "__apps__"]);
    expect(useWindowManager.getState().focusedWindowId).toBe(appsId);
  });

  it("Settings opens the real Settings overlay, and Apps opens as a tab beside the mounted tabs", () => {
    useWindowManager.setState({ windows: [{ id: "w1", title: "Notes", path: "apps/notes/index.html", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: "w1" });
    renderInStudio(<WebViewHost />);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByText("settings open")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Apps" }));
    expect(screen.getAllByTestId("surface").map((s) => s.textContent)).toEqual(["apps/notes/index.html:bg", "__apps__:active"]);
  });

  it("Apps round trip with no previous tab returns to All sessions and can reopen Apps", () => {
    useWindowManager.setState({ windows: [], focusedWindowId: null });
    render(<WebViewHost />);
    fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
    const rail = (name: string) => within(screen.getByRole("navigation", { name: "Studio" })).getByRole("button", { name });
    fireEvent.click(rail("Apps"));
    expect(screen.getByRole("complementary", { name: "Apps sidebar" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Sidebar scopes" })).toBeNull();
    expect(within(screen.getByRole("main")).getByText("Apps", { selector: ".st-lib-current-page" })).toBeVisible();
    fireEvent.click(rail("Studio"));
    expect(rail("Studio")).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("tree", { name: "Apps" })).toBeNull();
    expect(screen.getByRole("button", { name: /^All sessions/ })).toBeVisible();
    fireEvent.click(rail("Apps"));
    expect(screen.getByRole("tree", { name: "Apps" })).toBeVisible();
    expect(useWindowManager.getState().windows).toHaveLength(1);
  });

  it("Apps round trip replaces the sidebar without Store and returns to the prior tab", () => {
    useWindowManager.setState({ windows: [{ id: "notes", title: "Notes", path: "apps/notes/index.html", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: "notes" });
    renderInStudio(<WebViewHost />);
    const rail = (name: string) => within(screen.getByRole("navigation", { name: "Studio" })).getByRole("button", { name });
    fireEvent.click(rail("Apps"));
    expect(screen.getByRole("tree", { name: "Apps" })).toBeInTheDocument();
    fireEvent.click(rail("Studio"));
    expect(rail("Studio")).toHaveAttribute("aria-current", "page");
    expect(useWindowManager.getState().focusedWindowId).toBe("notes");
    expect(screen.queryByRole("tree", { name: "Apps" })).toBeNull();
    fireEvent.click(appsTab());
    expect(screen.getByRole("tree", { name: "Apps" })).toBeInTheDocument();
  });

  // D68: the Apps tab's home rail is Apps. Faults: the sidebar not showing the Apps pane while the Apps tab is
  // active, or keeping it after the owner moves to a tab with no rail.
  it("the sidebar shows the Apps pane while the Apps tab is active and Studio's sidebar on other tabs", async () => {
    const { registerSidebarPane } = await import("@matrix-os/ui/studio");
    const undoPane = registerSidebarPane({ id: "apps-test", railId: "apps", title: "Apps", component: () => <div>Apps pane</div> });
    try {
      useWindowManager.setState({ windows: [{ id: "w1", title: "Notes", path: "apps/notes/index.html", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: "w1" });
      renderInStudio(<WebViewHost />);
      const railButton = (name: string) => within(screen.getByRole("navigation", { name: "Studio" })).getByRole("button", { name });
      fireEvent.click(railButton("Apps"));
      expect(screen.getByText("Apps pane")).toBeInTheDocument();
      expect(railButton("Apps")).toHaveAttribute("aria-current", "page");
      fireEvent.click(railButton("Studio"));
      expect(useWindowManager.getState().focusedWindowId).toBe("w1");
      expect(screen.getByRole("complementary", { name: "Library" })).toBeInTheDocument();
      expect(screen.queryByText("Apps pane")).toBeNull();
      expect(railButton("Studio")).toHaveAttribute("aria-current", "page");
      fireEvent.click(railButton("Apps"));
      expect(screen.getByText("Apps pane")).toBeInTheDocument();
    } finally {
      cleanup();
      undoPane();
    }
  });

  // Figma 3g.1: with the lifecycle Settings frame, Settings replaces the session sidebar and covers the tabs;
  // the rail gear toggles it. Fault: Web Studio floated the legacy Settings window over Studio.
  it("hands Settings the sidebar and main pane, and the gear toggles it", () => {
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell,studio_v2_lifecycle");
    try {
      useWindowManager.setState({ windows: [{ id: "w1", title: "Notes", path: "apps/notes/index.html", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: "w1" });
      renderInStudio(<WebViewHost />);
      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
      expect(screen.getByText("studio slots")).toBeInTheDocument();
      expect(screen.getByTestId("surface").closest("[inert]")).not.toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
      expect(screen.queryByText("settings open")).toBeNull();
      expect(screen.getByTestId("surface").closest("[inert]")).toBeNull();
    } finally {
      vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell");
    }
  });

  it.each(["desktop", "canvas"] as const)("opens Organization settings from Team with no active org on Web %s", async (mode) => {
    const { registerRailItem, studioHost } = await import("@matrix-os/ui/studio");
    const { Users } = await import("lucide-react");
    const unregister = registerRailItem({
      id: "team", label: "Team", icon: Users,
      onSelect: () => studioHost.host.openSettings("organization"),
    });
    try {
      act(() => { useDesktopMode.getState().setMode(mode); });
      render(<WebViewHost />);
      fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
      fireEvent.click(screen.getByRole("button", { name: "Team" }));
      expect(screen.getByText("section:organization")).toBeVisible();
    } finally {
      cleanup();
      unregister();
    }
  });

  // Fault (D37): Team's registered sidebar pane was never rendered, so its navigation sat inside the tab
  // while the stale Computers pane kept the sidebar.
  it("the Team rail puts Team's registered pane in the sidebar; Studio brings Computers back", async () => {
    const { registerRailItem, registerSidebarPane } = await import("@matrix-os/ui/studio");
    const { Users } = await import("lucide-react");
    const undoRail = registerRailItem({ id: "team", label: "Team", icon: Users });
    const undoPane = registerSidebarPane({ id: "team", railId: "team", title: "Team", component: () => <div>Team people</div> });
    try {
      renderInStudio(<WebViewHost />);
      const computerScopes = () => within(screen.getByRole("complementary", { name: "Library" }))
        .getByRole("region", { name: "Computers", exact: true });
      expect(computerScopes()).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Team" }));
      const team = screen.getByRole("complementary", { name: "Team sidebar" });
      expect(within(team).getByText("Team people")).toBeVisible();
      expect(screen.queryByRole("region", { name: "Computers", exact: true })).toBeNull();
      expect(screen.getByRole("button", { name: "Team" })).toHaveAttribute("aria-current", "page");
      const directoryKey = () => fireEvent.keyDown(window, { key: "c", code: "KeyC", altKey: true });
      expect(directoryKey()).toBe(true);
      expect(screen.queryByRole("heading", { name: "Computers" })).toBeNull();
      expect(team).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Studio" }));
      expect(computerScopes()).toBeVisible();
      expect(screen.queryByRole("complementary", { name: "Team sidebar" })).not.toBeInTheDocument();
      expect(directoryKey()).toBe(false);
      expect(screen.getByRole("heading", { name: "Computers", level: 1 })).toBeVisible();
    } finally {
      cleanup();
      undoPane();
      undoRail();
    }
  });

  // Spec 2789 §19 (ENG-767). Fault: a restored shared-item window leaving the Computers pane instead of Team (where Shared
  // with me lives), the window getting no shared host (it would say "Open … in Studio"), or a reopen adding a window.
  it("a restored shared window selects the Team rail and re-authorizes; reopening the item uses that one window, a newer generation updates it", async () => {
    const { openStudioShared, parseStudioSharedPath, registerRailItem, registerSidebarPane, studioSharedPath, studioSharedRef } = await import("@matrix-os/ui/studio");
    const { Users } = await import("lucide-react");
    const undoRail = registerRailItem({ id: "team", label: "Team", icon: Users });
    const undoPane = registerSidebarPane({ id: "team", railId: "team", title: "Team", component: () => <div>Team people</div> });
    const locator = { scopeId: "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a", runtimeId: "vps:0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f", ownerId: "user_Owner", kind: "chat" as const, authorityGeneration: 3 };
    // The window layout a reload restores: the saved path carries the full ref.
    const path = studioSharedPath(studioSharedRef(locator)!)!;
    try {
      useWindowManager.setState({ windows: [{ id: "s1", title: "Shared item", path, x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: "s1" });
      renderInStudio(<WebViewHost />);
      expect(screen.getByText("Team people")).toBeInTheDocument();
      expect(within(screen.getByRole("navigation", { name: "Studio" })).getByRole("button", { name: "Team" })).toHaveAttribute("aria-current", "page");
      expect(screen.queryByRole("region", { name: "Open this shared item in Studio" })).toBeNull();
      // The restored window's surface runs the gate (the organization is still loading here) before anything else.
      expect(screen.getByRole("status", { name: "Opening shared chat" })).toBeInTheDocument();
      act(() => { openStudioShared(locator, { title: "Design review" }); openStudioShared(locator, { title: "Design review" }); });
      const shared = () => useWindowManager.getState().windows.filter((win) => parseStudioSharedPath(win.path));
      expect(shared()).toHaveLength(1);
      act(() => { openStudioShared({ ...locator, authorityGeneration: 5 }); });
      expect(shared()).toHaveLength(1);
      expect(shared()[0]!.id).toBe("s1");
      expect(parseStudioSharedPath(shared()[0]!.path)).toMatchObject({ authorityGeneration: 5 });
      expect(screen.getByRole("status", { name: "Opening shared chat" })).toBeInTheDocument();
    } finally {
      cleanup();
      undoPane();
      undoRail();
    }
  });

  // Inactive palette → "keeps registered Studio commands out of Web Desktop and Web Canvas palettes".
  it("keeps registered Studio commands out of Web Desktop and Web Canvas palettes", async () => {
    const { registerStudioCommand } = await import("@matrix-os/ui/studio");
    const { useCommandStore } = await import("../../shell/src/stores/commands");
    const previousMode = useDesktopMode.getState().mode;
    const run = vi.fn();
    const undo = registerStudioCommand({ id: "test.open-team", title: "Open Team", group: "Team", flag: "studio_v2", run });
    const commands = useCommandStore.getState();
    commands.register([{ id: "test:team-settings", label: "Team settings", group: "Actions", execute: vi.fn() }]);
    const scrollTo = HTMLElement.prototype.scrollTo;
    HTMLElement.prototype.scrollTo = vi.fn();
    const scrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    try {
      for (const mode of ["desktop", "canvas"] as const) {
        useDesktopMode.getState().setMode(mode);
        const view = render(<><WebViewHost /><CommandPalette open onOpenChange={vi.fn()} /></>);
        fireEvent.change(screen.getByPlaceholderText("Type a command or search…"), { target: { value: "Team" } });
        expect(await screen.findByRole("option", { name: "Team settings" })).toBeVisible();
        expect(screen.queryByRole("option", { name: "Open Team", exact: true })).toBeNull();
        expect(useCommandStore.getState().commands.has("studio:test.open-team")).toBe(false);
        view.unmount();
      }
      expect(run).not.toHaveBeenCalled();
    } finally {
      cleanup();
      HTMLElement.prototype.scrollTo = scrollTo;
      HTMLElement.prototype.scrollIntoView = scrollIntoView;
      commands.unregister(["test:team-settings"]);
      undo();
      useDesktopMode.getState().setMode(previousMode);
    }
  });

  it("the Web palette lists registered Studio commands, flag-aware (Studio view true)", async () => {
    const { registerStudioCommand } = await import("@matrix-os/ui/studio");
    const { useCommandStore } = await import("../../shell/src/stores/commands");
    const run = vi.fn();
    const undoOn = registerStudioCommand({ id: "team.open", title: "Open Team", group: "Team", keywords: ["people"], flag: "studio_v2", run });
    const undoOff = registerStudioCommand({ id: "hidden.cmd", title: "Hidden", group: "X", flag: "studio_v2_never", run: vi.fn() });
    try {
      const view = renderInStudio(<WebViewHost />);
      await waitFor(() => expect(useCommandStore.getState().commands.has("studio:team.open")).toBe(true));
      expect(useCommandStore.getState().commands.has("studio:hidden.cmd")).toBe(false);
      act(() => { useCommandStore.getState().commands.get("studio:team.open")!.execute(); });
      expect(run).toHaveBeenCalledTimes(1);
      view.unmount();
      expect(useCommandStore.getState().commands.has("studio:team.open")).toBe(false);
    } finally {
      undoOn();
      undoOff();
    }
  });

  it.each(["desktop", "canvas"] as const)("keeps the Web %s palette free of the Studio view switch and opens Studio by shortcut", async (mode) => {
    const { useCommandStore } = await import("../../shell/src/stores/commands");
    useDesktopMode.getState().setMode(mode);
    render(<WebViewHost />);
    expect(useCommandStore.getState().commands.has("view:studio")).toBe(false);
    enterStudio();
    expect(screen.getByTestId("web-studio")).toBeInTheDocument();
    expect(useCommandStore.getState().commands.has("view:studio")).toBe(false);
  });

  // Faults: Studio's palette loses the built-ins, and their launch links do nothing (Greptile #4105).
  // Faults: Terminal focusing a setup Terminal (typing goes to the wrong session); Connect Apps opening the wrong page.
  it("the palette's Terminal skips a setup Terminal, and Connect Apps opens Integrations", async () => {
    const { useCommandStore } = await import("../../shell/src/stores/commands");
    useWindowManager.setState({ windows: [{ id: "setup", title: "Terminal", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1, terminalPersistence: "ephemeral" }], focusedWindowId: "setup" });
    renderInStudio(<WebViewHost />);
    await waitFor(() => expect(useCommandStore.getState().commands.has("app:__plugins__")).toBe(true));
    act(() => { useCommandStore.getState().commands.get("app:__terminal__")!.execute(); });
    expect(useWindowManager.getState().windows).toHaveLength(2);
    expect(useWindowManager.getState().focusedWindowId).not.toBe("setup");
    act(() => { useCommandStore.getState().commands.get("app:__plugins__")!.execute(); });
    expect(screen.getByText("section:integrations")).toBeInTheDocument();
  });

  it("built-ins join the palette and open their surface; Settings opens the overlay, not a tab", async () => {
    const { useCommandStore } = await import("../../shell/src/stores/commands");
    renderInStudio(<WebViewHost />);
    await waitFor(() => expect(useCommandStore.getState().commands.has("app:__terminal__")).toBe(true));
    // Visual QA (studio-palette-no-files): typing "Files" must find Files.
    expect(useCommandStore.getState().commands.get("app:__file-browser__")?.label).toBe("Files");
    act(() => { useCommandStore.getState().commands.get("app:__terminal__")!.execute(); });
    expect(useWindowManager.getState().windows.map((w) => w.path)).toEqual(["__terminal__"]);
    act(() => { useCommandStore.getState().commands.get("app:__settings__")!.execute(); });
    expect(screen.getByText("settings open")).toBeInTheDocument();
    expect(useWindowManager.getState().windows.map((w) => w.path)).toEqual(["__terminal__"]);
  });

  it("Chat's provider-settings event opens Settings, and installed apps join the command palette", async () => {
    const { OPEN_PROVIDER_SETTINGS_EVENT } = await import("../../shell/src/lib/canonical-provider-setup");
    const { useCommandStore } = await import("../../shell/src/stores/commands");
    renderInStudio(<WebViewHost />);
    act(() => { window.dispatchEvent(new Event(OPEN_PROVIDER_SETTINGS_EVENT)); });
    expect(screen.getByText("settings open")).toBeInTheDocument();
    await waitFor(() => expect(useCommandStore.getState().commands.has("app:apps/notes/index.html")).toBe(true));
  });

  // Fault: Apps covering (and inerting) the tabs, so a numbered tab shortcut switched to a tab hidden under it.
  it("selecting a tab while the Apps tab is active shows that tab and keeps the Apps tab; nothing is inert", () => {
    useWindowManager.setState({ windows: [{ id: "w1", title: "Notes", path: "apps/notes/index.html", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: "w1" });
    const { container } = renderInStudio(<WebViewHost />);
    fireEvent.click(screen.getByRole("button", { name: "Apps" }));
    expect(container.querySelector(".st-page-covered")).not.toHaveAttribute("inert");
    const mac = /mac/i.test(navigator.platform);
    fireEvent.keyDown(window, { key: "1", code: "Digit1", metaKey: mac, ctrlKey: !mac });
    expect(screen.getByRole("tab", { name: /Notes/ })).toHaveAttribute("aria-selected", "true");
    expect(appsTab()).toHaveAttribute("aria-selected", "false");
  });

  // Fault: an unregistered or third-party view id reaching the Desktop/Canvas mode store (WS-2 launch gate).
  it("rejects an unregistered view id before changing the current Desktop or Studio view", () => {
    render(<WebViewHost />);
    const modeBefore = useDesktopMode.getState().mode;
    const invalidView = () => act(() => useWebStudioShell.getState().setView("acme-view" as never));
    invalidView();
    expect(screen.getByTestId("web-desktop")).toBeInTheDocument();
    enterStudio();
    invalidView();
    expect(screen.getByTestId("web-studio")).toBeInTheDocument();
    expect(useWebStudioShell.getState().lastNonStudioView).toBe("desktop");
    expect(useDesktopMode.getState().mode).toBe(modeBefore);
  });

  // Fault: the Web sheet advertising keys the browser keeps (Cmd+W, Cmd+T, Cmd+Shift+T), so users close the browser tab.
  it("the Web shortcut sheet leaves out browser-reserved keys", () => {
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
    renderInStudio(<WebViewHost />);
    fireEvent.keyDown(window, { key: "?" });
    const sheet = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getByText("Search Studio")).toBeInTheDocument();
    expect(within(sheet).getByText("New terminal").parentElement?.querySelector("kbd")).toHaveTextContent("⌥⇧T");
    const shortcuts = [...sheet.querySelectorAll("kbd")].map((key) => key.textContent);
    for (const reserved of ["⌘W", "⌘T", "⌘⇧T"]) expect(shortcuts).not.toContain(reserved);
  });

  // Fault: with every window minimized Studio showed tabs but no tab body.
  it("with every window minimized, Studio shows and restores the first tab", () => {
    useWindowManager.setState({ windows: [{ id: "w1", title: "Notes", path: "apps/notes/index.html", x: 0, y: 0, width: 1, height: 1, minimized: true, zIndex: 1 }], focusedWindowId: null });
    renderInStudio(<WebViewHost />);
    expect(screen.getByTestId("surface")).toHaveTextContent("apps/notes/index.html:active");
    expect(useWindowManager.getState().windows[0]!.minimized).toBe(false);
  });

  // Fault: chat titles and session names in the sidebar were recorded by session replay.
  it("the sidebar is excluded from session replay", () => {
    renderInStudio(<WebViewHost />);
    const library = screen.getByRole("complementary", { name: "Library" });
    expect(library).toHaveClass("ph-no-capture");
    fireEvent.click(within(library).getByRole("button", { name: /^All sessions/ }));
    const sessions = screen.getByRole("region", { name: "Sessions", exact: true });
    expect(sessions).toHaveClass("ph-no-capture");
  });

  // Slice 1c (Figma 97.9). Fault: the sidebar Inbox row missing its needs-you count, not opening an Inbox tab, the tab
  // not getting the host's sources (it would say "Open Studio…"), or an Inbox row not opening its terminal.
  it("the footer counts sessions that need you and the Inbox opens the exact terminal", async () => {
    const api = terminalSessions[0] as { visualStatus: string };
    api.visualStatus = "waiting";
    try {
      renderInStudio(<WebViewHost />);
      expect(screen.getByRole("button", { name: "1 need you" })).toBeVisible();
      await openInboxFromRail();
      expect(useWindowManager.getState().windows.map((w) => w.path)).toEqual(["__inbox__"]);
      expect(screen.getByRole("tab", { name: /Inbox/ })).toHaveAttribute("aria-selected", "true");
      expect(studioRailButton("More")).toHaveAttribute("aria-current", "page");
      expect(screen.getByRole("heading", { level: 1, name: "Inbox" })).toBeInTheDocument();
      openWebTerminalRef.mockClear();
      fireEvent.click(within(screen.getByRole("listitem", { name: /^api/ })).getByRole("button", { name: "Open" }));
      expect(openWebTerminalRef).toHaveBeenCalledWith("tws_a:tt_api");
    } finally {
      api.visualStatus = "idle";
    }
  });

  // WS-3 react-doctor. Fault: a fresh Inbox or scope page host object on every Studio render (typing in the sidebar
  // search) re-renders every Inbox and scope page consumer and restarts what they key on the host.
  it("keeps the Inbox and scope page host objects stable across an unrelated Studio render", async () => {
    renderInStudio(<WebViewHost />);
    await openInboxFromRail();
    const before = { inbox: hostProbe.inbox.at(-1), scope: hostProbe.scope.at(-1) };
    hostProbe.inbox.length = 0;
    hostProbe.scope.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    expect(hostProbe.inbox.length).toBeGreaterThan(0);
    expect(before.inbox).toBeTruthy();
    expect(hostProbe.inbox.every((host) => host === before.inbox)).toBe(true);
    expect(hostProbe.scope.every((host) => host === before.scope)).toBe(true);
    // Scope page rows get the Inbox's row actions from the same adapters (ENG-756).
    expect((before.scope as { rowActions?: unknown } | null)?.rowActions).toBe(before.inbox);
  });

  // Exact scope tabs and Space ref → "opens exact Library Computer and Project places and reopens the existing Space row"; classic scope-tab buttons and session tree are a surface removed.
  it("opens exact Library Computer and Project places and reopens the existing Space row", async () => {
    const { openStudioSpacePage } = await import("@matrix-os/ui/studio");
    const api = terminalSessions[0] as Record<string, unknown>;
    Object.assign(api, { project: "kiki", cwd: "code/kiki" });
    terminalProjects.list = [{ id: "p1", slug: "kiki", name: "kiki" }];
    try {
      const view = renderInStudio(<WebViewHost />);
      act(() => openStudioSpacePage({ spaceId: "proj:kiki", title: "kiki" }));
      expect(useWindowManager.getState().windows.map((w) => w.path)).toEqual(["__space__"]);
      expect(screen.getByRole("heading", { level: 1, name: "kiki" })).toBeInTheDocument();
      const scopeRows = within(screen.getByRole("list", { name: "Items in kiki" }));
      expect(scopeRows.getByText("Idle", { exact: true })).toBeVisible();
      openWebTerminalRef.mockClear();
      fireEvent.click(scopeRows.getByRole("button", { name: "Open" }));
      expect(openWebTerminalRef).toHaveBeenCalledExactlyOnceWith("tws_a:tt_api");

      const sidebar = within(screen.getByRole("complementary", { name: "Library" }));
      fireEvent.click(sidebar.getByRole("button", { name: "Main computer", exact: true }));
      const places = within(screen.getByRole("tablist", { name: "Open places" }));
      const computer = places.getByRole("tab", { name: "Computer · Main computer", selected: true });
      fireEvent.click(computer);
      expect(screen.getByRole("region", { name: "Main computer overview" })).toBeVisible();

      const projects = within(sidebar.getByRole("region", { name: "Projects" }));
      fireEvent.click(projects.getByRole("button", { name: "kiki", exact: true }));
      expect(places.getByRole("tab", { name: "Project · kiki", selected: true })).toBeVisible();
      const project = within(screen.getByRole("region", { name: "kiki overview" }));
      expect(project.getByRole("button", { name: /^api.*kiki/ })).toBeVisible();
      expect(project.queryByRole("button", { name: /^web.*Terminal/ })).toBeNull();
      fireEvent.click(within(project.getByRole("navigation", { name: "kiki sections" })).getByRole("button", { name: "Checkouts" }));
      expect(project.getByText("No checkouts reported.")).toBeVisible();

      view.unmount();
      terminalProjects.list = [{ id: "p1", slug: "kiki", name: "kiki", localPath: "/home/u/code/kiki" }];
      renderInStudio(<WebViewHost />);
      const library = within(screen.getByRole("complementary", { name: "Library" }));
      fireEvent.click(within(library.getByRole("region", { name: "Projects" })).getByRole("button", { name: "kiki", exact: true }));
      const checkout = within(screen.getByRole("region", { name: "kiki overview" }));
      fireEvent.click(within(checkout.getByRole("navigation", { name: "kiki sections" })).getByRole("button", { name: "Checkouts" }));
      expect(checkout.getByRole("button", { name: /Project root.*~\/code\/kiki/ })).toBeVisible();
    } finally {
      delete api.project;
      delete api.cwd;
      terminalProjects.list = [];
    }
  });

  it("targets the selected project from the session menu and shortcut without opening a global terminal", async () => {
    const project = { id: "proj_one", slug: "library", name: "Library" };
    terminalProjects.list = [project];
    try {
      renderInStudio(<WebViewHost />);
      fireEvent.click(within(screen.getByRole("region", { name: "Projects" })).getByText("Library"));
      openNewWebTerminal.mockClear();
      openWebTerminalInProject.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "New tab in Library" }));
      const menu = await screen.findByRole("dialog", { name: "New session" });
      fireEvent.click(within(menu).getByRole("button", { name: /^New terminal/ }));
      expect(openWebTerminalInProject).toHaveBeenCalledWith(project);
      fireEvent.keyDown(window, { altKey: true, shiftKey: true, code: "KeyT", key: "T" });
      expect(openWebTerminalInProject).toHaveBeenCalledTimes(2);
      expect(openNewWebTerminal).not.toHaveBeenCalled();
    } finally {
      terminalProjects.list = [];
    }
  });

  it("opens an owner-only empty Space and pins through the owner Space writer", async () => {
    const { getShellMatrixClient } = await import("../../shell/src/lib/matrix-client");
    const { StudioSpaceSchema } = await import("@matrix-os/contracts/studio");
    const { studioSidebarV1ScopeKey } = await import("@matrix-os/ui/studio/model");
    const ownerSpace = StudioSpaceSchema.parse({
      id: "c885cb0f-1aa1-46c8-b5d7-15f9b9fb527a", revision: 1, name: "Release planning",
      placement: { kind: "all" }, linkedProject: null, color: null, pinned: false,
      source: { kind: "created" }, updatedAt: "2026-12-11T12:00:00Z",
    });
    const spaces = getShellMatrixClient().studio.spaces;
    const list = vi.spyOn(spaces, "list").mockResolvedValue({ spaces: [ownerSpace] });
    const update = vi.spyOn(spaces, "update").mockResolvedValue({ ...ownerSpace, revision: 2, pinned: true });
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));
    try {
      renderInStudio(<WebViewHost cacheScope={{ userId: "user_web", runtimeScope: "", storageKey: "v1-space-page" }} sessionId="sess_web" />);
      const sidebar = within(screen.getByRole("region", { name: "Spaces", exact: true }));
      const place = await sidebar.findByRole("button", { name: "Release planning", exact: true });
      expect(place).toHaveAttribute("data-place-key", studioSidebarV1ScopeKey({ kind: "space", id: `user:${ownerSpace.id}` }));
      fireEvent.click(place);
      expect(await screen.findByRole("heading", { name: "Release planning", level: 1 })).toBeVisible();
      expect(screen.getByText("Add a session from any computer to get started.")).toBeVisible();
      expect(screen.getByRole("tab", { name: "Space · Release planning", selected: true })).toBeVisible();
      fireEvent.contextMenu(place);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Pin Space", exact: true }));
      await waitFor(() => expect(update).toHaveBeenCalledOnce());
      expect(update).toHaveBeenCalledExactlyOnceWith({ id: ownerSpace.id, baseRevision: 1, pinned: true }, expect.anything());
      fireEvent.contextMenu(sidebar.getByRole("button", { name: "Release planning", exact: true }));
      expect(await screen.findByRole("menuitem", { name: "Unpin Space", exact: true })).toBeVisible();
    } finally {
      list.mockRestore();
      update.mockRestore();
      fetcher.mockRestore();
    }
  });

  // Snapshot ordering and reopen → "orders and reopens sessions in Library inventory from a verified runtime snapshot"; the Older shelf and upper-pane shortcut are a surface removed.
  it("orders and reopens sessions in Library inventory from a verified runtime snapshot", async () => {
    const workspaceId = `tws_${"1".repeat(32)}`;
    const ref = (digit: string) => `${workspaceId}:tt_${digit.repeat(32)}`;
    const incarnation = `ti_${"1".repeat(32)}`;
    const gateway = window.location.origin;
    const lifetime = new AbortController();
    const binding: HostedWebTerminalBinding = {
      computerId: "computer:primary", kind: "hosted", generation: 42, documentGatewayUrl: gateway, gatewayUrl: `${gateway}/vm/owner/~runtime/primary`,
      signal: lifetime.signal, target: { ownerId: "owner", machineId: "main-machine", runtimeSlot: "primary" },
      request: vi.fn(), requestWhen: vi.fn(),
    };
    const source = createComputerBindingStore({ status: "bound", binding });
    const sockets: TerminalSocket[] = [];
    class TerminalSocket {
      onmessage?: (event: { data: string }) => void;
      constructor(readonly url: string) { sockets.push(this); }
      close() {}
    }
    vi.stubGlobal("WebSocket", TerminalSocket);
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (request) => String(request).endsWith("/api/auth/ws-token")
      ? Response.json({ token: "fixture-token", expiresAt: Date.now() + 60_000 })
      : new Response(null, { status: 404 }));
    const old = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const recent = new Date(Date.now() - 60_000).toISOString();
    const fixtures: WebTerminalSession[] = [
      { name: ref("1"), title: "Older agent", savedTabName: "Older agent", status: "active", visualStatus: "idle", incarnation, updatedAt: old },
      { name: ref("2"), title: "Recent agent", savedTabName: "Recent agent", status: "active", visualStatus: "idle", incarnation, updatedAt: recent },
      { name: ref("3"), title: "Working build", savedTabName: "Working build", status: "active", visualStatus: "idle", incarnation, updatedAt: recent },
      { name: ref("4"), title: "Approval pending", savedTabName: "Approval pending", status: "active", visualStatus: "idle", incarnation, updatedAt: old },
      { name: ref("5"), title: "Plain shell", savedTabName: "Plain shell", status: "active", visualStatus: "idle", incarnation, updatedAt: recent },
    ];
    terminalSessions.push(...fixtures);
    try {
      renderInStudio(<ComputerBindingContext.Provider value={source}><WebViewHost /></ComputerBindingContext.Provider>);
      await waitFor(() => expect(sockets.find(({ url }) => url.startsWith(`${binding.gatewayUrl.replace(/^http/, "ws")}/ws/terminal/events`))?.onmessage).toBeTypeOf("function"));
      const events = sockets.find(({ url }) => url.includes("/~runtime/primary/ws/terminal/events"))!;
      act(() => events.onmessage!({ data: JSON.stringify({ type: "snapshot", seq: 1, tabs: fixtures.map((terminal, index) => {
        const tabId = terminal.name.split(":")[1];
        return { ref: { workspaceId, tabId }, name: terminal.title, cwd: "projects", state: "live",
          ...(index === 2 ? { agentStatus: "working" } : index === 3 ? { agentStatus: "blocked" } : {}),
          sidebar: { incarnation, foreground: index === 4 ? { name: "zsh" } : { name: "claude", agent: "claude" },
            workspaceTab: { workspaceId, tabId, tabName: terminal.savedTabName } },
        };
      }) }) }));
      const library = within(screen.getByRole("complementary", { name: "Library" }));
      expect(library.getByRole("button", { name: "All computers", exact: true })).toHaveAttribute("aria-current", "page");
      fireEvent.click(library.getByRole("button", { name: /^All sessions/ }));
      const inventory = within(screen.getByRole("region", { name: "Sessions", exact: true }));
      const rows = inventory.getAllByRole("button", { name: /^(Approval pending|Working build|Recent agent|Older agent|Plain shell)/ });
      expect(rows.slice(0, 2).map(row => row.getAttribute("title"))).toEqual([
        expect.stringMatching(/^Approval pending · Needs you/), expect.stringMatching(/^Working build · Working/),
      ]);
      const recentRow = inventory.getByRole("button", { name: /^Recent agent.*Idle/ });
      const olderRow = inventory.getByRole("button", { name: /^Older agent.*Idle/ });
      expect(rows.indexOf(recentRow)).toBeLessThan(rows.indexOf(olderRow));
      expect(inventory.getByRole("button", { name: /^Plain shell/ })).toBeVisible();

      const idle = inventory.getByRole("button", { name: /^Idle \d+$/ });
      fireEvent.click(idle);
      expect(idle).toHaveAttribute("aria-expanded", "false");
      expect(olderRow).not.toBeInTheDocument();
      fireEvent.click(idle);
      openWebTerminalRef.mockClear();
      fireEvent.click(inventory.getByRole("button", { name: /^Older agent.*Idle/ }));
      expect(openWebTerminalRef).toHaveBeenCalledExactlyOnceWith(ref("1"));
    } finally {
      act(() => lifetime.abort());
      fetcher.mockRestore();
      vi.unstubAllGlobals();
      terminalSessions.splice(-fixtures.length);
    }
  });

  it("the existing Idle queue page reads the current sidebar sources", async () => {
    const { openStudioQueuePage } = await import("@matrix-os/ui/studio");
    renderInStudio(<WebViewHost />);
    act(() => openStudioQueuePage("idle"));
    expect(useWindowManager.getState().windows.map((w) => [w.path, w.title])).toEqual([["__queue__", "Idle"]]);
    expect(screen.getByRole("heading", { level: 1, name: "Idle" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Home›Status›Idle");
    expect(within(screen.getByRole("list", { name: "Idle" })).getAllByRole("listitem").map((item) => item.getAttribute("aria-label")?.split(",")[0]).sort()).toEqual(["api", "web"]);
  });

  it.each([
    { cover: "another Space", phase: "preflight" },
    { cover: "Settings", phase: "preflight" },
    { cover: "Settings", phase: "response" },
    { cover: "the default computer changes", phase: "response" },
    { cover: "the verified destination document", phase: "handoff" },
    { cover: "a different verified machine", phase: "handoff" },
  ])("keeps a Space folder result scoped to its computer with $cover during $phase", async ({ cover, phase }) => {
    const { WebComputerBindingProvider } = await import("../../shell/src/components/settings/sections/WebComputerBindingProvider");
    const { getShellMatrixClient } = await import("../../shell/src/lib/matrix-client");
    const { webWindowRef } = await import("../../shell/src/components/studio/web-studio-model");
    const { openStudioSpacePage } = await import("@matrix-os/ui/studio");
    const { StudioSpaceSchema } = await import("@matrix-os/contracts/studio");
    const { createWebFolder: realCreateWebFolder } = await vi.importActual<typeof import("../../shell/src/lib/web-new-project")>("@/lib/web-new-project");
    const priorUrl = window.location.href;
    const priorFetch = globalThis.fetch;
    const priorFlags = process.env.NEXT_PUBLIC_MATRIX_FLAGS;
    const handoff = phase === "handoff";
    const wrongMachine = cover === "a different verified machine";
    const rootDocument = cover === "the default computer changes" || handoff;
    const runtimeSlot = rootDocument ? "primary" : "owned-12345678";
    const gatewayPath = `/vm/space-check/~runtime/${runtimeSlot}`;
    const documentGatewayPath = rootDocument ? "" : gatewayPath;
    const ownerId = "user_web";
    const runtime = { kind: "runtime", runtimeSlot };
    const folder = "projects/linked";
    const first = StudioSpaceSchema.parse({
      id: "c885cb0f-1aa1-46c8-b5d7-15f9b9fb527a", revision: 1, name: "Release planning",
      placement: { kind: "computer", computer: runtime }, linkedProject: { folder: { computer: runtime, path: folder } },
      color: null, pinned: false, source: { kind: "created" }, updatedAt: "2026-12-11T12:00:00Z",
    });
    const second = StudioSpaceSchema.parse({ ...first, id: "f3f53f4f-79a1-4a2f-9f06-2c6bb1d45a15", name: "Notes", linkedProject: null });
    const spaces = getShellMatrixClient().studio.spaces;
    const list = vi.spyOn(spaces, "list").mockResolvedValue({ spaces: [first, second] });
    const members = vi.spyOn(spaces, "members").mockResolvedValue({ memberships: [] });
    const preflight = Promise.withResolvers<Response>();
    const postResponse = Promise.withResolvers<void>();
    let holdPreflight = false;
    let holdResult = phase === "response" || handoff;
    let preflightSignal: AbortSignal | undefined;
    const rootHandle = () => document.cookie.includes("step12_route=other") ? "space-other" : "space-check";
    const runtimeInfo = (handle = "space-check", machineId = `${handle}-machine`) => Response.json({
      runtime: { handle, runtimeSlot: runtime.runtimeSlot, machineId },
    });
    const writes: Array<{ path: string; body: { name: string; parent: string } }> = [];
    const metadata: Array<{ path: string; folder: string | null }> = [];
    const fileReads: Array<{ path: string; folder: string | null }> = [];
    const fetchBoundary = async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(new URL(String(input), window.location.origin), init);
      const { pathname, searchParams } = new URL(request.url);
      if (pathname === documentGatewayPath + "/api/system/info" && request.method === "GET") {
        if (holdPreflight) {
          holdPreflight = false;
          preflightSignal = init?.signal ?? undefined;
          return preflight.promise;
        }
        return runtimeInfo(rootDocument ? rootHandle() : undefined);
      }
      if (pathname === gatewayPath + "/api/system/info" && request.method === "GET") {
        return wrongMachine ? runtimeInfo("space-check", "replacement-machine") : runtimeInfo();
      }
      if (pathname.endsWith("/api/projects/mkdir") && request.method === "POST") {
        const body = await request.json() as { name: string; parent: string };
        writes.push({ path: pathname, body });
        if (holdResult) {
          holdResult = false;
          await postResponse.promise;
        }
        return Response.json({ path: `${body.parent}/${body.name}` });
      }
      if (pathname.endsWith("/api/projects/folder-metadata")) {
        metadata.push({ path: pathname, folder: searchParams.get("path") });
        return Response.json({ path: searchParams.get("path"), hasMetadata: false, tabs: [] });
      }
      if (pathname.endsWith("/api/files/list")) {
        fileReads.push({ path: pathname, folder: searchParams.get("path") });
        return Response.json({ path: searchParams.get("path"), entries: [], nextCursor: null });
      }
      return new Response(null, { status: 404 });
    };
    const session = { key: "sess_web", isCurrent: () => true, token: async () => "fixture-token" };
    window.history.replaceState(null, "", rootDocument ? "/" : `/vm/space-check?runtime=${runtime.runtimeSlot}`);
    if (rootDocument) document.cookie = "step12_route=main; path=/";
    vi.stubGlobal("fetch", fetchBoundary);
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", (priorFlags ?? "") + ",studio_v2_lifecycle");
    navigateCreatedFolder.mockClear();
    createWebFolder.mockImplementationOnce(realCreateWebFolder).mockImplementationOnce(realCreateWebFolder);
    const presenter = (route: string) => <WebComputerBindingProvider gatewayUrl={window.location.origin + route} ownerId={ownerId} session={session}>
      <WebViewHost cacheScope={{ userId: ownerId, runtimeScope: route, storageKey: "step12-web" }} sessionId={session.key} />
    </WebComputerBindingProvider>;
    let view = renderInStudio(presenter(documentGatewayPath));
    const openSpace = (space: typeof first) => act(() => openStudioSpacePage({ spaceId: `user:${space.id}`, title: space.name }));
    const submitFolder = async (name: string) => {
      fireEvent.click(await screen.findByRole("button", { name: "New folder" }));
      const editor = screen.getByRole("textbox", { name: "Folder name" });
      fireEvent.change(editor, { target: { value: name } });
      fireEvent.keyDown(editor, { key: "Enter" });
      return editor;
    };
    try {
      openSpace(first);
      await screen.findByRole("heading", { name: first.name, level: 1 });
      holdPreflight = phase === "preflight";
      const requestedName = handoff ? "bound-folder" : "stale-folder";
      const editor = await submitFolder(requestedName);
      if (phase === "preflight") await waitFor(() => expect(preflightSignal).toBeInstanceOf(AbortSignal));
      else await waitFor(() => expect(writes).toHaveLength(1));
      if (cover === "Settings") {
        fireEvent.click(screen.getByRole("button", { name: "Settings" }));
        expect(screen.getByText("studio slots")).toBeInTheDocument();
        expect(document.querySelector(".st-page-covered")).toHaveAttribute("inert");
      } else if (rootDocument) {
        expect(window.location.pathname).toBe("/");
        if (!handoff) document.cookie = "step12_route=other; path=/";
      } else {
        openSpace(second);
        await screen.findByRole("heading", { name: second.name, level: 1 });
      }
      await act(async () => { preflight.resolve(runtimeInfo()); postResponse.resolve(); });
      const staleWrites = phase === "preflight" ? [] : [{ path: gatewayPath + "/api/projects/mkdir",
        body: expect.objectContaining({ name: requestedName, parent: folder }) }];
      expect(writes).toEqual(staleWrites);
      expect(useWindowManager.getState().windows.some(({ path }) => path === "__folder__")).toBe(false);
      if (handoff) {
        await waitFor(() => expect(navigateCreatedFolder).toHaveBeenCalledOnce());
        const [destination] = navigateCreatedFolder.mock.calls[0]!;
        const address = new URL(destination, window.location.origin);
        expect(address.pathname).toBe("/vm/space-check");
        expect(address.searchParams.get("runtime")).toBe("primary");
        expect(address.searchParams.get("openCreatedFolder")).toMatch(/^[a-f0-9-]{36}$/);
        expect(destination).not.toContain(requestedName);

        view.unmount();
        useWindowManager.setState({ windows: [], focusedWindowId: null });
        document.cookie = "step12_route=other; path=/";
        window.history.replaceState(null, "", destination);
        startup.settled = true;
        view = renderInStudio(presenter(gatewayPath));
        await waitFor(() => expect(window.location.search).toBe("?runtime=primary"));
        expect(window.sessionStorage.getItem("matrix:studio:created-folder")).toBeNull();
        if (wrongMachine) {
          expect(metadata).toEqual([]);
          expect(useWindowManager.getState().windows.some(({ path }) => path === "__folder__")).toBe(false);
          return;
        }
        await screen.findByRole("heading", { name: requestedName, level: 1 });
        expect(webWindowRef("__folder__", "local")).toMatchObject({
          computerId: "computer:primary", params: { path: `${folder}/${requestedName}` },
        });
        expect(metadata).toEqual([{ path: gatewayPath + "/api/projects/folder-metadata", folder: `${folder}/${requestedName}` }]);
        await waitFor(() => expect(fileReads).toContainEqual({ path: gatewayPath + "/api/files/list", folder: `${folder}/${requestedName}` }));
        fireEvent.click(screen.getByRole("button", { name: "New", exact: true }));
        const child = screen.getByRole("textbox", { name: "Folder name" });
        fireEvent.change(child, { target: { value: "child-folder" } });
        fireEvent.keyDown(child, { key: "Enter" });
        await screen.findByRole("heading", { name: "child-folder", level: 1 });
        expect(writes).toEqual([...staleWrites, { path: gatewayPath + "/api/projects/mkdir",
          body: expect.objectContaining({ name: "child-folder", parent: `${folder}/${requestedName}` }) }]);
        expect(navigateCreatedFolder).toHaveBeenCalledOnce();
        return;
      }
      expect(navigateCreatedFolder).not.toHaveBeenCalled();
      if (rootDocument) {
        expect(metadata).toEqual([]);
        expect(screen.getByRole("heading", { name: first.name, level: 1 })).toBeVisible();
        return;
      }
      expect(editor).not.toBeInTheDocument();
      if (phase === "preflight") expect(preflightSignal?.aborted).toBe(true);

      if (cover === "Settings") fireEvent.click(screen.getByRole("button", { name: "Settings" }));
      else openSpace(first);
      await submitFolder("fresh-folder");
      await screen.findByRole("heading", { name: "fresh-folder", level: 1 });
      expect(writes).toEqual([...staleWrites, { path: gatewayPath + "/api/projects/mkdir",
        body: expect.objectContaining({ name: "fresh-folder", parent: folder }) }]);
      expect(webWindowRef("__folder__", "local")).toMatchObject({
        kind: "builtin", computerId: "computer:primary", params: { path: folder + "/fresh-folder" },
      });
      expect(metadata).toContainEqual({ path: gatewayPath + "/api/projects/folder-metadata", folder: folder + "/fresh-folder" });
    } finally {
      preflight.resolve(runtimeInfo());
      postResponse.resolve();
      view.unmount();
      startup.settled = false;
      createWebFolder.mockReset();
      list.mockRestore();
      members.mockRestore();
      vi.stubGlobal("fetch", priorFetch);
      vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", priorFlags);
      if (rootDocument) document.cookie = "step12_route=; path=/; max-age=0";
      window.sessionStorage.removeItem("matrix:studio:created-folder");
      window.history.replaceState(null, "", priorUrl);
    }
  });

  // Fault: project Chat in Studio had no navigation provider, so Files/MCP-settings handoffs were dead.
  // Figma 4.3/4.4 (fid-polish): Agents opened as a tab under the computer sidebar instead of a full page.
  // Registered full-page recovery → "returns from a registered page to the prior Library session by Back or the rail"; the classic sidebar and Open tabs strip are a surface removed.
  it("returns from a registered page to the prior Library session by Back or the rail", async () => {
    const { registerRailItem, registerTabSurface, STUDIO_RAIL_ICONS, studioHost } = await import("@matrix-os/ui/studio");
    const releaseRail = registerRailItem({ id: "page-rail", label: "Page rail", icon: STUDIO_RAIL_ICONS.agents });
    const releaseSurface = registerTabSurface({ id: "builtin:__page-test__", kind: "builtin", path: "__page-test__", title: "Page test", railId: "page-rail", page: true, component: () => null });
    const releaseOtherRail = registerRailItem({ id: "rabbit-test", label: "Rabbit test", icon: STUDIO_RAIL_ICONS.rabbits,
      onSelect: () => studioHost.host.openTab({ kind: "builtin", computerId: "local", path: "__rabbit-test__" }, { title: "Rabbit test" }) });
    try {
      useWindowManager.setState({ windows: [{ id: "t1", title: "First", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: "t1" });
      renderInStudio(<WebViewHost />);
      const sessionTab = within(screen.getByRole("tablist", { name: "Session tabs" })).getByRole("tab", { name: /^First/ });
      const openPage = () => act(() => { studioHost.host.openTab({ kind: "builtin", computerId: "computer:primary", path: "__page-test__" }); });
      const expectRestored = () => {
        expect(useWindowManager.getState().focusedWindowId).toBe("t1");
        expect(sessionTab).toHaveAttribute("aria-selected", "true");
        expect(screen.getByRole("complementary", { name: "Library" })).toBeVisible();
        expect(studioRailButton("Studio")).toHaveAttribute("aria-current", "page");
      };
      openPage();
      expect(studioRailButton("Page rail")).toHaveAttribute("aria-current", "page");
      expect(studioRailButton("Studio")).not.toHaveAttribute("aria-current");
      expect(sessionTab).toHaveAttribute("aria-selected", "false");

      fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
      expectRestored();

      openPage();
      fireEvent.click(studioRailButton("Studio"));
      expectRestored();

      openPage();
      fireEvent.click(studioRailButton("Rabbit test"));
      const state = useWindowManager.getState();
      expect(state.windows.find((win) => win.id === state.focusedWindowId)?.path).toBe("__rabbit-test__");
    } finally {
      cleanup();
      releaseOtherRail();
      releaseSurface();
      releaseRail();
    }
  });

  it("provides project Chat navigation: MCP settings opens Integrations, Files opens a Files tab", () => {
    useWindowManager.setState({ windows: [{ id: "c1", title: "Chat", path: "__chat__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: "c1" });
    renderInStudio(<WebViewHost />);
    fireEvent.click(screen.getByRole("button", { name: "nav mcp" }));
    expect(screen.getByText("section:integrations")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "nav files" }));
    expect(useWindowManager.getState().windows.map((w) => w.path)).toContain("__file-browser__");
  });

  // Fault (bugs/ws3-phase1-tests-ci-project-context.md): Web's Open File ignored both the path and the computer,
  // so a Tests & CI failure on another computer opened Files here, and one on this computer opened no file.
  it("Open File opens the path in Preview on this page's computer and refuses another computer", async () => {
    const { studioHost } = await import("@matrix-os/ui/studio");
    const { usePreviewWindow } = await import("../../shell/src/hooks/usePreviewWindow");
    usePreviewWindow.setState({ tabs: [], activeTabId: null });
    renderInStudio(<WebViewHost />);
    act(() => { studioHost.host.openFile?.("computer:primary", "projects/matrix-os/README.md"); });
    expect(usePreviewWindow.getState().tabs).toHaveLength(0);
    expect(useWindowManager.getState().windows.map((w) => w.path)).not.toContain("__preview-window__");
    act(() => { studioHost.host.openFile?.("computer:staging", "projects/matrix-os/README.md"); });
    expect(usePreviewWindow.getState().tabs.map((tab) => tab.path)).toEqual(["projects/matrix-os/README.md"]);
    expect(useWindowManager.getState().windows.map((w) => w.path)).toContain("__preview-window__");
  });

  // Apps owns its sidebar. After returning to Studio, both terminal entry points must leave Apps open.
  it("reopening a session and starting a new terminal leave the Apps window open", () => {
    useWindowManager.setState({ windows: [
      { id: "t1", title: "api", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 },
      { id: "w1", title: "Notes", path: "apps/notes/index.html", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 2 },
    ], focusedWindowId: "w1" });
    renderInStudio(<WebViewHost />);
    fireEvent.click(studioRailButton("Apps"));
    expect(studioRailButton("Apps")).toHaveAttribute("aria-current", "page");
    const appsId = useWindowManager.getState().focusedWindowId;
    fireEvent.click(studioRailButton("Studio"));
    fireEvent.click(screen.getByRole("button", { name: /^All sessions/ }));
    const sessions = within(screen.getByRole("region", { name: "Sessions", exact: true }));
    fireEvent.click(sessions.getByRole("button", { name: /^api/ }));
    // The row attaches its real terminal (workspaceId:tabId) in a Terminal tab.
    expect(openWebTerminalRef).toHaveBeenCalledWith("tws_a:tt_api");
    fireEvent.click(studioRailButton("Apps"));
    fireEvent.click(studioRailButton("Studio"));
    openNewWebTerminal.mockClear();
    const sidebar = within(screen.getByRole("complementary", { name: "Library", exact: true }));
    fireEvent.click(sidebar.getByRole("button", { name: /^New terminal/ }));
    expect(screen.getByRole("tab", { name: /api/ })).toHaveAttribute("aria-selected", "true");
    expect(studioRailButton("Apps")).not.toHaveAttribute("aria-current");
    expect(useWindowManager.getState().windows.find(({ path }) => path === "__apps__")?.id).toBe(appsId);
    // New terminal starts a new terminal in the Terminal tab instead of reattaching the last one.
    expect(openNewWebTerminal).toHaveBeenCalledOnce();
  });

  it("Alt+Shift+W sends a pane close to the active terminal without removing its window", () => {
    useWindowManager.setState({ windows: [{ id: "split-window", title: "Terminal", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: "split-window" });
    renderInStudio(<WebViewHost />);
    const requested: string[] = [];
    const onRequest = (event: Event) => requested.push((event as CustomEvent<string>).detail);
    window.addEventListener("matrix:studio-close-focused-pane", onRequest);
    try {
      fireEvent.keyDown(window, { code: "KeyW", key: "W", altKey: true, shiftKey: true });
      expect(useWindowManager.getState().windows.map((w) => w.id)).toContain("split-window");
      expect(requested).toEqual(["split-window"]);
    } finally {
      window.removeEventListener("matrix:studio-close-focused-pane", onRequest);
    }
  });

  it("uses the mounted Studio launch controls to open a plain shell", async () => {
    const { ComputerBindingContext, createComputerBindingStore } = await import("@matrix-os/ui/computers");
    const store = createComputerBindingStore({ status: "connecting", computerId: "gw" });
    openNewWebTerminal.mockClear();
    renderInStudio(<ComputerBindingContext.Provider value={store}><WebViewHost /></ComputerBindingContext.Provider>);

    fireEvent.click(screen.getByRole("button", { name: /^All sessions/ }));
    const sessions = screen.getByRole("region", { name: "Sessions", exact: true });
    fireEvent.click(within(sessions).getByRole("button", { name: "New session" }));
    const menu = await screen.findByRole("dialog", { name: "New session" });
    fireEvent.click(within(menu).getByRole("button", { name: /^New terminal/ }));

    expect(openNewWebTerminal).toHaveBeenCalledOnce();
    expect(useWindowManager.getState().windows.map((entry) => entry.path)).toContain("__terminal__");
  });

  // Fault: the row menu read the terminals after the first render, so right-clicking a terminal row showed nothing.
  it("right-clicking a terminal row opens its menu on the first try", async () => {
    renderInStudio(<WebViewHost />);
    fireEvent.click(screen.getByRole("button", { name: /^All sessions/ }));
    const sessions = screen.getByRole("region", { name: "Sessions", exact: true });
    const row = within(sessions).getByRole("button", { name: /^api/ });
    fireEvent.contextMenu(row);
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: /Open in new tab/ })).toBeInTheDocument();
  });

  it("uses each window's attached pane for its tab and preserves shared and setup labels", () => {
    const ids = ["one", "two", "shared", "setup"];
    const windows = ids.map((id) => ({ id, title: `Window ${id}`, path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }));
    useWindowManager.setState({ windows: windows.map((win) => win.id === "shared" ? { ...win, sharedTerminalScopeId: "shared-room" }
      : win.id === "setup" ? { ...win, terminalPersistence: "ephemeral" } : win), focusedWindowId: "one" });
    const pane = (n: string, cwd: string) => ({ terminalRef: `tws_${"1".repeat(32)}:tt_${n.repeat(32)}`, cwd });
    renderInStudio(<WebViewHost />);
    fireEvent.click(screen.getByRole("button", { name: /^All sessions/ }));
    fireEvent.click(within(screen.getByRole("region", { name: "Sessions", exact: true })).getByRole("button", { name: /^web/ }));
    expect(screen.getByRole("tab", { name: /^Window shared/ })).toBeVisible();
    expect(screen.getByRole("tab", { name: /^Window setup/ })).toBeVisible();
    act(() => {
      const snapshots = useWebPaneSnapshots.getState();
      snapshots.publish("one", [], pane("1", "projects/alpha"));
      snapshots.publish("two", [], pane("2", "projects/beta"));
      snapshots.publish("shared", [], pane("1", "projects/private"));
      snapshots.publish("setup", [], pane("1", "projects/private"));
    });
    expect(screen.getByRole("tab", { name: /^alpha/ })).toBeVisible();
    const untouched = screen.getByRole("tab", { name: /^beta/ });
    act(() => useWebPaneSnapshots.getState().publish("one", [], pane("3", "projects/split-child")));
    expect(screen.getByRole("tab", { name: /^split-child/ })).toBeVisible();
    expect(screen.getByRole("tab", { name: /^beta/ })).toBe(untouched);
    expect(screen.getByRole("tab", { name: /^Window shared/ })).toBeVisible();
    expect(screen.getByRole("tab", { name: /^Window setup/ })).toBeVisible();
    act(() => { for (const id of ids) useWebPaneSnapshots.getState().clear(id); });
  });

  it("keeps the mounted listed folder after a cwd event from a replaced incarnation", () => {
    const ref = { workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}` };
    const id = `${ref.workspaceId}:${ref.tabId}`;
    const incarnation = `ti_${"3".repeat(32)}`;
    const updatedAt = new Date().toISOString();
    terminalSessions.push({ name: id, title: "Terminal", savedTabName: "Terminal", status: "active", incarnation, cwd: "projects/start",
      currentFolder: { cwd: "projects/current", incarnation, updatedAt } });
    try {
      renderInStudio(<WebViewHost />);
      fireEvent.click(screen.getByRole("button", { name: /^All sessions/ }));
      const sessions = within(screen.getByRole("region", { name: "Sessions", exact: true }));
      expect(sessions.getByRole("button", { name: /^current/ })).toBeVisible();
      act(() => useTerminalAgentEvents.setState({ tabs: {
        [id]: { ref, cwd: "", state: "live", name: "live", currentFolder: {
          cwd: "projects/stale", incarnation: `ti_${"4".repeat(32)}`, updatedAt,
        } },
      } }));
      expect(sessions.getByRole("button", { name: /^current/ })).toBeVisible();
      expect(sessions.queryByRole("button", { name: /^stale/ })).toBeNull();
    } finally { terminalSessions.pop(); }
  });

  // Herdr keymap (spec 2706): Cmd+] opens the next terminal in sidebar order (Ctrl+Shift+] off macOS), even from a terminal.
  it("Cmd+] / Ctrl+Shift+] opens the next real terminal in sidebar order", () => {
    openWebTerminalRef.mockClear();
    renderInStudio(<WebViewHost />);
    const mac = /mac/i.test(navigator.platform);
    fireEvent.keyDown(window, { code: "BracketRight", key: "]", metaKey: mac, ctrlKey: !mac, shiftKey: !mac });
    expect(openWebTerminalRef).toHaveBeenLastCalledWith("tws_a:tt_api");
    fireEvent.keyDown(window, { code: "BracketRight", key: "]", metaKey: mac, ctrlKey: !mac, shiftKey: !mac, altKey: true });
    expect(openWebTerminalRef).toHaveBeenCalledTimes(1);
  });

  // WS-16 (requests/ws16-ws3-growth-banner-host.md): growth surfaces bind to this host's own gateway (the selected VM
  // prefix kept) and are registered again for a new signed-in owner, so a previous owner's state is never reused.
  // Faults: the side-effect registration's same-origin client, one registration surviving an owner switch.
  it("registers growth surfaces with this host's gateway client, again for a new owner", () => {
    growth.registered.length = 0; growth.unregistered = 0;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = rtlRender(<QueryClientProvider client={client}><WebViewHost cacheScope={{ userId: "user_a" } as never} /></QueryClientProvider>);
    enterStudio();
    expect(growth.registered).toEqual([{ baseUrl: `${window.location.origin}` }]);
    view.rerender(<QueryClientProvider client={client}><WebViewHost cacheScope={{ userId: "user_b" } as never} /></QueryClientProvider>);
    expect(growth.registered).toHaveLength(2);
    expect(growth.unregistered).toBe(1);
    view.unmount();
    expect(growth.unregistered).toBe(2);
  });

  // Fault (WS-3 receipt ws3-51 on stable c9de78e566): the sidebar listed Main and a paired machine, the status bar
  // said "1 computer". The status bar counts the computers the sidebar lists.
  // Figma section 89 (3435:237907, t1jb): with one computer the status bar names it, not "1 computer".
  it("with one computer the status bar names it", () => {
    renderInStudio(<WebViewHost />);
    const bar = screen.getByRole("contentinfo");
    expect(bar).toHaveTextContent("Main computer");
    expect(bar).not.toHaveTextContent("1 computer");
  });

  it("the status bar counts the paired machines the sidebar lists", async () => {
    pairedNodes.list = [{ id: "node:n1", label: "build-box", kind: "ssh", connection: "connected", meta: "ssh", projects: [] }];
    try {
      renderInStudio(<WebViewHost />);
      expect(screen.getAllByText("build-box").length).toBeGreaterThan(0);
      expect(screen.getByText(/^2 computers/)).toBeInTheDocument();
    } finally {
      pairedNodes.list = [];
    }
  });

  // Fault (WS-9 via t1jb on QA 74ef1ae420): the palette's "Toggle right panel" did nothing; only Ctrl+Alt+B opened it.
  it("the palette's Toggle right panel runs the same toggle as Ctrl+Alt+B", () => {
    renderInStudio(<WebViewHost />);
    const mac = /mac/i.test(navigator.platform);
    const open = useWebStudioShell.getState().layout.rightPanel.open;
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", bubbles: true, cancelable: true, ...(mac ? { metaKey: true } : { ctrlKey: true, shiftKey: true }) })); });
    fireEvent.click(screen.getByRole("option", { name: /Toggle right panel/ }));
    expect(useWebStudioShell.getState().layout.rightPanel.open).toBe(!open);
  });

  // t14m: every Studio chord is the app's before a focused terminal; off macOS bare Ctrl keys stay the shell's.
  // Fault: Ctrl/Cmd+Alt+B, the sidebar or the palette swallowed by xterm, or Studio stealing Ctrl+B / Ctrl+K from the shell.
  it("Studio chords win over a focused terminal, and bare Ctrl keys reach the shell off macOS", () => {
    renderInStudio(<WebViewHost />);
    const mac = /mac/i.test(navigator.platform);
    // A stand-in for xterm: it takes every key that reaches it, as the real terminal does.
    const terminal = document.createElement("div");
    terminal.className = "xterm";
    const reached: string[] = [];
    terminal.addEventListener("keydown", (event) => { reached.push(event.code); event.stopPropagation(); event.preventDefault(); });
    document.body.appendChild(terminal);
    const press = (code: string, mods: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", { code, key: code.slice(3).toLowerCase(), bubbles: true, cancelable: true, ...mods });
      act(() => { terminal.dispatchEvent(event); });
      return event;
    };
    const panelOpen = useWebStudioShell.getState().layout.rightPanel.open;
    press("KeyB", { metaKey: mac, ctrlKey: !mac, altKey: true });
    expect(useWebStudioShell.getState().layout.rightPanel.open).toBe(!panelOpen);
    const collapsed = useWebStudioShell.getState().layout.sidebarCollapsed;
    press("KeyB", mac ? { metaKey: true } : { ctrlKey: true, shiftKey: true });
    expect(useWebStudioShell.getState().layout.sidebarCollapsed).toBe(!collapsed);
    press("KeyK", mac ? { metaKey: true } : { ctrlKey: true, shiftKey: true });
    expect(screen.getByRole("combobox", { name: "Search terminals, chats, files and actions" })).toBeInTheDocument();
    expect(reached).toEqual([]);
    if (!mac) {
      press("KeyB", { ctrlKey: true });
      press("KeyK", { ctrlKey: true });
      expect(reached).toEqual(["KeyB", "KeyK"]);
      expect(useWebStudioShell.getState().layout.sidebarCollapsed).toBe(!collapsed);
    }
    terminal.remove();
  });

  // Fault: the palette focusing an already-open app left Apps covering it.
  it("any focus change (e.g. the palette focusing an open app) shows that tab and keeps the Apps tab", () => {
    useWindowManager.setState({ windows: [
      { id: "w1", title: "Notes", path: "apps/notes/index.html", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 },
      { id: "w2", title: "Files", path: "__file-browser__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 2 },
    ], focusedWindowId: "w1" });
    renderInStudio(<WebViewHost />);
    fireEvent.click(studioRailButton("Apps"));
    expect(studioRailButton("Apps")).toHaveAttribute("aria-current", "page");
    act(() => { useWindowManager.getState().restoreAndFocusWindow("w2"); });
    expect(screen.getAllByTestId("surface").map((s) => s.textContent)).toEqual(["apps/notes/index.html:bg", "__file-browser__:active", "__apps__:bg"]);
  });

  // Parity gap (Electron has it): Web Studio's empty state had no setup checklist. Facts come only from
  // observed events: always signed in on Web, connected, a terminal opened.
  // No-window setup checklist, observed fact ticks, and progress count: surface removed.

  // Figma 99.1 (fid-team): Web Studio provides the folder page's host, so a __folder__ tab shows the page, not the
  // "Open this folder in Studio" fallback that Web Desktop/Canvas get.
  it("a folder page tab renders the folder page from Web Studio's host", async () => {
    const { openFolderPage } = await import("@matrix-os/ui/studio");
    renderInStudio(<WebViewHost />);
    act(() => openFolderPage({ computerId: "computer:primary", path: "code/kiki-tools" }));
    expect(await screen.findByRole("heading", { level: 1, name: "kiki-tools" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Open this folder in Studio" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open terminal here" })).toBeInTheDocument();
  });

  it("opening another project's same-named folder updates its path and files and resets to Files", async () => {
    const { openFolderPage } = await import("@matrix-os/ui/studio");
    const first = "projects/fid-j5/repo";
    const second = "projects/kiki/repo";
    const previousFetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), "http://localhost");
      const path = url.searchParams.get("path");
      if (url.pathname === "/api/files/list" && (path === first || path === second)) {
        return Response.json({ path, entries: [{ name: path === first ? "fid-j5-only.txt" : "kiki-only.txt", type: "file", gitStatus: null }], nextCursor: null });
      }
      if (url.pathname === "/api/projects/folder-metadata") return Response.json({ hasMetadata: true, tabs: [] });
      return new Response(null, { status: 404 });
    }));
    try {
      renderInStudio(<WebViewHost />);
      act(() => openFolderPage({ computerId: "computer:primary", path: first }));
      expect(useWindowManager.getState().windows.map(({ path, title }) => [path, title])).toEqual([["__folder__", "repo"]]);
      expect(await screen.findByRole("navigation", { name: "Folder path" })).toHaveTextContent("fid-j5");
      expect(await screen.findByText("fid-j5-only.txt")).toBeInTheDocument();
      const folderWindow = useWindowManager.getState().windows.find(({ path }) => path === "__folder__");
      expect(folderWindow?.title).toBe("repo");
      const folderTabs = within(screen.getByRole("tablist", { name: "Folder" }));
      fireEvent.click(folderTabs.getByRole("tab", { name: /^Work/ }));
      expect(folderTabs.getByRole("tab", { name: /^Work/ })).toHaveAttribute("aria-selected", "true");

      act(() => openFolderPage({ computerId: "computer:primary", path: second }));
      expect(screen.getByRole("navigation", { name: "Folder path" })).toHaveTextContent("kiki");
      expect(within(screen.getByRole("tablist", { name: "Folder" })).getByRole("tab", { name: /^Files/ })).toHaveAttribute("aria-selected", "true");
      expect(await screen.findByText("kiki-only.txt")).toBeInTheDocument();
      expect(screen.queryByText("fid-j5-only.txt")).toBeNull();
      expect(useWindowManager.getState().windows.filter(({ path }) => path === "__folder__").map(({ id, title }) => ({ id, title })))
        .toEqual([{ id: folderWindow?.id, title: "repo" }]);
    } finally {
      vi.stubGlobal("fetch", previousFetch);
    }
  });

  // Hamed 14:4x (projects are folders, no modal): the New project dialog is retired; folders come from the sidebar's
  // inline row (New… › New folder / Open folder… › From a Git URL). Home no longer offers Add project.
  it("the empty state offers no Add project and opens no New project dialog", () => {
    renderInStudio(<WebViewHost />);
    expect(screen.queryByRole("button", { name: "Add project" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "New project" })).toBeNull();
  });

  // Computer-row New folder → "cancels the Folder page's inline new folder on the exact computer"; the per-computer menu, its focus target and Git URL mode are a surface removed.
  it("cancels the Folder page's inline new folder on the exact computer", async () => {
    const { openFolderPage } = await import("@matrix-os/ui/studio");
    createWebFolder.mockClear();
    renderInStudio(<WebViewHost />);
    act(() => openFolderPage({ computerId: "computer:primary", path: "projects" }));
    const opener = await screen.findByRole("button", { name: "New", exact: true });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.queryByRole("dialog", { name: "New project" })).toBeNull();
    const row = screen.getByRole("group", { name: "New in Main computer" });
    expect(within(within(row).getByRole("radiogroup")).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Folder", "Terminal"]);
    expect(within(row).getByText("~/projects/")).toBeVisible();
    expect(within(row).getByText("↵ create on Main computer · esc cancel")).toBeVisible();
    const input = within(row).getByRole("textbox", { name: "Folder name" });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "unsubmitted-folder" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(row).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(createWebFolder).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "projects", level: 1 })).toBeVisible();
  });

  // ui-review (8d7fd812c4). Fault: a folder made in the inline row is created but nothing opens, so the user has to
  // find it in the sidebar; Web must open the new folder's page (one __folder__ window, titled and keyed by its path).
  it("confirming a new folder from the folder page opens the exact created folder", async () => {
    const { openFolderPage } = await import("@matrix-os/ui/studio");
    const { webWindowRef } = await import("../../shell/src/components/studio/web-studio-model");
    createWebFolder.mockReset();
    createWebFolder.mockResolvedValue({ ok: true, folder: "projects/kiki-notes" });
    renderInStudio(<WebViewHost />);
    act(() => openFolderPage({ computerId: "computer:primary", path: "projects" }));
    fireEvent.click(await screen.findByRole("button", { name: "New", exact: true }));
    const input = within(screen.getByRole("group", { name: "New in Main computer" })).getByRole("textbox", { name: "Folder name" });
    fireEvent.change(input, { target: { value: "kiki-notes" } });
    expect(createWebFolder).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
    expect(await screen.findByRole("heading", { name: "kiki-notes", level: 1 })).toBeVisible();
    expect(createWebFolder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "kiki-notes", parent: "projects" }), expect.anything());
    const folderWindow = useWindowManager.getState().windows.find((win) => win.path === "__folder__" && win.title === "kiki-notes")!;
    expect(folderWindow.title).toBe("kiki-notes");
    expect(useWindowManager.getState().focusedWindowId).toBe(folderWindow.id);
    expect(webWindowRef(folderWindow.path, "computer:staging")).toMatchObject({ kind: "builtin", path: "__folder__", params: { path: "projects/kiki-notes" } });
  });

  it("keeps a scoped selection after searching and clicking a separate tab", async () => {
    renderInStudio(<WebViewHost />);
    const scope = within(screen.getByRole("region", { name: "Sidebar scopes" }));
    const computer = scope.getByRole("button", { name: "Main computer" });
    fireEvent.click(computer);
    const input = openStudioCommandPalette();
    fireEvent.change(input, { target: { value: "web" } });
    expect(await screen.findByRole("option", { name: /^web.*Main computer/ })).toBeVisible();
    expect(screen.queryByRole("option", { name: /^api.*Main computer/ })).toBeNull();
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Apps" }));
    fireEvent.click(screen.getByRole("button", { name: "Studio" }));
    fireEvent.click(screen.getByRole("tab", { name: "Computer · Main computer" }));
    expect(scope.getByRole("button", { name: "Main computer" })).toHaveAttribute("aria-current", "page");
  });

  it("keeps the Studio view switch out of Web command-palette search", () => {
    const list = HTMLElement.prototype;
    const previousScrollTo = list.scrollTo;
    const previousScrollIntoView = list.scrollIntoView;
    list.scrollTo = vi.fn();
    list.scrollIntoView = vi.fn();
    try {
      render(<><WebViewHost /><CommandPalette open onOpenChange={vi.fn()} /></>);
      fireEvent.change(screen.getByPlaceholderText("Type a command or search…"), { target: { value: "Studio" } });
      expect(screen.queryByRole("option", { name: /Switch to Studio/ })).toBeNull();
      expect(screen.getByTestId("web-desktop")).toBeInTheDocument();
    } finally {
      list.scrollTo = previousScrollTo;
      list.scrollIntoView = previousScrollIntoView;
    }
  });

  it("a corrupt stored value falls back to defaults", async () => {
    useWebStudioShell.setState({ layout: useWebStudioShell.getInitialState().layout });
    localStorage.setItem("matrix.studio.shell.v1", JSON.stringify({ state: { version: 1, active: "yes" }, version: 0 }));
    await useWebStudioShell.persist.rehydrate();
    render(<WebViewHost />);
    expect(screen.getByTestId("web-desktop")).toBeInTheDocument();
    expect(screen.queryByTestId("web-studio")).toBeNull();
    expect(useWebStudioShell.getState().layout).toEqual(useWebStudioShell.getInitialState().layout);
  });
});
