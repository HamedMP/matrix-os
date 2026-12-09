import { useMemo, useState, type ReactNode } from "react";
import { SurfaceChromeContext, type SurfaceChromeHost, type SurfaceChromeSpec } from "../desktop-shell/SurfaceChrome";

export interface StudioSurfaceChromeProps {
  /** Shown while the hosted surface has not set a title (a new draft). */
  fallbackTitle: string;
  /** Project and computer labels; empty parts are dropped. */
  context: ReadonlyArray<string | null | undefined>;
  children: ReactNode;
}

/**
 * The Studio Chat tab's chrome host (D38, Figma 3b.2 `3036:826`). Giving WorkTab a SurfaceChromeContext
 * makes it drop its standalone Chat navigation and inspector gutters; its title and actions render in
 * this subheader, overlaid like the OSWindow top bar so WorkTab's own top reservation still applies.
 * The Studio sidebar stays the only navigator.
 */
export function StudioSurfaceChrome({ fallbackTitle, context, children }: StudioSurfaceChromeProps) {
  const [chrome, setChrome] = useState<SurfaceChromeSpec | null>(null);
  const host = useMemo<SurfaceChromeHost>(() => ({ setChrome }), []);
  const contextLabel = context.filter((part): part is string => typeof part === "string" && part.length > 0).join(" · ");
  const right = chrome?.actionsBeforeRightPane && chrome.rightPaneWidth ? chrome.rightPaneWidth : 0;
  return (
    <SurfaceChromeContext.Provider value={host}>
      <div className="st-surface-chrome">
        <header className="st-surface-subheader" role="group" aria-label="Chat" style={{ right: `${right}px` }}>
          {chrome?.hideTitle ? null : <span className="st-surface-subheader-title">{chrome?.title ?? fallbackTitle}</span>}
          {contextLabel ? <span className="st-surface-subheader-context">{contextLabel}</span> : null}
          <span className="st-surface-subheader-actions">{chrome?.rightActions}</span>
        </header>
        {children}
      </div>
    </SurfaceChromeContext.Provider>
  );
}
