// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { registerStudioBuiltins } from "@matrix-os/ui/studio";
import { createSenderPolicy } from "@desktop/main/ipc/sender-policy";
import { registerStudioDeviceIdentityIpc } from "@desktop/main/ipc/studio-device-identity";
import { createLocalStore } from "@desktop/main/persistence/local-store";
import { registerLocalStudioProjectIpc } from "@desktop/main/project-checkouts/register";
import CommandPalette from "@desktop/renderer/src/features/palette/CommandPalette";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import DesktopViewHost from "@desktop/renderer/src/features/studio/DesktopViewHost";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";
import { useDesktopStudioGate } from "@desktop/renderer/src/features/studio/use-desktop-studio-flags";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useNativeDesktopMode } from "@desktop/renderer/src/stores/native-desktop-mode";
import { useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useUi } from "@desktop/renderer/src/stores/ui";

const name = "exact-local-checkout";
const origin = "file:///main/index.html";

// Only the Electron boundary is simulated. The renderer uses the real operator
// wrapper, and the handlers use the installation store and on-disk checkout.
it.each(["Projects", "New menu", "palette", "view round trip", "retired before acceptance", "replaced before Home"] as const)(
  "browses the exact Local checkout from %s", async (scenario) => {
    const root = await mkdtemp(join(tmpdir(), "matrix-studio-local-project-"));
    const home = join(root, "home");
    const directory = join(home, "matrix-profile");
    const path = join(home, name);
    const before = useConnection.getState();
    const beforeShell = useStudioShell.getState();
    const beforeMode = useNativeDesktopMode.getState();
    const pendingRead = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const unbind = bindDesktopStudioHost();
    const calls: { channel: string; body: unknown; active: string | null }[] = [];
    const pendingInvokes = new Set<Promise<unknown>>();
    try {
      await Promise.all([mkdir(directory, { recursive: true }), mkdir(path, { recursive: true }), mkdir(join(root, "outside"))]);
      await writeFile(join(home, "notes.txt"), "file only");
      await symlink(join(root, "outside"), join(home, "outside-link"));
      execFileSync("git", ["init", "-qb", "local-branch"], { cwd: path, timeout: 5000 });

      const store = createLocalStore({ dir: directory });
      const frame = {};
      const contents = { isDestroyed: () => false, getURL: () => origin, mainFrame: frame };
      const authorize = createSenderPolicy({ mainWindow: () => ({ isDestroyed: () => false, webContents: contents }), mainUrl: origin });
      const sender = { sender: contents, senderFrame: frame };
      const handlers = new Map<string, (event: unknown, body: unknown) => Promise<unknown>>();
      const ipc = { handle: (channel: string, handler: (event: unknown, body: unknown) => Promise<unknown>) => { handlers.set(channel, handler); } };
      registerStudioDeviceIdentityIpc(ipc, store, authorize);
      registerLocalStudioProjectIpc(ipc, { directory, home, authorize, profileId: () => store.getStudioDeviceId() });
      const projects = () => handlers.get("studio:project-checkout-list")!(sender, {});
      await expect(projects()).resolves.toEqual({ status: "ok", result: { projects: [] } });

      async function invoke(channel: string, body: unknown) {
        calls.push({ channel, body, active: useTabs.getState().activeTabId });
        const handle = handlers.get(channel);
        if (!handle) return channel === "local-terminal:watch" ? { status: "ready", terminals: [] } : { value: null };
        if (channel === "studio:project-checkout-opened" && scenario === "replaced before Home") {
          reached.resolve();
          await pendingRead.promise;
        }
        const reply = await handle(sender, body);
        if (channel === "studio:project-checkout-read" && scenario === "retired before acceptance") {
          reached.resolve();
          await pendingRead.promise;
        }
        return reply;
      }
      vi.stubGlobal("operator", {
        on: () => () => undefined,
        invoke(channel: string, body: unknown) {
          const pending = invoke(channel, body);
          pendingInvokes.add(pending);
          return pending.finally(() => pendingInvokes.delete(pending));
        },
      });
      HTMLElement.prototype.scrollIntoView ??= vi.fn();
      HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
      HTMLDialogElement.prototype.close ??= function () { this.open = false; };
      vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
      useTabs.setState({ tabs: [], activeTabId: null });
      useConnection.setState({ status: "signed-in", userId: "fixture-owner", authGeneration: 7, api: null });
      useDesktopStudioGate.setState({ shell: true });
      registerStudioBuiltins();
      if (scenario === "view round trip") {
        useStudioShell.setState({ hydrated: true, active: true });
        useNativeDesktopMode.setState({ hydrated: true, mode: "desktop" });
      }
      render(<QueryClientProvider client={queryClient}>
        {scenario === "view round trip" ? <DesktopViewHost overlayOpen={false} /> : <DesktopStudioRoot onViewChange={vi.fn()} />}
        {scenario === "palette" ? <CommandPalette /> : null}
      </QueryClientProvider>);

      if (scenario === "palette") {
        act(() => useUi.getState().setPaletteOpen(true));
        const palette = within(await screen.findByRole("dialog", { name: /command palette/i }));
        fireEvent.change(palette.getByRole("combobox"), { target: { value: "Open folder" } });
        fireEvent.click(await palette.findByRole("option", { name: /Open folder/ }));
      } else if (scenario === "New menu") {
        const control = await screen.findByRole("button", { name: /New in This (computer|Mac)/ });
        fireEvent.pointerDown(control, { button: 0, ctrlKey: false, pointerType: "mouse" });
        fireEvent.click(await screen.findByRole("menuitem", { name: "Choose a folder…" }));
      } else {
        const section = within(await screen.findByRole("region", { name: "Projects" }));
        fireEvent.click(section.getByRole("button", { name: "Open folder…" }));
      }
      const browser = within(await screen.findByRole("dialog", { name: "Open folder" }));
      fireEvent.click(await browser.findByRole("option", { name, exact: true }));
      expect(browser.queryByRole("option", { name: /notes.txt|outside-link|matrix-profile/ })).toBeNull();
      expect(screen.getAllByRole("dialog", { name: "Open folder" })).toHaveLength(1);
      fireEvent.click(browser.getByRole("button", { name: "Open as project" }));

      if (scenario === "retired before acceptance") {
        await reached.promise;
        await expect(projects()).resolves.toEqual({ status: "ok", result: { projects: [] } });
        act(() => { useTabs.getState().openTab({ kind: "apps", title: "Apps" }); });
        const foreground = useTabs.getState().activeTabId;
        await act(async () => { pendingRead.resolve(); });
        expect(useTabs.getState().activeTabId).toBe(foreground);
        expect(useTabs.getState().tabs.some((tab) => tab.studioRef?.kind === "builtin" && tab.studioRef.path === "__project__")).toBe(false);
        expect(calls.some(({ channel }) => channel === "studio:project-checkout-opened")).toBe(false);
        await expect(projects()).resolves.toEqual({ status: "ok", result: { projects: [] } });
        return;
      }
      if (scenario === "replaced before Home") {
        await reached.promise;
        // Wait for the accepted tab's catalog to actually mount while its Home write is pending.
        expect(await screen.findByRole("heading", { name, exact: true })).toBeVisible();
        expect(screen.queryByRole("tabpanel", { name: "Overview" })).toBeNull();
        await rename(path, join(home, "previous-folder"));
        await mkdir(path);
        await act(async () => { pendingRead.resolve(); });
        expect(await browser.findByRole("alert")).toHaveTextContent(/connection changed/i);
        expect(screen.queryByRole("tabpanel", { name: "Overview" })).toBeNull();
        await expect(projects()).resolves.toEqual({ status: "ok", result: { projects: [] } });
        return;
      }
      const overview = within(await screen.findByRole("tabpanel", { name: "Overview" }));
      expect(overview.getByText(path)).toBeVisible();
      expect(overview.getByText("local-branch")).toBeVisible();
      expect(overview.queryByRole("button", { name: "New terminal" })).toBeNull();
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Open folder" })).toBeNull());
      const tabs = useTabs.getState();
      expect(tabs.tabs).toEqual([expect.objectContaining({ title: "Project", studioRef: {
        kind: "builtin", computerId: "local", path: "__project__", instance: expect.stringMatching(/^proj_/),
      } })]);
      const projectId = tabs.tabs[0]!.studioRef!.instance;
      await waitFor(async () => expect(await projects()).toEqual({ status: "ok", result: {
        projects: [{ projectId, name, homeComputerId: "local" }],
      } }));
      expect(calls.filter(({ channel }) => channel === "studio:project-checkout-opened")).toEqual([
        { channel: "studio:project-checkout-opened", active: tabs.activeTabId,
          body: { projectId, computerId: "local", checkoutId: expect.stringMatching(/^checkout_/) } },
      ]);
      expect(calls).toContainEqual({ channel: "studio:project-checkout-resolve", active: null, body: { computerId: "local", path: name } });
      expect(calls.some(({ channel }) => /(?:folder:pick|select-directory|clone|ssh-folder)/.test(channel))).toBe(false);

      if (scenario === "Projects") {
        act(() => { useTabs.getState().openTab({ kind: "apps", title: "Apps" }); });
        const row = await screen.findByRole("treeitem", { name: new RegExp(name) });
        fireEvent.click(row);
        expect(useTabs.getState().activeTabId).toBe(tabs.activeTabId);
      }

      if (scenario === "view round trip") {
        fireEvent.click(screen.getByRole("radio", { name: "Desktop" }));
        await waitFor(() => expect(screen.queryByTestId("studio-root")).toBeNull());
        expect(document.querySelector(`[title*="${name}"]`)).toBeNull();
        fireEvent.keyDown(window, { ctrlKey: true, metaKey: true, code: "Digit3" });
        const reopened = within(await screen.findByRole("tabpanel", { name: "Overview" }));
        expect(reopened.getByText(path)).toBeVisible();
        expect(useTabs.getState().activeTabId).toBe(tabs.activeTabId);
      }
    } finally {
      pendingRead.resolve();
      cleanup();
      queryClient.clear();
      useUi.getState().setPaletteOpen(false);
      unbind();
      useStudioShell.getState().flush();
      useStudioShell.setState(beforeShell);
      useNativeDesktopMode.setState(beforeMode);
      useDesktopStudioGate.setState({ shell: null });
      useTabs.setState({ tabs: [], activeTabId: null });
      useConnection.setState(before);
      await Promise.allSettled(pendingInvokes);
      vi.unstubAllGlobals();
      await rm(root, { force: true, recursive: true });
    }
  }, 15_000,
);
