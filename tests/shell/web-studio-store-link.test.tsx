// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { registerStudioCommand, studioHost } from "@matrix-os/ui/studio";
import { STORE_STUDIO_FLAG } from "@matrix-os/ui/store";
import { STORE_LINK_COOKIE } from "@matrix-os/contracts/store";
import { WebViewHost } from "../../shell/src/components/studio/WebViewHost";
import { resetRestoredDesktopEntriesForTests } from "../../shell/src/components/desktop/useDesktopBootstrap";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager";
import { useCommandStore } from "../../shell/src/stores/commands";

const flags = vi.hoisted(() => ({
  shell: undefined as boolean | undefined,
  listeners: new Set<(value: boolean | undefined) => void>(),
}));
const desktopOpen = vi.hoisted(() => vi.fn());
const enterStudio = () => fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });

vi.mock("@/lib/posthog-client", async importOriginal => ({
  ...await importOriginal<object>(),
  getShellFeatureFlagSource: () => ({
    subscribe(key: string, listener: (value: boolean | undefined) => void) {
      if (key === "studio_v2_shell") {
        flags.listeners.add(listener);
        if (flags.shell !== undefined) listener(flags.shell);
        return () => { flags.listeners.delete(listener); };
      }
      listener(key === "studio_v2" || key === "studio_v2_discover");
      return () => undefined;
    },
  }),
}));

vi.mock("@/components/Desktop", async () => {
  const { useWebStoreCommands, useWebStoreEnabled, useWebStoreLink } = await import("@/components/store/use-web-store-launcher");
  const { useShellFlagLookup } = await import("@/components/studio/use-shell-studio-flags");
  return { Desktop({ deferStoreLink = false }: { deferStoreLink?: boolean }) {
    const isFlagOn = useShellFlagLookup();
    const enabled = useWebStoreEnabled();
    useWebStoreCommands(enabled, desktopOpen);
    useWebStoreLink(enabled && !deferStoreLink, desktopOpen);
    return <div data-testid="desktop-store-gate">{String(isFlagOn("studio_v2_store"))}</div>;
  } };
});

vi.mock("@/components/studio/WebStudio", async () => {
  const { useWebStudioStartup } = await import("@/components/studio/use-web-studio-startup");
  const { useShellFlagLookup } = await import("@/components/studio/use-shell-studio-flags");
  const noop = () => undefined;
  return { WebStudio({ sessionId }: { sessionId: string }) {
    useWebStudioStartup({ sessionId, openSettings: noop, open: noop });
    const isFlagOn = useShellFlagLookup();
    return <div data-testid="studio-store-gate">{String(isFlagOn("studio_v2_store"))}</div>;
  } };
});

vi.mock("@/hooks/useFileWatcher", () => ({ useFileWatcher: () => undefined }));
vi.mock("@/api/apps", () => ({
  appKeys: { all: () => ["apps"] },
  appsQueryOptions: () => ({ queryKey: ["startup-apps"], queryFn: async () => [] }),
}));
vi.mock("@/lib/os-view-state-client", () => ({ loadWebOsViewPresentation: async () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetRestoredDesktopEntriesForTests();
  window.history.replaceState(null, "", "/");
  document.cookie = `${STORE_LINK_COOKIE}=; Max-Age=0; Path=/`;
  useWindowManager.setState(useWindowManager.getInitialState(), true);
  flags.shell = undefined;
  desktopOpen.mockClear();
});

it.each([{ studio: true }, { studio: false }])("consumes a pending share link once in the current view with Studio entered=$studio", async ({ studio }) => {
  flags.shell = studio;
  window.history.replaceState(null, "", "/?store=matrix%3Afolio&from=share");
  document.cookie = `${STORE_LINK_COOKIE}=matrix%3Afolio; Path=/`;
  const bootstrap = Promise.withResolvers<void>();
  const storeFlag = Promise.withResolvers<void>();
  const fetcher = vi.fn(async (input: string) => {
    const path = new URL(input, window.location.origin).pathname;
    if (path === "/api/store/flags") {
      await storeFlag.promise;
      return Response.json({ enabled: true });
    }
    if (path === "/api/shell/bootstrap") {
      await bootstrap.promise;
      return Response.json({
        layout: { windows: [{ path: "__file-browser__", title: "Files", x: 0, y: 0, width: 400, height: 300 }] },
      });
    }
    throw new Error(`Unexpected startup endpoint: ${path}`);
  });
  vi.stubGlobal("fetch", fetcher);
  const openTab = vi.fn();
  const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
  const queryClient = new QueryClient();

  try {
    const view = render(<QueryClientProvider client={queryClient}><WebViewHost sessionId="saved-studio-store-link" /></QueryClientProvider>);
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url.endsWith("/api/store/flags"))).toBe(true));
    expect(screen.getByTestId("desktop-store-gate").textContent).toBe("false");
    expect(window.location.search).toContain("store=matrix%3Afolio");
    expect(desktopOpen).not.toHaveBeenCalled();
    expect(openTab).not.toHaveBeenCalled();

    if (studio) {
      enterStudio();
      await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url.endsWith("/api/shell/bootstrap"))).toBe(true));
      await act(async () => { storeFlag.resolve(); await storeFlag.promise; });
      await waitFor(() => expect(screen.getByTestId("studio-store-gate").textContent).toBe("true"));
      expect(window.location.search).toContain("store=matrix%3Afolio");
      expect(openTab).not.toHaveBeenCalled();
      expect(desktopOpen).not.toHaveBeenCalled();
      await act(async () => { bootstrap.resolve(); await bootstrap.promise; });
      await waitFor(() => expect(openTab).toHaveBeenCalledExactlyOnceWith(
        { kind: "builtin", computerId: "local", path: "__matrix-store__", params: { listing: "matrix:folio" } },
        { title: "Matrix Store" },
      ));
      expect(useWindowManager.getState().windows.map(window => window.path)).toContain("__file-browser__");
      expect(screen.getByTestId("studio-store-gate").textContent).toBe("true");
      expect(desktopOpen).not.toHaveBeenCalled();
    } else {
      await act(async () => { storeFlag.resolve(); await storeFlag.promise; });
      await waitFor(() => expect(desktopOpen).toHaveBeenCalledExactlyOnceWith("__matrix-store__:listing:matrix:folio", "Matrix Store"));
      expect(openTab).not.toHaveBeenCalled();
    }
    expect(window.location.search).toBe("?from=share");
    expect(document.cookie).not.toContain(STORE_LINK_COOKIE);
    view.rerender(<QueryClientProvider client={queryClient}><WebViewHost sessionId="saved-studio-store-link" /></QueryClientProvider>);
    expect(openTab.mock.calls.length + desktopOpen.mock.calls.length).toBe(1);
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/api/store/flags"))).toHaveLength(1);
  } finally {
    unbind();
    queryClient.clear();
  }
});

