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
  openSettings(pageId: string): void;
}

export type StudioHostImpl = StudioHost;

const MAX_PENDING = 20;
const SETTINGS_PAGE = /^[a-z0-9][a-z0-9-]{0,63}$/;

type Pending = { kind: "tab"; args: Parameters<StudioHost["openTab"]> } | { kind: "settings"; pageId: string };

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
    openSettings: (pageId) => {
      if (!SETTINGS_PAGE.test(pageId)) {
        console.warn("[studio] openSettings ignored an invalid page id");
        return;
      }
      if (impl) impl.openSettings(pageId);
      else enqueue({ kind: "settings", pageId });
    },
  };
  return {
    host,
    bind(next) {
      impl = next;
      for (const item of pending.splice(0)) {
        if (item.kind === "tab") next.openTab(...item.args);
        else next.openSettings(item.pageId);
      }
      return () => {
        if (impl === next) impl = null;
      };
    },
  };
}

/** The one Studio host per renderer, used by the registration host file and bound by the shell. */
export const studioHost = createStudioHost();
