// @vitest-environment jsdom
import React from "react";
import { webcrypto } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Kysely } from "kysely";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { registerStudioBuiltins } from "@matrix-os/ui/studio";
import CommandPalette from "@desktop/renderer/src/features/palette/CommandPalette";
import DesktopViewHost from "@desktop/renderer/src/features/studio/DesktopViewHost";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";
import { useDesktopStudioGate } from "@desktop/renderer/src/features/studio/use-desktop-studio-flags";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { invoke } from "@desktop/renderer/src/lib/operator";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useNativeDesktopMode } from "@desktop/renderer/src/stores/native-desktop-mode";
import { useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";
import { useUi } from "@desktop/renderer/src/stores/ui";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from "@desktop/shared/request-session";
import { markAuthContextReady, ownerScopeFromPrincipal, requireRequestPrincipal, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import { registerStudioFolderListingRoute } from "../../packages/gateway/src/files/studio-folder-listing-route.js";
import { registerProjectFolderOpenRoute } from "../../packages/gateway/src/project-folder-open-routes.js";
import { registerProjectMetadataRoutes } from "../../packages/gateway/src/project-metadata-routes.js";
import { createProjectFilesLocationService, createProjectMetadataService } from "../../packages/gateway/src/project-metadata.js";
import { createProjectManager } from "../../packages/gateway/src/project-manager.js";
import { registerHostedStudioProjectCheckoutRoute } from "../../packages/gateway/src/studio-hosted-project-checkout.js";
import { buildForwardedQueryString } from "../../packages/platform/src/request-routing.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(), onEvent: vi.fn(() => () => undefined) }));

const origin = "https://studio-projects.fixture.invalid";
const target = { ownerId: "fixture-owner", machineId: "fixture-machine", runtimeSlot: "laptop" };
const authGeneration = 7;
const computerId = `computer:${target.runtimeSlot}`;
const requestSession = desktopRequestSessionKey({ runtimeSlot: target.runtimeSlot, authGeneration });
const expectedTarget = encodeChatExpectedTargetHeader(target);

it.each(["accepted checkout", "same-slot replacement", "palette", "New menu", "held hosted menu", "held Local menu", "held Local switch", "classic title", "view round trip", "retired while away", "closed while away"] as const)("opens a verified hosted Project through Studio with %s", async (scenario) => {
  const previous = useConnection.getState();
  const previousStudio = useStudioShell.getState();
  const previousNativeMode = useNativeDesktopMode.getState();
  const homePath = await mkdtemp(join(tmpdir(), "matrix-electron-project-browser-"));
  vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
  vi.stubGlobal("crypto", webcrypto);
  const db = new Kysely({ dialect: (await createTestPGlite()).dialect });
  const unbind = bindDesktopStudioHost();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const pendingCatalog = Promise.withResolvers<void>();
  const pendingHostProof = Promise.withResolvers<void>();
  const pendingLocalProof = Promise.withResolvers<void>();
  const holdLocal = scenario === "held Local menu" || scenario === "held Local switch";
  const useLocalPort = scenario === "held hosted menu" || holdLocal;
  const localLists = vi.fn();
  const localProjectWrites = vi.fn();
  try {
    const path = "verified-repo";
    await mkdir(join(homePath, path));
    execFileSync("git", ["init", "-qb", "review-branch"], { cwd: join(homePath, path), timeout: 5000 });
    execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "Initial", "--allow-empty"], {
      cwd: join(homePath, path), timeout: 5000,
    });
    vi.stubEnv("MATRIX_USER_ID", target.ownerId);
    vi.stubEnv("MATRIX_MACHINE_ID", target.machineId);
    vi.stubEnv("MATRIX_RUNTIME_SLOT", target.runtimeSlot);
    const projectManager = createProjectManager({ homePath, folderOwnerDatabase: () => db, folderRuntimeSlot: target.runtimeSlot });
    const app = new Hono().use("*", (context, next) => {
      markAuthContextReady(context);
      setPlatformVerifiedPrincipal(context, target.ownerId);
      return next();
    });
    const ownerOptions = {
      runtimeOwnerId: target.ownerId,
      getOwnerScope: (context: Context) => ownerScopeFromPrincipal(requireRequestPrincipal(context)),
      principalError: (_context: Context, error: unknown): never => { throw error; },
    };
    registerStudioFolderListingRoute(app, homePath);
    registerProjectFolderOpenRoute(app, { ...ownerOptions, openFolder: projectManager.ensureFolderProject });
    registerHostedStudioProjectCheckoutRoute(app, { ...ownerOptions, homePath, manager: projectManager });
    registerProjectMetadataRoutes(app, { ...ownerOptions,
      filesLocation: createProjectFilesLocationService({ homePath, projectManager }),
      update: createProjectMetadataService({ homePath, projectManager }),
      admit: async () => { throw new Error("Unexpected Project metadata write"); },
    });

    const operations: Array<{ url: URL; session: string | null; target: string | null }> = [];
    let machineId = target.machineId;
    let catalogReads = 0;
    const api = createApiClient({ baseUrl: origin, getRuntimeSlot: () => target.runtimeSlot,
      async fetchFn(url, init) {
        const parsed = new URL(url);
        if (parsed.pathname === "/api/system/info") {
          if (scenario === "held hosted menu") await pendingHostProof.promise;
          return Response.json({ runtime: { ...target, machineId } });
        }
        if (parsed.pathname === "/api/workspace/projects") return Response.json({ projects: [] });
        if (parsed.pathname === "/api/terminal/workspaces") return Response.json({ workspaces: [] });
        const request = new Headers(init?.headers);
        const session = request.get(DESKTOP_REQUEST_SESSION_HEADER);
        operations.push({ url: parsed, session, target: request.get(CHAT_EXPECTED_TARGET_HEADER) });
        const reply = await app.request(parsed.pathname + buildForwardedQueryString(parsed.href), init);
        if (parsed.pathname.endsWith("/studio-checkout")) {
          catalogReads++;
          if (scenario === "same-slot replacement") await pendingCatalog.promise;
        }
        return reply;
      },
    });
    HTMLElement.prototype.scrollIntoView ??= vi.fn();
    HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    HTMLDialogElement.prototype.close ??= function () { this.open = false; };
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.mocked(invoke).mockImplementation(async (channel, body) => {
      if (useLocalPort) {
        if (channel === "studio:project-checkout-resolve" || channel === "studio:project-checkout-opened") {
          localProjectWrites(channel, body);
        }
        if (channel === "studio:device-id") {
          if (holdLocal) await pendingLocalProof.promise;
          return { deviceId: "fixture-local-installation" } as never;
        }
        if (channel === "studio:project-checkout-list") return { status: "ok", result: { projects: [] } } as never;
        if (channel === "studio:list-folders") {
          localLists(body);
          return { status: "ok", computerId: "local", path: "", entries: [], truncated: false } as never;
        }
      }
      return (channel === "local-terminal:watch" ? { status: "ready", terminals: [] } : { value: null }) as never;
    });
    useTabs.setState({ tabs: [], activeTabId: null });
    useDesktopStudioGate.setState({ shell: true });
    useConnection.setState({ status: "signed-in", userId: target.ownerId, handle: "fixture", platformHost: origin,
      authGeneration, runtimeSlot: target.runtimeSlot, api });
    registerStudioBuiltins();
    const switchViews = scenario === "classic title" || scenario === "view round trip" || scenario.endsWith("while away");
    if (switchViews) {
      useStudioShell.setState({ hydrated: true, active: true });
      useNativeDesktopMode.setState({ hydrated: true, mode: "desktop" });
    }
    render(<QueryClientProvider client={queryClient}>
      {switchViews ? <DesktopViewHost overlayOpen={false} /> : <DesktopStudioRoot onViewChange={vi.fn()} />}
      {scenario === "palette" ? <CommandPalette /> : null}
    </QueryClientProvider>);

    if (scenario === "palette") {
      act(() => useUi.getState().setPaletteOpen(true));
      const palette = within(await screen.findByRole("dialog", { name: /command palette/i }));
      fireEvent.change(palette.getByRole("combobox"), { target: { value: "Open folder" } });
      fireEvent.click(await palette.findByRole("option", { name: /Open folder/ }));
    } else if (holdLocal) {
      const trigger = await screen.findByRole("button", { name: /New in This (computer|Mac)/ });
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Choose a folder…" }));
    } else if (scenario === "New menu" || scenario === "held hosted menu") {
      if (scenario === "held hosted menu") {
        await waitFor(() => expect(invoke).toHaveBeenCalledWith("studio:project-checkout-list", {}));
      }
      const trigger = screen.getByRole("button", { name: "New in Main computer", exact: true });
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Choose a folder…" }));
    } else {
      const projects = within(await screen.findByRole("region", { name: "Projects" }));
      fireEvent.click(projects.getByRole("button", { name: "Open folder…" }));
    }
    const browser = within(await screen.findByRole("dialog", { name: "Open folder" }));
    expect(screen.getAllByRole("dialog", { name: "Open folder" })).toHaveLength(1);
    if (scenario === "held hosted menu") {
      expect(browser.getByRole("button", { name: /This (computer|Mac)/ })).toBeEnabled();
      expect(localLists).not.toHaveBeenCalled();
      expect(localProjectWrites).not.toHaveBeenCalled();
      expect(browser.getByRole("button", { name: "Browse folders" })).toBeDisabled();
      await act(async () => pendingHostProof.resolve());
      fireEvent.click(await browser.findByRole("button", { name: "Browse Main computer" }));
      expect(localLists).not.toHaveBeenCalled();
      expect(localProjectWrites).not.toHaveBeenCalled();
    }
    const hostedFolderCalls = () => operations.filter(({ url }) =>
      url.pathname === "/api/projects/folder-open" || url.searchParams.get("view") === "folders");
    if (holdLocal) {
      const hostedComputer = await browser.findByRole("button", { name: /Main computer/ });
      expect(hostedComputer).toBeEnabled();
      expect(browser.getByRole("button", { name: "Browse folders" })).toBeDisabled();
      expect(hostedFolderCalls()).toHaveLength(0);
      if (scenario === "held Local menu") {
        await act(async () => pendingLocalProof.resolve());
        fireEvent.click(await browser.findByRole("button", { name: /^Browse This (computer|Mac)$/ }));
        await waitFor(() => expect(localLists).toHaveBeenCalledExactlyOnceWith({ computerId: "local", path: "" }));
        expect(await browser.findByText("No folders here.")).toBeVisible();
        expect(hostedFolderCalls()).toHaveLength(0);
        return;
      }
      fireEvent.click(hostedComputer);
      expect(hostedFolderCalls()).toHaveLength(0);
      expect(localLists).not.toHaveBeenCalled();
      expect(localProjectWrites).not.toHaveBeenCalled();
      fireEvent.click(browser.getByRole("button", { name: "Browse Main computer" }));
    }
    const hostedFolder = await browser.findByRole("option", { name: path, exact: true });
    if (scenario === "held Local switch") {
      await act(async () => pendingLocalProof.resolve());
      await waitFor(() => expect(invoke).toHaveBeenCalledWith("studio:project-checkout-list", {}));
      expect(hostedFolder).toBeVisible();
      expect(hostedFolderCalls().map(({ url }) => url.pathname)).toEqual(["/api/files/list"]);
      expect(localLists).not.toHaveBeenCalled();
      expect(localProjectWrites).not.toHaveBeenCalled();
    }
    fireEvent.click(hostedFolder);
    fireEvent.click(browser.getByRole("button", { name: "Open as project" }));
    if (useLocalPort) {
      await waitFor(() => expect(hostedFolderCalls().map(({ url }) => url.pathname)).toEqual([
        "/api/files/list", "/api/projects/folder-open",
      ]));
      expect(localLists).not.toHaveBeenCalled();
      expect(localProjectWrites).not.toHaveBeenCalled();
    }
    await waitFor(() => expect(catalogReads).toBeGreaterThan(0));
    if (scenario === "same-slot replacement") {
      machineId = "replacement-machine";
      await act(async () => { pendingCatalog.resolve(); });
      expect(await browser.findByRole("alert")).toHaveTextContent(/connection changed/i);
      expect(useTabs.getState().tabs).toHaveLength(0);
    } else {
      const overview = within(await screen.findByRole("tabpanel", { name: "Overview" }));
      expect(overview.getByText(`~/${path}`)).toBeVisible();
      expect(overview.getByText("review-branch")).toBeVisible();
      expect(overview.queryByRole("button", { name: "New terminal" })).toBeNull();
      expect(screen.queryByRole("dialog", { name: "Open folder" })).toBeNull();
      const projectTab = screen.getByRole("tab", { name: new RegExp(path) });
      expect(projectTab.closest(".ph-no-capture")).toHaveClass("st-tab");
      expect(useTabs.getState().tabs).toEqual([expect.objectContaining({ studioRef: {
        kind: "builtin", computerId, path: "__project__", instance: expect.stringMatching(/^proj_/),
      } })]);
      if (switchViews) {
        const projectTabId = useTabs.getState().activeTabId;
        fireEvent.click(screen.getByRole("radio", { name: "Desktop" }));
        await waitFor(() => expect(screen.queryByTestId("studio-root")).toBeNull());
        if (scenario === "classic title") {
          expect(document.querySelector(`[title*="${path}"]`)).toBeNull();
          expect(screen.queryByRole("button", { name: new RegExp(path) })).toBeNull();
        } else {
          if (scenario === "retired while away") {
            // Returning to the original authority display cannot resurrect a retired receipt.
            act(() => {
              useConnection.setState({ authGeneration: authGeneration + 1 });
              useConnection.setState({ authGeneration });
            });
          } else if (scenario === "closed while away") {
            const tab = useTabs.getState().tabs.find(({ id }) => id === projectTabId)!;
            act(() => {
              useTabs.getState().closeTab(tab.id);
              useTabs.getState().openTab({ kind: "studio", title: "Project", studioRef: tab.studioRef });
            });
          }
          fireEvent.keyDown(window, { ctrlKey: true, metaKey: true, code: "Digit3" });
          if (scenario === "view round trip") {
            const reopened = within(await screen.findByRole("tabpanel", { name: "Overview" }));
            expect(reopened.getByText(`~/${path}`)).toBeVisible();
            expect(useTabs.getState().activeTabId).toBe(projectTabId);
          } else {
            await waitFor(() => expect(screen.getByRole("heading", { name: path })).toBeVisible());
            expect(screen.queryByRole("tabpanel", { name: "Overview" })).toBeNull();
            expect(within(screen.getByRole("tablist", { name: "Open tabs" })).getByRole("tab", { name: /^Project/ })).toBeVisible();
          }
        }
      }
    }
    const guarded = operations.filter(({ url }) => url.searchParams.get("view") === "folders" || url.pathname === "/api/projects/folder-open"
      || url.pathname.endsWith("/files-location") || url.pathname.endsWith("/studio-checkout"));
    expect(guarded.map(({ url }) => url.pathname)).toEqual(expect.arrayContaining([
      "/api/files/list", "/api/projects/folder-open", expect.stringMatching(/\/files-location$/), expect.stringMatching(/\/studio-checkout$/),
    ]));
    for (const operation of guarded) {
      expect(operation).toMatchObject({ session: requestSession, target: expectedTarget });
      expect(operation.url.searchParams.get("runtime")).toBe(target.runtimeSlot);
    }
    expect(invoke).not.toHaveBeenCalledWith(expect.stringMatching(/folder:pick|select-directory/), expect.anything());
  } finally {
    pendingCatalog.resolve();
    pendingHostProof.resolve();
    pendingLocalProof.resolve();
    cleanup();
    queryClient.clear();
    useUi.getState().setPaletteOpen(false);
    unbind();
    useStudioShell.getState().flush();
    useStudioShell.setState(previousStudio);
    useNativeDesktopMode.setState(previousNativeMode);
    useDesktopStudioGate.setState({ shell: null });
    useTabs.setState({ tabs: [], activeTabId: null });
    useConnection.setState(previous);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await db.destroy();
    await rm(homePath, { recursive: true, force: true });
  }
}, 20000);