it("clears the Store flag on gateway and session changes and ignores an earlier reply", async () => {
  const pending = Promise.withResolvers<Response>();
  const targetPath = "/vm/next/~runtime/staging/api/store/flags";
  let targetReads = 0;
  const fetcher = vi.fn(async (input: string, _init?: RequestInit) => {
    const path = new URL(input, window.location.origin).pathname;
    if (path === "/api/store/flags") return Response.json({ enabled: true });
    if (path !== targetPath) throw new Error(`Unexpected Store endpoint: ${path}`);
    targetReads += 1;
    return targetReads === 1 ? pending.promise : Response.json({ enabled: false });
  });
  vi.stubGlobal("fetch", fetcher);
  const queryClient = new QueryClient();
  const view = render(<QueryClientProvider client={queryClient}><WebViewHost sessionId="first" /></QueryClientProvider>);
  try {
    await waitFor(() => expect(screen.getByTestId("desktop-store-gate").textContent).toBe("true"));
    act(() => {
      window.history.replaceState(null, "", "/vm/next?runtime=staging");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByTestId("desktop-store-gate").textContent).toBe("false");
    await waitFor(() => expect(targetReads).toBe(1));
    const firstTargetSignal = fetcher.mock.calls.find(([url]) => url.endsWith(targetPath))?.[1]?.signal;
    expect(firstTargetSignal?.aborted).toBe(false);

    view.rerender(<QueryClientProvider client={queryClient}><WebViewHost sessionId="second" /></QueryClientProvider>);
    await waitFor(() => expect(targetReads).toBe(2));
    expect(firstTargetSignal?.aborted).toBe(true);
    await act(async () => { pending.resolve(Response.json({ enabled: true })); await pending.promise; });
    expect(screen.getByTestId("desktop-store-gate").textContent).toBe("false");
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {
    queryClient.clear();
  }
});

it("registers the Store command once for the view that can open it", async () => {
  flags.shell = true;
  const unregister = registerStudioCommand({
    id: "store-open", title: "Open Matrix Store", group: "Matrix Store", flag: STORE_STUDIO_FLAG,
    run: vi.fn(),
  });
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const path = new URL(input, window.location.origin).pathname;
    if (path === "/api/store/flags") return Response.json({ enabled: true });
    if (path === "/api/shell/bootstrap") return Response.json({});
    throw new Error(`Unexpected startup endpoint: ${path}`);
  }));
  const queryClient = new QueryClient();
  const commandIds = () => [...useCommandStore.getState().commands.values()]
    .filter(command => command.label === "Open Matrix Store").map(command => command.id);
  try {
    render(<QueryClientProvider client={queryClient}><WebViewHost sessionId="active-store-palette" /></QueryClientProvider>);
    await waitFor(() => expect(screen.getByTestId("desktop-store-gate").textContent).toBe("true"));
    expect(commandIds()).toEqual(["action:open-matrix-store"]);
    enterStudio();
    await waitFor(() => expect(commandIds()).toEqual(["studio:store-open"]));
  } finally {
    unregister();
    queryClient.clear();
  }
});
