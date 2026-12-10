import {
  ATTENTION_MAX_SCOPES, AttentionItemRefSchema, AttentionScopeTagSchema, STUDIO_LOCAL_COMPUTER_ID, attentionItemKey, type AttentionItemRef, type AttentionState,
} from "@matrix-os/contracts/studio";
import type { StudioStatusKind } from "../icon-map.js";
import { sidebarAgentKey, sidebarTerminalKey } from "./sidebar-forest.js";
import { sidebarChatKey, type SidebarSources } from "./sidebar-model.js";
import type { SidebarLifecycleFacts } from "./sidebar-shelves.js";

/**
 * Attention shelves (specs/2781-studio-shell/attention-shelves.md): which sidebar items have server state, and how the
 * owner's stored state reaches the sidebar sources as lifecycle facts. Pure.
 *
 * Attention items are OWNER-SCOPED: the platform keys them by the signed-in owner (from the session) plus the item ref,
 * and no input names an owner. Item titles never leave the client here: a ref carries ids only, and nothing in this
 * module reports to analytics.
 *
 * Item refs (contract `AttentionItemRefSchema`; ids the contract rejects get no ref, so a get never fails on them):
 * - terminal: its canonical `workspaceId:tabId` on its computer, plus the program's incarnation when known; on This
 *   computer and SSH, its native address (`native-terminal`);
 * - agent: its WS-4 node id on its computer;
 * - chat: its chat id on the computer it ran on (the host's default computer when the chat names none).
 * Scope tags (`computer:<id>`, `project:<id>`, `space:<id>`, at most 4) let the server count archived items per scope.
 */

/** Items tracked per account at once (four `get` batches of 500). */
export const ATTENTION_ITEMS_CAP = 2_000;

export interface StudioAttentionEntry {
  /** The sidebar item key (`t:…`, `a:…`, `chat:…`). */
  sidebarKey: string;
  ref: AttentionItemRef;
  /** `attentionItemKey(ref)`. */
  key: string;
  scopes: readonly string[];
  status: StudioStatusKind;
  /** Last activity the client saw (ISO), sent with settles. */
  activityAt: string | null;
  /** Agents: the terminal they run in (`<computerId>|<workspaceId:tabId>`) and its incarnation, so its row resolves to the agent. */
  agentTerminal?: string;
  agentIncarnation?: string;
  /** When the agent last replied (ISO), when the source knows it; null when it knows there was no reply yet. */
  lastReplyAt?: string | null;
}

function scopeTags(computerId: string, projectId?: string | null, spaceId?: string | null): string[] {
  const tags = [`computer:${computerId}`, ...(projectId ? [`project:${projectId}`] : []), ...(spaceId ? [`space:${spaceId}`] : [])];
  return tags.filter((tag) => AttentionScopeTagSchema.safeParse(tag).success).slice(0, ATTENTION_MAX_SCOPES);
}

