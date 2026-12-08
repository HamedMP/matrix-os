import { useCallback, useEffect, useMemo, useRef } from "react";
import { BrowserApp, type BrowserAppPersistence, type BrowserComputer } from "@matrix-os/ui/browser-app";
import { useWs9Flags } from "@matrix-os/ui/desktop";
import EmbedHost from "../embeds/EmbedHost";
import { invoke } from "../../lib/operator";
import { releaseParkedEmbed } from "../embeds/embed-parking";
import { tabEmbedPersistence } from "../embeds/tab-embed-persistence";
import { nativeFilesProvider } from "../files/Ws9NativeFiles";
import type { FilesProvider } from "@matrix-os/ui/files-explorer";
import type { ApiClient } from "../../lib/api";
import BrowserTab from "./BrowserTab";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { useBrowserNavigation } from "../../stores/browser-navigation";
import { useBrowserRouteState, wireBrowserRouteState } from "../../stores/browser-route-state";

const TABS_KEY = "matrix.ws9.browser.tabs.v1:native";
const THIS_MAC = "local";

/** `file://` providers: the active computer only, bound to its runtime and sign-in. */
export function browserFileProviders(api: ApiClient | null, computers: BrowserComputer[], activeSlot: string, authGeneration: number): Map<string, FilesProvider> {
  const providers = new Map<string, FilesProvider>();
  if (!api) return providers;
  const active = computers.find((entry) => entry.kind === "cloud" && entry.id === `computer:${activeSlot}`);
  if (active) providers.set(active.id, nativeFilesProvider(api.forRuntime(activeSlot).forSession({ runtimeSlot: activeSlot, authGeneration })));
  return providers;
}

type TabStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Saved Browser tabs for one signed-in account: the next account on a shared Mac
 * never sees (or loads through its own computer) another account's URLs. Signed
 * out, tabs live only in memory. Today's Browser keeps its installation-wide tabs
 * to itself: they have no owner, so no account inherits them.
 */
export function browserTabsPersistence(account: string | null, storage: TabStorage = window.localStorage): BrowserAppPersistence | undefined {
  if (!account) return undefined;
  const key = `${TABS_KEY}:${encodeURIComponent(account)}`;
  return {
    load() {
      try {
        const raw = storage.getItem(key);
        return raw ? JSON.parse(raw) : null;
      } catch (error: unknown) {
        console.warn("[browser] Saved tabs unreadable:", error instanceof Error ? error.name : "UnknownError");
        return null;
      }
    },
    save(state) {
      try {
        storage.setItem(key, JSON.stringify(state));
      } catch (error: unknown) {
        console.warn("[browser] Tabs not saved:", error instanceof Error ? error.name : "UnknownError");
      }
    },
  };
}

