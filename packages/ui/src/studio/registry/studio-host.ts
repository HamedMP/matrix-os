import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { PoolHarnessSchema, type PoolHarness } from "@matrix-os/contracts/ai-accounts";
import type { TabPlacement } from "../model/tabs-model.js";
import { requestChatComposerFocus } from "../../chat/chat-composer-focus.js";

export interface StudioSettingsOptions {
  /** The harness whose account pool Agents & providers should open. */
  pool?: PoolHarness;
}

/**
 * What a workstream's `register<Name>Studio(host)` gets (program D13). The same object exists on
 * Electron and Web. Tab, Settings, file and right-panel requests use a small bounded queue until
 * the mounted Studio shell binds their implementation.
 */
export interface StudioHost {
  /**
   * `placement` is a hint: a host without split view (Electron today) opens split placements as a tab.
   * `focus: false` opens in the background on every host.
   * `composerFocus` (chat refs only, e.g. Inbox Reply): the chat's composer takes keyboard focus once that chat is the
   * active tab and its transcript is mounted. Hosts need not read it; the shared host records the request.
   */
  openTab(ref: StudioTabRef, options?: { title?: string; placement?: TabPlacement; focus?: boolean; composerFocus?: boolean }): void;
  openSettings(pageId: string, options?: StudioSettingsOptions): void;
  /** Opens a file on a computer (right panel, search results; program D22). */
  openFile?(computerId: string, path: string, at?: { line: number; column?: number }): void;
  /** Opens the right panel on a registered right-panel tab (`registerRightPanelTab`), e.g. WS-14's voice dock. */
  openRightPanel?(tabId: string): void;
  /** Shows Desktop for the owner session that supplied this callback. Unavailable or stale callbacks return false. */
  showDesktop?(): boolean;
}

export type StudioHostImpl = StudioHost;

const MAX_PENDING = 20;
const SETTINGS_PAGE = /^[a-z0-9][a-z0-9-]{0,63}$/;

const RIGHT_PANEL_TAB = /^[a-z0-9][a-z0-9._-]{0,63}$/;

type Pending = { kind: "tab"; args: Parameters<StudioHost["openTab"]> } | { kind: "settings"; args: Parameters<StudioHost["openSettings"]> } | { kind: "file"; args: [string, string, { line: number; column?: number }?] }
  | { kind: "right-panel"; tabId: string };

export interface StudioHostHandle {
  host: StudioHost;
  /** The mounted shell binds its implementation; returns an unbind. Pending calls flush in order. */
  bind(impl: StudioHostImpl): () => void;
  /** Binds the synchronous Desktop destination for the lifetime of the authenticated view host. */
  bindDesktopDestination(showDesktop: () => boolean): { isCurrent(): boolean; release(): void };
}

export function createStudioHost(): StudioHostHandle {
  let studioBinding: { host: StudioHostImpl } | null = null;
  let desktopBinding: { host: Pick<StudioHost, "showDesktop"> } | null = null;
  const currentDesktopBinding = () => desktopBinding ?? studioBinding;
  const pending: Pending[] = [];
  const enqueue = (item: Pending) => {
    if (pending.length >= MAX_PENDING) pending.shift();
    pending.push(item);
  };
  const host: StudioHost = {
    openTab: (...args) => {
      const [ref, options] = args;
      // A background open never takes focus, so it never focuses the composer either.
      if (ref.kind === "chat" && options?.composerFocus && options.focus !== false) requestChatComposerFocus(ref.computerId, ref.chatId);
      const impl = studioBinding?.host;
      if (impl) impl.openTab(...args);
      else enqueue({ kind: "tab", args });
    },
    openFile: (computerId, path, at) => {
      if (typeof path !== "string" || path.length === 0 || path.length > 4096 || path.includes("\0")) {
        console.warn("[studio] openFile ignored an invalid path");
        return;
      }
      const impl = studioBinding?.host;
      if (impl?.openFile) impl.openFile(computerId, path, at);
      else if (!impl) enqueue({ kind: "file", args: [computerId, path, at] });
    },
    openSettings: (pageId, options) => {
      if (!SETTINGS_PAGE.test(pageId)) {
        console.warn("[studio] openSettings ignored an invalid page id");
        return;
      }
      const args: Parameters<StudioHost["openSettings"]> = [pageId];
      if (pageId === "agents-providers" && options?.pool) {
        const pool = PoolHarnessSchema.safeParse(options.pool);
        if (pool.success) args.push({ pool: pool.data });
      }
      const impl = studioBinding?.host;
      if (impl) impl.openSettings(...args);
      else enqueue({ kind: "settings", args });
    },
    openRightPanel: (tabId) => {
      if (!RIGHT_PANEL_TAB.test(tabId)) {
        console.warn("[studio] openRightPanel ignored an invalid tab id");
        return;
      }
      const impl = studioBinding?.host;
      if (impl?.openRightPanel) impl.openRightPanel(tabId);
      else if (!impl) enqueue({ kind: "right-panel", tabId });
    },
    get showDesktop() {
      const binding = currentDesktopBinding();
      return () => binding !== null && binding === currentDesktopBinding() && (binding.host.showDesktop?.() ?? false);
    },
  };
  return {
    host,
    bind(next) {
      const binding = { host: next };
      studioBinding = binding;
      for (const item of pending.splice(0)) {
        if (item.kind === "tab") next.openTab(...item.args);
        else if (item.kind === "file") next.openFile?.(...item.args);
        else if (item.kind === "right-panel") next.openRightPanel?.(item.tabId);
        else next.openSettings(...item.args);
      }
      return () => {
        if (studioBinding === binding) studioBinding = null;
      };
    },
    bindDesktopDestination(showDesktop) {
      const binding = { host: { showDesktop } };
      desktopBinding = binding;
      const isCurrent = () => desktopBinding === binding;
      return {
        isCurrent,
        release: () => { if (isCurrent()) desktopBinding = null; },
      };
    },
  };
}

/** The one Studio host per renderer, used by the registration host file and bound by the shell. */
export const studioHost = createStudioHost();
export const openSettings: StudioHost["openSettings"] = studioHost.host.openSettings;

/** Open the terminal's harness pool from the pane header or terminal row menu. */
export function openAccountPool(harness: PoolHarness, host: Pick<StudioHost, "openSettings"> = studioHost.host): void {
  host.openSettings("agents-providers", { pool: harness });
}
