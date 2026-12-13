"use client";

import { useLayoutEffect, useRef } from "react";
import { scopePageToken, studioScopeToken, STUDIO_SPACE_PAGE_PATH, type StudioScopeItemRow } from "@matrix-os/ui/studio";
import type { BoundCanonicalShellChatReader } from "@/lib/canonical-chat-bound-reader";
import { useWindowManager } from "@/hooks/useWindowManager";
import { webBuiltinTabRef } from "./web-studio-model";

interface SpaceChatLauncher {
  selectedSpaceId: string | null;
  covered: boolean;
  reader: BoundCanonicalShellChatReader | null;
  canOpenRow(row: StudioScopeItemRow, spaceId: string): boolean;
  openMemberChat(row: StudioScopeItemRow, spaceId: string, signal: AbortSignal): Promise<boolean>;
  activateChat(): void;
}

/** A Space click owns admission only. An admitted transcript keeps its independent reader. */
export function useWebSpaceChatLauncher(options: SpaceChatLauncher) {
  const latest = useRef(options);
  const pending = useRef<{ isCurrent(): boolean; cancel(): void } | null>(null);
  useLayoutEffect(() => {
    latest.current = options;
    if (pending.current && !pending.current.isCurrent()) pending.current.cancel();
  });
  useLayoutEffect(() => () => pending.current?.cancel(), []);

  return (row: StudioScopeItemRow, spaceId: string, origin: "page" | "sidebar") => {
    pending.current?.cancel();
    const manager = useWindowManager.getState();
    const initialWindow = manager.getFocusedWindow();
    const initialToken = initialWindow ? scopePageToken(webBuiltinTabRef(initialWindow), STUDIO_SPACE_PAGE_PATH, "space") : null;
    const source = latest.current.reader;
    if (!source) return;
    const admission = new AbortController();
    const isCurrent = () => {
      const current = latest.current;
      if (admission.signal.aborted || source.signal.aborted || current.reader !== source || current.covered || !current.canOpenRow(row, spaceId)) return false;
      const window = useWindowManager.getState().getFocusedWindow();
      const token = window ? scopePageToken(webBuiltinTabRef(window), STUDIO_SPACE_PAGE_PATH, "space") : null;
      if (window?.id !== initialWindow?.id || token !== initialToken) return false;
      return origin === "sidebar" ? current.selectedSpaceId === spaceId : token === studioScopeToken(spaceId);
    };
    if (!isCurrent()) return;

    const unsubscribe = useWindowManager.subscribe(() => { if (!isCurrent()) request.cancel(); });
    const release = () => {
      unsubscribe();
      if (pending.current === request) pending.current = null;
    };
    const request = { isCurrent, cancel() { release(); admission.abort(); } };
    pending.current = request;
    void latest.current.openMemberChat(row, spaceId, admission.signal).then((accepted) => {
      if (!accepted || pending.current !== request || !isCurrent()) { request.cancel(); return; }
      release();
      latest.current.activateChat();
    }, (error: unknown) => {
      if (!admission.signal.aborted) console.warn("[studio-spaces] Chat open unavailable", error instanceof Error ? error.name : "UnknownError");
      request.cancel();
    });
  };
}
