import { useCallback, useEffect, useMemo, useRef } from "react";
import { BrowserApp, newBrowserTabId, type BrowserAppPersistence, type BrowserComputer } from "@matrix-os/ui/browser-app";
import { useWs9Flags } from "@matrix-os/ui/desktop";
import { normalizeBrowserUrl, type BrowserTabsState } from "@matrix-os/contracts";
import EmbedHost from "../embeds/EmbedHost";
import { invoke } from "../../lib/operator";
import { releaseParkedEmbed } from "../embeds/embed-parking";
import { tabEmbedPersistence } from "../embeds/tab-embed-persistence";
import { nativeFilesProvider } from "../files/Ws9NativeFiles";
import type { FilesProvider } from "@matrix-os/ui/files-explorer";
import BrowserTab from "./BrowserTab";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { useBrowserNavigation } from "../../stores/browser-navigation";

const TABS_KEY = "matrix.ws9.browser.tabs.v1:native";
const LEGACY_SESSION_KEY = "matrix.desktop.browser.session.v1";
const THIS_MAC = "local";

/** The old Browser's tabs (max 8, This Mac) move into the new store once; the old key is then removed. */
export function migrateLegacyBrowserSession(storage: Pick<Storage, "getItem" | "removeItem">): BrowserTabsState | null {
  let raw: string | null;
  try {
    raw = storage.getItem(LEGACY_SESSION_KEY);
  } catch (error: unknown) {
    console.warn("[browser] Old tabs unreadable:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
  if (!raw) return null;
  storage.removeItem(LEGACY_SESSION_KEY);
  try {
    const parsed = JSON.parse(raw) as { tabs?: Array<{ url?: unknown }> };
    const tabs = (Array.isArray(parsed.tabs) ? parsed.tabs : []).slice(0, 8).flatMap((tab) => {
      const url = typeof tab?.url === "string" ? normalizeBrowserUrl(tab.url) : null;
      return url ? [{ tabId: newBrowserTabId(), computerId: THIS_MAC, mode: "this_mac" as const, url }] : [];
    });
    return { version: 1, tabs, activeTabId: tabs.at(-1)?.tabId ?? null, lastComputerId: THIS_MAC };
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
}

type TabStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Saved Browser tabs for one signed-in account: the next account on a shared Mac
 * never sees (or loads through its own computer) another account's URLs. Signed
 * out, tabs live only in memory. The old installation-wide tabs move into the
 * first account that signs in, then the old key is gone.
 */
export function browserTabsPersistence(account: string | null, storage: TabStorage = window.localStorage): BrowserAppPersistence | undefined {
  if (!account) return undefined;
  const key = `${TABS_KEY}:${encodeURIComponent(account)}`;
  return {
    load() {
      try {
        const raw = storage.getItem(key);
        if (raw) return JSON.parse(raw);
        return migrateLegacyBrowserSession(storage);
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

  // C3 file:// on a Matrix computer reads its Files API; one provider per computer, stable across renders.
  const api = useConnection((state) => state.api);
  const fileProviders = useMemo(() => {
    const providers = new Map<string, FilesProvider>();
    if (!api) return providers;
    for (const entry of computers) {
      if (entry.kind === "cloud") providers.set(entry.id, nativeFilesProvider(api.forRuntime(entry.id.slice("computer:".length))));
    }
    return providers;
  }, [api, computers]);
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
      renderPage={(tab, computer, pageActive) => computer?.kind === "this_mac"
        ? <EmbedHost kind="browser" url={tab.url} active={pageActive} layoutRevision={layoutRevision} visualScale={visualScale} {...(tabId ? pagePersistence(tabId, tab.tabId) : {})} />
        : <EmbedHost kind="browser" url={tab.url} route={tab.computerId.slice("computer:".length)} active={pageActive} layoutRevision={layoutRevision} visualScale={visualScale} {...(tabId ? pagePersistence(tabId, tab.tabId) : {})} />}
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
