"use client";

import { useMemo, useState, type ReactNode } from "react";
import { StudioSubheader } from "@matrix-os/ui/studio";
import { WebChatTabChromeContext, type WebChatTabChromeHost, type WebChatTabChromeSpec } from "@/components/chat/web-chat-tab-chrome";

/**
 * Web Studio's Chat tab chrome host (D38, Figma 3b.2 `3036:826`), the Web counterpart of Electron's
 * `StudioSurfaceChrome`. The Chat tab surface publishes its title, "project · computer" and actions
 * through `WebChatTabChromeContext`; this host renders the one shared subheader.
 *
 * `enabled` follows `studio_v2_chat`: while it is off (or still loading) the surface is the legacy Chat with its
 * own header, so there is no subheader and no host. The tree is the same either way, so a flag that settles after
 * mount never remounts the Chat or loses its draft.
 */
export function WebStudioChatChrome({ children, enabled = true }: { children: ReactNode; enabled?: boolean }) {
  const [chrome, setChrome] = useState<WebChatTabChromeSpec | null>(null);
  const host = useMemo<WebChatTabChromeHost>(() => ({ setChrome }), []);
  return (
    <WebChatTabChromeContext.Provider value={enabled ? host : null}>
      <div className="st-surface-chrome">
        {enabled ? <StudioSubheader layout="flow" title={chrome?.title ?? "New chat"} context={chrome?.context} actions={chrome?.rightActions} /> : null}
        <div className="st-surface-body">{children}</div>
      </div>
    </WebChatTabChromeContext.Provider>
  );
}
