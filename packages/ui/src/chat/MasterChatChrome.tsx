import { createContext, useContext, useState, type ReactNode } from "react";
import { ComputerIcon, Folder01Icon, Globe02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ChatMasterScope } from "@matrix-os/contracts";
import { masterChatChrome, openMasterChatScope, type MasterChatChrome, type MasterChatScopeOption, type MasterChatsChromeValue } from "./master-chat-chrome.js";
import { useMasterChats, type MasterChatRow } from "./use-master-chats.js";
import type { Ws5ChatClient } from "./ws5-chat-client.js";

const MasterChatsChromeContext = createContext<MasterChatsChromeValue | null>(null);

/** Hosts wrap their Studio tabs in this so a master chat tab's chrome can find its scope (Figma 5.1). */
export function MasterChatsChromeProvider({ value, children }: { value: MasterChatsChromeValue | null; children: ReactNode }) {
  return <MasterChatsChromeContext.Provider value={value}>{children}</MasterChatsChromeContext.Provider>;
}

/** The master chat chrome for this chat in the current Studio host, or null. */
export function useMasterChatChrome(chatId: string | null | undefined): (MasterChatChrome & { openScope(scope: ChatMasterScope): void }) | null {
  const value = useContext(MasterChatsChromeContext);
  const chrome = masterChatChrome(chatId, value);
  return chrome && value ? { ...chrome, openScope: value.openScope } : null;
}

const ICONS = { global: Globe02Icon, computer: ComputerIcon, project: Folder01Icon } as const;

/** Figma 5.1 Scope switch `3060:17555`: Global | <computer> | <project>, the current master's scope selected. */
export function MasterChatScopeSwitch({ options, current, onSelect }: { options: readonly MasterChatScopeOption[]; current: ChatMasterScope; onSelect(scope: ChatMasterScope): void }) {
  return (
    <div className="st-view-switcher st-master-scope" role="radiogroup" aria-label="Master chat scope">
      {options.map((option) => (
        <button key={option.scope} type="button" role="radio" aria-checked={option.scope === current} className="st-view-switcher-item st-master-scope-item"
          onClick={() => { if (option.scope !== current) onSelect(option.scope); }}>
          <HugeiconsIcon icon={ICONS[option.kind]} size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>{option.label}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * A Studio host's master chats (Figma 5.1): the rows WS-3 pins in the sidebar, and the chrome value a master chat tab
 * reads for its "Matrix" title and scope switch. A scope without a master yet is ensured on the gateway, then the list
 * is read again so its row and chrome appear. `chrome` is null while off.
 */
export function useMasterChatsChrome({ client, enabled, computer, projectLabel, openChat }: {
  client: Pick<Ws5ChatClient, "ensureMaster" | "listMasters"> | null;
  enabled: boolean;
  /** The Studio computer id ("computer:<slot>", the master scope's own form) and its name. */
  computer: { id: string; label: string };
  projectLabel?: (projectId: string) => string | undefined;
  openChat(chatId: string, title: string): void;
}): { rows: MasterChatRow[]; chrome: MasterChatsChromeValue | null } {
  const [revision, setRevision] = useState(0);
  const rows = useMasterChats(client, enabled, revision);
  if (!enabled || !client) return { rows, chrome: null };
  return {
    rows,
    chrome: {
      rows,
      computer,
      ...(projectLabel ? { projectLabel } : {}),
      openScope: (scope) => {
        void openMasterChatScope({ client, rows, scope, open: openChat, onEnsured: () => setRevision((value) => value + 1) });
      },
    },
  };
}
