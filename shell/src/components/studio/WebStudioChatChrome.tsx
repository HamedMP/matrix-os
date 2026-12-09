"use client";

import { useMemo, useState, type ReactNode } from "react";
import { StudioSubheader } from "@matrix-os/ui/studio";
import { WebChatTabChromeContext, type WebChatTabChromeHost, type WebChatTabChromeSpec } from "@/components/chat/web-chat-tab-chrome";

/**
 * Web Studio's Chat tab chrome host (D38, Figma 3b.2 `3036:826`), the Web counterpart of Electron's
 * `StudioSurfaceChrome`. The Chat tab surface publishes its title, "project · computer" and actions
 * through `WebChatTabChromeContext`; this host renders the one shared subheader.
 */
export function WebStudioChatChrome({ children }: { children: ReactNode }) {
  const [chrome, setChrome] = useState<WebChatTabChromeSpec | null>(null);
  const host = useMemo<WebChatTabChromeHost>(() => ({ setChrome }), []);
  return (
    <WebChatTabChromeContext.Provider value={host}>
      <div className="st-surface-chrome">
        <StudioSubheader layout="flow" title={chrome?.title ?? "New chat"} context={chrome?.context} actions={chrome?.rightActions} />
        <div className="st-surface-body">{children}</div>
      </div>
    </WebChatTabChromeContext.Provider>
  );
}
