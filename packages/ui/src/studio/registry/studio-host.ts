import type { StudioTabRef } from "@matrix-os/contracts/studio";
import type { TabPlacement } from "../model/tabs-model.js";

/**
 * What a workstream's `register<Name>Studio(host)` gets (program D13). The same object exists on
 * Electron and Web; the mounted Studio shell binds the implementation. Calls made before Studio is
 * mounted wait in a small bounded queue and run once it binds.
 */
export interface StudioHost {
  /**
   * `placement` is a hint: a host without split view (Electron today) opens split placements as a tab.
   * `focus: false` opens in the background on every host.
   */
  openTab(ref: StudioTabRef, options?: { title?: string; placement?: TabPlacement; focus?: boolean }): void;
  /** `options.pool`: on Agents & providers, preselect that harness's Account pool (Settings owners read it). */
  openSettings(pageId: string, options?: StudioSettingsOptions): void;
  /** Opens a file on a computer (right panel, search results; program D22). */
  openFile?(computerId: string, path: string, at?: { line: number; column?: number }): void;
  /** Opens the right panel on a registered right-panel tab (`registerRightPanelTab`), e.g. WS-14's voice dock. */
  openRightPanel?(tabId: string): void;
}

export interface StudioSettingsOptions {
  /** A harness id ("claude", "codex"…) whose Account pool Agents & providers opens at. */
  pool?: string;
}

export type StudioHostImpl = StudioHost;

const MAX_PENDING = 20;
const SETTINGS_PAGE = /^[a-z0-9][a-z0-9-]{0,63}$/;

const RIGHT_PANEL_TAB = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const HARNESS_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Only known option keys with valid values pass on; a malformed pool is dropped, the page still opens. */
function settingsOptions(options: StudioSettingsOptions | undefined): StudioSettingsOptions | undefined {
  if (options?.pool === undefined) return undefined;
  if (typeof options.pool === "string" && HARNESS_ID.test(options.pool)) return { pool: options.pool };
  console.warn("[studio] openSettings ignored an invalid account pool");
  return undefined;
}

type Pending = { kind: "tab"; args: Parameters<StudioHost["openTab"]> } | { kind: "settings"; pageId: string; options?: StudioSettingsOptions } | { kind: "file"; args: [string, string, { line: number; column?: number }?] }
  | { kind: "right-panel"; tabId: string };

export interface StudioHostHandle {
  host: StudioHost;
  /** The mounted shell binds its implementation; returns an unbind. Pending calls flush in order. */
  bind(impl: StudioHostImpl): () => void;
}

export function createStudioHost(): StudioHostHandle {
  let impl: StudioHostImpl | null = null;
  const pending: Pending[] = [];
  const enqueue = (item: Pending) => {
    if (pending.length >= MAX_PENDING) pending.shift();
    pending.push(item);
  };
  const host: StudioHost = {
    openTab: (...args) => {
      if (impl) impl.openTab(...args);
      else enqueue({ kind: "tab", args });
    },
    openFile: (computerId, path, at) => {
      if (typeof path !== "string" || path.length === 0 || path.length > 4096 || path.includes("\0")) {
        console.warn("[studio] openFile ignored an invalid path");
        return;
      }
      if (impl?.openFile) impl.openFile(computerId, path, at);
      else if (!impl) enqueue({ kind: "file", args: [computerId, path, at] });
    },
    openSettings: (pageId, options) => {
      if (!SETTINGS_PAGE.test(pageId)) {
        console.warn("[studio] openSettings ignored an invalid page id");
        return;
      }
      const safe = settingsOptions(options);
      if (impl) impl.openSettings(pageId, safe);
      else enqueue({ kind: "settings", pageId, options: safe });
    },
    openRightPanel: (tabId) => {
      if (!RIGHT_PANEL_TAB.test(tabId)) {
        console.warn("[studio] openRightPanel ignored an invalid tab id");
        return;
      }
      if (impl?.openRightPanel) impl.openRightPanel(tabId);
      else if (!impl) enqueue({ kind: "right-panel", tabId });
    },
  };
  return {
    host,
    bind(next) {
      impl = next;
      for (const item of pending.splice(0)) {
        if (item.kind === "tab") next.openTab(...item.args);
        else if (item.kind === "file") next.openFile?.(...item.args);
        else if (item.kind === "right-panel") next.openRightPanel?.(item.tabId);
        else next.openSettings(item.pageId, item.options);
      }
      return () => {
        if (impl === next) impl = null;
      };
    },
  };
}

/** The one Studio host per renderer, used by the registration host file and bound by the shell. */
export const studioHost = createStudioHost();

/**
 * "Choose another account" (launch item, both hosts): Settings › Agents & providers at `harness`'s Account pool.
 * Every UI entry point (pane header, terminal row menu) calls this, never openSettings directly.
 */
export function openAccountPool(harness: string, host: Pick<StudioHost, "openSettings"> = studioHost.host): void {
  host.openSettings("agents-providers", { pool: harness });
}