function parseRef(candidate: unknown): AttentionItemRef | null {
  const parsed = AttentionItemRefSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * A terminal's ref: a gateway computer's canonical `workspaceId:tabId`, or a This computer / SSH terminal's native
 * address (`t7`, `vps/t7`). Native refs carry no incarnation, so a reused address inherits the shelf state (accepted,
 * attention-shelves spec). A malformed id has none.
 */
export function terminalAttentionRef(computerId: string, terminalId: string, incarnation?: string | null): AttentionItemRef | null {
  if (computerId === STUDIO_LOCAL_COMPUTER_ID || computerId.startsWith("ssh:")) {
    return parseRef({ kind: "native-terminal", computerId, address: terminalId });
  }
  const [workspaceId, tabId, extra] = terminalId.split(":");
  if (extra !== undefined || !workspaceId || !tabId) return null;
  const withIncarnation = incarnation ? parseRef({ kind: "terminal", computerId, workspaceId, tabId, incarnation }) : null;
  return withIncarnation ?? parseRef({ kind: "terminal", computerId, workspaceId, tabId });
}

/** Every terminal, agent and chat in the sources that can hold attention state, capped at ATTENTION_ITEMS_CAP. */
export function attentionEntries(sources: SidebarSources, options: { defaultComputerId?: string } = {}): StudioAttentionEntry[] {
  const out: StudioAttentionEntry[] = [];
  const full = () => out.length >= ATTENTION_ITEMS_CAP;
  const projectOfTerminal = new Map<string, string | null>();
  for (const computer of sources.computers) {
    for (const terminal of computer.terminals) {
      if (full()) return out;
      const sidebarKey = sidebarTerminalKey(computer.id, terminal.id);
      projectOfTerminal.set(sidebarKey, terminal.projectId ?? null);
      const ref = terminalAttentionRef(computer.id, terminal.id, terminal.incarnation);
      if (!ref) continue;
      const space = terminal.spaceIds?.[0] ?? terminal.spaceId ?? null;
      out.push({
        sidebarKey, ref, key: attentionItemKey(ref), scopes: scopeTags(computer.id, terminal.projectId, space), status: terminal.status, activityAt: terminal.updatedAt ?? null,
        // Presence's real reply time replaces the activity heuristic for terminals that have presence.
        lastReplyAt: terminal.lastReplyAt === undefined ? terminal.lifecycle?.lastReplyAt : terminal.lastReplyAt,
      });
    }
  }
  for (const agent of sources.agents ?? []) {
    if (full()) return out;
    const ref = parseRef({ kind: "agent", computerId: agent.computerId, nodeId: agent.nodeId });
    if (!ref) continue;
    const projectId = agent.terminalId ? projectOfTerminal.get(sidebarTerminalKey(agent.computerId, agent.terminalId)) ?? null : null;
    out.push({
      sidebarKey: sidebarAgentKey(agent.computerId, agent.nodeId), ref, key: attentionItemKey(ref), scopes: scopeTags(agent.computerId, projectId), status: agent.status, activityAt: agent.updatedAt ?? null,
      // WS-4's real reply time wins (null included); a node without it falls back to the activity heuristic.
      ...(agent.lifecycle?.lastReplyAt !== undefined ? { lastReplyAt: agent.lifecycle.lastReplyAt } : {}),
      ...(agent.terminalId ? { agentTerminal: `${agent.computerId}|${agent.terminalId}` } : {}), ...(agent.incarnation ? { agentIncarnation: agent.incarnation } : {}),
    });
  }
  for (const chat of sources.chats ?? []) {
    if (full()) return out;
    const computerId = chat.computerId ?? options.defaultComputerId;
    if (!computerId) continue;
    const ref = parseRef({ kind: "chat", computerId, chatId: chat.id });
    if (!ref) continue;
    out.push({
      sidebarKey: sidebarChatKey(chat.id), ref, key: attentionItemKey(ref), scopes: scopeTags(computerId, chat.projectId), status: chat.status, activityAt: chat.updatedAt ?? null,
      ...(chat.lastReplyAt !== undefined ? { lastReplyAt: chat.lastReplyAt } : {}),
    });
  }
  return out;
}

/** A turn ending, a question or a failure is a reply: it wakes an until-reply snooze once it is newer than the snooze. */
const REPLY_STATUSES: ReadonlySet<StudioStatusKind> = new Set(["needs-you", "done", "failed"]);

/**
 * When the item's agent last replied, for until-reply snoozes. The source's own reply time wins, null included (a chat's
 * gateway computes it from run outcomes, so the owner reading or writing never moves it). A source that does not know
 * it falls back to its activity while its status is a reply.
 */
export function attentionEntryReplyAt(entry: StudioAttentionEntry): string | null {
  if (entry.lastReplyAt !== undefined) return entry.lastReplyAt;
  return REPLY_STATUSES.has(entry.status) ? entry.activityAt : null;
}

function lifecycleFor(entry: StudioAttentionEntry, own: SidebarLifecycleFacts | null | undefined, state: AttentionState | undefined): SidebarLifecycleFacts {
  const lastReplyAt = own?.lastReplyAt === undefined ? attentionEntryReplyAt(entry) : own.lastReplyAt;
  return {
    ...own,
    item: entry.ref,
    lastReplyAt,
    ...(state ? {
      snoozedAt: state.snoozedAt, snoozedUntil: state.snoozedUntil, snooze: state.snooze,
      settledAt: state.settledAt, settleReason: state.settleReason, archivedAt: state.archivedAt,
    } : {}),
  };
}

/**
 * The sources with every attention item's lifecycle facts filled from the stored state (missing = nothing stored), so
 * buildSidebarModel and buildInboxModel place items with effectiveAttention. Items without a ref are left as they are.
 */
export function withAttention(sources: SidebarSources, entries: readonly StudioAttentionEntry[], states: ReadonlyMap<string, AttentionState>): SidebarSources {
  if (entries.length === 0) return sources;
  const bySidebarKey = new Map(entries.map((entry) => [entry.sidebarKey, entry]));
  const fill = <T extends { lifecycle?: SidebarLifecycleFacts | null }>(value: T, sidebarKey: string): T => {
    const entry = bySidebarKey.get(sidebarKey);
    return entry ? { ...value, lifecycle: lifecycleFor(entry, value.lifecycle, states.get(entry.key)) } : value;
  };
  return {
    ...sources,
    computers: sources.computers.map((computer) => ({ ...computer, terminals: computer.terminals.map((terminal) => fill(terminal, sidebarTerminalKey(computer.id, terminal.id))) })),
    ...(sources.agents ? { agents: sources.agents.map((agent) => fill(agent, sidebarAgentKey(agent.computerId, agent.nodeId))) } : {}),
    ...(sources.chats ? { chats: sources.chats.map((chat) => fill(chat, sidebarChatKey(chat.id))) } : {}),
  };
}
