"use client";

import { useMemo, useState, type ReactNode } from "react";
import { MasterChatScopeSwitch, useMasterChatChrome } from "@matrix-os/ui";
import { StudioSubheader } from "@matrix-os/ui/studio";
import { WebChatTabChromeContext, type WebChatTabChromeHost, type WebChatTabChromeSpec } from "@/components/chat/web-chat-tab-chrome";

/**
 * Web Studio's Chat tab chrome host (D38, Figma 3b.2 `3036:826`), the Web counterpart of Electron's
 * `StudioSurfaceChrome`. The Chat tab surface publishes its title, "project · computer" and actions
 * through `WebChatTabChromeContext`; this host renders the one shared subheader.
 *
 * A master chat (Figma 5.1 `3060:17209`) shows "Matrix", what it sees, and the Global | <computer> | <project> scope
 * switch ahead of the Chat's own actions.
 *
 * `enabled` follows `studio_v2_chat`: while it is off (or still loading) the surface is the legacy Chat with its
 * own header, so there is no subheader and no host. The tree is the same either way, so a flag that settles after
 * mount never remounts the Chat or loses its draft.
 */
export function WebStudioChatChrome({ children, enabled = true, chatId }: { children: ReactNode; enabled?: boolean; chatId?: string | null }) {
  const [chrome, setChrome] = useState<WebChatTabChromeSpec | null>(null);
  const host = useMemo<WebChatTabChromeHost>(() => ({ setChrome }), []);
  const master = useMasterChatChrome(enabled ? chatId : null);
  return (
    <WebChatTabChromeContext.Provider value={enabled ? host : null}>
      <div className="st-surface-chrome">
        {enabled ? (
          <StudioSubheader layout="flow" title={master ? master.title : chrome?.title ?? "New chat"} context={master ? master.context : chrome?.context}
            actions={master ? <><MasterChatScopeSwitch options={master.options} current={master.current} onSelect={master.openScope} />{chrome?.rightActions}</> : chrome?.rightActions} />
        ) : null}
        <div className="st-surface-body">{children}</div>
      </div>
    </WebChatTabChromeContext.Provider>
  );
}