function Ws9NativeBrowser({ active, layoutRevision, visualScale, tabId }: { active: boolean; layoutRevision?: string; visualScale?: number; tabId?: string }) {
  const activeSlot = useConnection((state) => state.runtimeSlot);
  // Tabs belong to the signed-in account; a different account starts its own Browser.
  const account = useConnection((state) => state.userId ?? state.handle);
  const persistence = useMemo(() => browserTabsPersistence(account), [account]);
  const runtimeComputers = useRuntimeComputers((state) => state.computers);
  // Chat and help links ask for a page through the shared navigation store, as with today's Browser.
  const navigationRequest = useBrowserNavigation((state) => state.pending);
  const consumeNavigation = useBrowserNavigation((state) => state.consume);
  const refresh = useRuntimeComputers((state) => state.refresh);
  useEffect(() => { void refresh(); }, [refresh]);
  // Route loss from the main process (browser:route-state), so a routed tab can say so.
  useEffect(() => wireBrowserRouteState(), []);
  const routeStates = useBrowserRouteState((state) => state.states);
  const routeState = useCallback((computer: BrowserComputer) => computer.id.startsWith("computer:")
    ? routeStates[computer.id.slice("computer:".length)]
    : undefined, [routeStates]);
  const computers = useMemo<BrowserComputer[]>(() => {
    const matrix = runtimeComputers.length > 0
      ? runtimeComputers.slice(0, 16).map((computer) => ({
        id: `computer:${computer.runtimeSlot}`,
        name: computer.label,
        kind: "cloud" as const,
        status: computer.availability === "available" ? "online" as const : computer.availability === "starting" ? "connecting" as const : "offline" as const,
        // Electron routes computer tabs; it has no streamed view to show, so Streamed is not offered.
        streamed: false,
      }))
      : [{ id: `computer:${activeSlot}`, name: "Main computer", kind: "cloud" as const, status: "online" as const, streamed: false }];
    // The selected computer routes new tabs by default; This Mac browses directly.
    matrix.sort((left, right) => (left.id === `computer:${activeSlot}` ? -1 : 0) - (right.id === `computer:${activeSlot}` ? -1 : 0));
    return [...matrix, { id: THIS_MAC, name: "This Mac", kind: "this_mac", status: "online", streamed: false }];
  }, [activeSlot, runtimeComputers]);

  // C3 file:// reads the active computer's Files API only: the platform routes by the sign-in's
  // computer, so another computer's tab would show this one's files (WS-3 #4193). Requests carry
  // this computer and sign-in, and the main process cancels any that outlive them.
  const api = useConnection((state) => state.api);
  const authGeneration = useConnection((state) => state.authGeneration);
  const fileProviders = useMemo(() => browserFileProviders(api, computers, activeSlot, authGeneration), [activeSlot, api, authGeneration, computers]);
  const filesFor = useCallback((entry: BrowserComputer) => fileProviders.get(entry.id) ?? null, [fileProviders]);
  const routedTools = useMemo(() => ({
    networkLog: async (entry: BrowserComputer) => (await invoke("browser:network-log", { slot: entry.id.slice("computer:".length) })).entries,
    openDevTools: (entry: BrowserComputer, url: string) => {
      void invoke("browser:open-devtools", { slot: entry.id.slice("computer:".length), url }).catch((error: unknown) => {
        console.warn("[browser] DevTools didn't open:", error instanceof Error ? error.name : "UnknownError");
      });
    },
  }), []);

  // A page's view parks only while both its Desktop/Studio tab and the page itself are open.
  const closedPages = useRef(new Set<string>());
  const pagePersistence = (outerTabId: string, pageTabId: string) => {
    const outer = tabEmbedPersistence(outerTabId, pageTabId);
    return { persistKey: outer.persistKey, isOpen: () => outer.isOpen() && !closedPages.current.has(pageTabId) };
  };

  return (
    <BrowserApp
      key={account ?? "signed-out"}
      platform="electron"
      routeState={routeState}
      filesFor={filesFor}
      routedTools={routedTools}
      computers={computers}
      persistence={persistence}
      navigationRequest={navigationRequest}
      onNavigationHandled={consumeNavigation}
      onTabClosed={(pageTabId) => {
        // Mark first: the page's view unmounts after this and must close, not park.
        closedPages.current.add(pageTabId);
        if (closedPages.current.size > 256) closedPages.current.delete(closedPages.current.values().next().value as string);
        if (tabId) releaseParkedEmbed(tabEmbedPersistence(tabId, pageTabId).persistKey);
      }}
      active={active}
      renderStreamed={() => null}
      renderPage={(tab, computer, pageActive, reload) => computer?.kind === "this_mac"
        ? <EmbedHost kind="browser" url={tab.url} active={pageActive} refreshRequest={reload} layoutRevision={layoutRevision} visualScale={visualScale} {...(tabId ? pagePersistence(tabId, tab.tabId) : {})} />
        : <EmbedHost kind="browser" url={tab.url} route={tab.computerId.slice("computer:".length)} active={pageActive} refreshRequest={reload} layoutRevision={layoutRevision} visualScale={visualScale} {...(tabId ? pagePersistence(tabId, tab.tabId) : {})} />}
    />
  );
}

/** WS-9 C1/C2: the routed Browser app while `studio_v2_ws9` is on (and routing is not killed); otherwise today's Browser. */
/** `tabId` is the Desktop/Studio tab hosting the Browser; its pages survive a presentation switch (#4137). */
export default function NativeBrowserGate({ tabId, ...props }: { active: boolean; layoutRevision?: string; visualScale?: number; tabId?: string }) {
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const loadFlags = useCallback(async () => {
    if (!api) throw new Error("not connected");
    return api.get<unknown>("/api/ws9/flags");
  }, [api]);
  const flags = useWs9Flags(api ? `native:${runtimeSlot}` : null, api ? loadFlags : null);
  if (flags?.studio_v2_ws9 && !flags.ws9_routed_browser_kill) return <Ws9NativeBrowser {...props} tabId={tabId} />;
  return <BrowserTab {...props} />;
}
