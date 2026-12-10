import { ChatMasterScopeSchema, masterChatHeadline, splitMasterScope, type ChatMasterScope } from "@matrix-os/contracts";
import { masterChatRow, type MasterChatRow } from "./use-master-chats.js";
import type { Ws5ChatClient } from "./ws5-chat-client.js";
import type { MasterChatConnectors, MasterChatSees } from "./master-chat-sees.js";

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
  /** What the global master chat sees, counted from the host's own sources (the "Sees" row). */
  sees?: MasterChatSees;
  /** The signed-in owner's connectors (`useStudioConnectors`), named in the "Sees" row after the counts. */
  connectors?: MasterChatConnectors;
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

function scopeOption(scope: ChatMasterScope, value: Pick<MasterChatsChromeValue, "computer" | "projectLabel">): MasterChatScopeOption {
  const [kind, ref] = splitMasterScope(scope);
  if (kind === "global") return { scope, kind, label: "Global" };
  if (kind === "computer") return { scope, kind, label: scope === value.computer?.id ? value.computer.label : ref };
  return { scope, kind, label: value.projectLabel?.(ref) ?? ref };
}

const rank = (scope: ChatMasterScope) => (scope === "global" ? 0 : scope.startsWith("computer:") ? 1 : 2);

/**
 * The chrome of a master chat tab (Figma 5.1): "Matrix", what it sees, and the Global | <computer> | <project> switch,
 * from the host's real master chats. Null for any other chat, so ordinary Chats keep their own title.
 */
export function masterChatChrome(chatId: string | null | undefined, value: Omit<MasterChatsChromeValue, "openScope"> | null): MasterChatChrome | null {
  if (!chatId || !value) return null;
  const row = value.rows.find((candidate) => candidate.chatId === chatId);
  if (!row) return null;
  const computer = value.computer && value.computer.id.startsWith("computer:") && ChatMasterScopeSchema.safeParse(value.computer.id).success
    ? value.computer.id : undefined;
  const scopes = new Set<ChatMasterScope>(["global", ...(computer ? [computer] : [])]);
  for (const scope of [row.scope, ...value.rows.map((candidate) => candidate.scope)].sort((left, right) => rank(left) - rank(right))) {
    if (scopes.size < MAX_OPTIONS || scope === row.scope) scopes.add(scope);
  }
  const options = [...scopes].sort((left, right) => rank(left) - rank(right)).map((scope) => scopeOption(scope, value));
  const current = options.find((option) => option.scope === row.scope);
  return { title: "Matrix", context: masterChatHeadline(row.scope, row.scope === "global" ? undefined : current?.label), current: row.scope, options };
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
