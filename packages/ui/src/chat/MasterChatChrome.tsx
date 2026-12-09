import { createContext, useContext, useState, type ReactNode } from "react";
import { ComputerIcon, Folder01Icon, Globe02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ChatMasterScopeSchema, masterChatHeadline, splitMasterScope, type ChatMasterScope } from "@matrix-os/contracts";
import { masterChatRow, useMasterChats, type MasterChatRow } from "./use-master-chats.js";
import type { Ws5ChatClient } from "./ws5-chat-client.js";

/** What a Studio host knows about master chats (Figma 5.1 `3060:17209`), for the master chat tab's chrome. */
export interface MasterChatsChromeValue {
  /** `useMasterChats` rows: the owner's master chats on this computer's gateway, global first. */
  rows: readonly MasterChatRow[];
  /** The Studio computer this host shows ("computer:<slot>", the master scope's own form) and its name. */
  computer?: { id: string; label: string };
  /** A project's name for a `project:<id>` scope; the id shows when unknown. */
  projectLabel?: (projectId: string) => string | undefined;
  /** Open (creating when needed) the master chat for this scope. */
  openScope(scope: ChatMasterScope): void;
}

export interface MasterChatScopeOption {
  scope: ChatMasterScope;
  kind: "global" | "computer" | "project";
  label: string;
}

export interface MasterChatChrome {
  /** The subheader title: always "Matrix" (Figma 5.1). */
  title: string;
  /** "Master chat · sees every computer and project" (or one computer, one project). */
  context: string;
  current: ChatMasterScope;
  options: MasterChatScopeOption[];
}

/** Global, this computer, then the scopes the owner already has, at most this many segments. */
const MAX_OPTIONS = 5;

const MasterChatsChromeContext = createContext<MasterChatsChromeValue | null>(null);

export function MasterChatsChromeProvider({ value, children }: { value: MasterChatsChromeValue | null; children: ReactNode }) {
  return <MasterChatsChromeContext.Provider value={value}>{children}</MasterChatsChromeContext.Provider>;
}

function scopeLabel(scope: ChatMasterScope, value: Pick<MasterChatsChromeValue, "computer" | "projectLabel">): MasterChatScopeOption {
  const [kind, ref] = splitMasterScope(scope);
  if (kind === "global") return { scope, kind, label: "Global" };
  if (kind === "computer") return { scope, kind, label: scope === value.computer?.id ? value.computer.label : ref };
  return { scope, kind, label: value.projectLabel?.(ref) ?? ref };
}

/**
 * The chrome of a master chat tab (Figma 5.1): "Matrix", what it sees, and the Global | <computer> | <project> switch,
 * from the host's real master chats. Null for any other chat, so ordinary Chats keep their own title.
 */
export function masterChatChrome(chatId: string | null | undefined, value: Omit<MasterChatsChromeValue, "openScope"> | null): MasterChatChrome | null {
  if (!chatId || !value) return null;
  const row = value.rows.find((candidate) => candidate.chatId === chatId);
  if (!row) return null;
  const computer = value.computer && ChatMasterScopeSchema.safeParse(value.computer.id).success && value.computer.id.startsWith("computer:")
    ? value.computer.id : undefined;
  const scopes: ChatMasterScope[] = ["global", ...(computer ? [computer] : [])];
  const rank = (scope: ChatMasterScope) => (scope === "global" ? 0 : scope.startsWith("computer:") ? 1 : 2);
  for (const scope of [row.scope, ...value.rows.map((candidate) => candidate.scope)].sort((left, right) => rank(left) - rank(right))) {
    if (!scopes.includes(scope) && (scopes.length < MAX_OPTIONS || scope === row.scope)) scopes.push(scope);
  }
  const options = scopes.sort((left, right) => rank(left) - rank(right)).map((scope) => scopeLabel(scope, value));
  const ref = options.find((option) => option.scope === row.scope);
  return { title: "Matrix", context: masterChatHeadline(row.scope, row.scope === "global" ? undefined : ref?.label), current: row.scope, options };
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

/**
 * Opens a scope's master chat: the listed one, or one the server ensures (idempotent per owner and scope). Calls
 * `onEnsured` after a new one so the host re-lists. Failures are logged by error name only and leave the tab as is.
 */
export async function openMasterChatScope(input: {
  client: Pick<Ws5ChatClient, "ensureMaster">;
  rows: readonly MasterChatRow[];
  scope: ChatMasterScope;
  open(chatId: string, title: string): void;
  onEnsured?: () => void;
}): Promise<void> {
  const listed = input.rows.find((row) => row.scope === input.scope);
  if (listed) {
    input.open(listed.chatId, listed.title);
    return;
  }
  try {
    const master = await input.client.ensureMaster(input.scope);
    input.onEnsured?.();
    input.open(master.record.chat.id, masterChatRow({ scope: master.scope, chatId: master.record.chat.id }).title);
  } catch (error: unknown) {
    console.warn("[chat] Master chat unavailable:", error instanceof Error ? error.name : "UnknownError");
  }
}
