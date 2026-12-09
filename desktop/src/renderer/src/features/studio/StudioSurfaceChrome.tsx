import { useMemo, useState, type ReactNode } from "react";
import { MasterChatScopeSwitch, useMasterChatChrome } from "@matrix-os/ui";
import { StudioSubheader } from "@matrix-os/ui/studio";
import { SurfaceChromeContext, type SurfaceChromeHost, type SurfaceChromeSpec } from "../desktop-shell/SurfaceChrome";

export interface StudioSurfaceChromeProps {
  /** Shown while the hosted surface has not set a title (a new draft). */
  fallbackTitle: string;
  /** Project and computer labels; empty parts are dropped. */
  context: ReadonlyArray<string | null | undefined>;
  /** The tab's chat: a master chat (Figma 5.1) shows "Matrix", what it sees, and its scope switch. */
  chatId?: string | null;
  children: ReactNode;
}

/**
 * The Studio Chat tab's chrome host (D38, Figma 3b.2 `3036:826`). Giving WorkTab a SurfaceChromeContext
 * makes it drop its standalone Chat navigation and inspector gutters; its title and actions render in
 * the shared subheader, overlaid like the OSWindow top bar so WorkTab's own top reservation still applies.
 * The Studio sidebar stays the only navigator. Web's host renders the same `StudioSubheader`.
 */
export function StudioSurfaceChrome({ fallbackTitle, context, chatId, children }: StudioSurfaceChromeProps) {
  const [chrome, setChrome] = useState<SurfaceChromeSpec | null>(null);
  const host = useMemo<SurfaceChromeHost>(() => ({ setChrome }), []);
  const master = useMasterChatChrome(chatId);
  const right = chrome?.actionsBeforeRightPane && chrome.rightPaneWidth ? chrome.rightPaneWidth : 0;
  return (
    <SurfaceChromeContext.Provider value={host}>
      <div className="st-surface-chrome">
        <StudioSubheader
          title={master ? master.title : chrome?.hideTitle ? undefined : chrome?.title ?? fallbackTitle}
          context={master ? master.context : context}
          actions={master ? <><MasterChatScopeSwitch options={master.options} current={master.current} onSelect={master.openScope} />{chrome?.rightActions}</> : chrome?.rightActions}
          rightInset={right}
        />
        {children}
      </div>
    </SurfaceChromeContext.Provider>
  );
}
