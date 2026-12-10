import { attentionItemKey, STUDIO_LOCAL_COMPUTER_ID, type AttentionItemRef, type AttentionState } from "@matrix-os/contracts/studio";
import type { StudioStatusKind } from "../icon-map.js";
import { relativeAge, terminalExitText } from "./current-computer.js";
import type { SidebarRow } from "./session-tree.js";
import { computerForest, forestRow, type ForestItem, type ForestRowContext } from "./sidebar-forest.js";
import { LOOSE_PROJECT_ID } from "./sidebar-items.js";
import { sidebarChatKey, type SidebarChatSource, type SidebarComputerSource, type SidebarSources } from "./sidebar-model.js";
import { attentionStatusOf, lifecycleAttention, sidebarStatusShelf, type SidebarLifecycleFacts, type SidebarPrFact } from "./sidebar-shelves.js";

/**
 * Sidebar slice 1c (Figma 97.9 `3620:2` Home · Inbox; requests/sidebar-option-a.md "UX research CONFIRMED"): the
 * cross-computer Inbox, built from the SAME sources the sidebar renders (`buildSidebarModel`'s `SidebarSources`), so
 * the Inbox and the sidebar never disagree. Pure.
 *
 * - Needs you: needs-you items, oldest waiting first, then failed items (flagged; their reason shows in red).
 * - Review: items with an open PR that do not need you.
 * - Snoozed: items effectiveAttention reads as snoozed (the owner's stored attention state, `withAttention`).
 * - Settled today: done items whose stored `settledAt` is today. Archived items never wait anywhere.
 * - Settled today and Archive history (studio.attention.list) map back to rows with `inboxHistoryItems`.
 * Computer chips show when the listed items span 2+ computers or the account has 2+ (and no single computer is chosen). Each section is capped (`limit`) and keeps its total.
 */

export const INBOX_LIMIT = 200;
export const INBOX_SECTION_IDS = ["needs-you", "review", "snoozed", "settled"] as const;
export type InboxSectionId = (typeof INBOX_SECTION_IDS)[number];
export type InboxTabId = InboxSectionId | "archive";

const SECTION_LABELS: Record<InboxSectionId, string> = { "needs-you": "Needs you", review: "Review", snoozed: "Snoozed", settled: "Settled today" };

/** The page tabs (97.9) and the sections each shows; the first tab is the whole inbox. */
export const INBOX_TABS: readonly { id: InboxTabId; label: string; sections: readonly InboxSectionId[] }[] = [
  { id: "needs-you", label: "Needs you", sections: ["needs-you", "review", "snoozed"] },
  { id: "review", label: "Review", sections: ["review"] },
  { id: "snoozed", label: "Snoozed", sections: ["snoozed"] },
  { id: "settled", label: "Settled today", sections: ["settled"] },
  { id: "archive", label: "Archive", sections: [] },
];

export interface InboxItem {
  key: string;
  kind: "terminal" | "agent" | "chat";
  title: string;
  status: StudioStatusKind;
  /** Failed items sit in Needs you with a red mark and their reason. */
  failed: boolean;
  reason?: string;
  /** The sidebar row this item stands for: hosts open it with the same opener as a sidebar click. */
  row: Extract<SidebarRow, { type: "session" | "chat" }>;
  /** Nothing to open (an agent whose terminal is not listed). */
  inert: boolean;
  computerId: string | null;
  /** Only when the listed items span 2+ computers. */
  computerChip?: string;
  /** "↳ reconnect-fix": the agent or swarm it belongs to. */
  parent?: string;
  project?: string;
  /** The user space holding it ("space support"), when known. */
  space?: string;
  agent?: string | null;
  /** When it started waiting (its last change), and that as "2m". */
  since: string | null;
  age?: string;
  lifecycle?: SidebarLifecycleFacts;
  /** The owner-scoped attention item it stands for (snooze, archive and settle act on it); absent without a store. */
  attentionRef?: AttentionItemRef;
  /** Its pull request with a link (PR facts): a Review row offers Open PR. */
  pr?: { state: SidebarPrFact["state"]; url: string };
  /**
   * The gateway terminal it runs in (an agent: its own terminal), for row actions (Approve, Open logs, Restart). Absent for
   * This computer / SSH terminals (native addresses, no incarnation) and for chats.
   */
  terminalRef?: InboxTerminalRef;
}

export interface InboxTerminalRef {
  workspaceId: string;
  tabId: string;
  incarnation?: string;
  /** The runtime slot whose inventory listed it (agents); otherwise the host maps the item's computer to its slot. */
  runtimeSlot?: string;
  exitCode?: number | null;
}

/** A gateway terminal's `workspaceId:tabId` as a ref; null on This computer and SSH (native addresses). */
function inboxTerminalRef(computerId: string, terminalId: string | null | undefined, extra: Omit<InboxTerminalRef, "workspaceId" | "tabId">): InboxTerminalRef | null {
  if (!terminalId || computerId === STUDIO_LOCAL_COMPUTER_ID || computerId.startsWith("ssh:")) return null;
  const [workspaceId, tabId, rest] = terminalId.split(":");
  if (!workspaceId || !tabId || rest !== undefined) return null;
  return {
    workspaceId, tabId, ...(extra.incarnation ? { incarnation: extra.incarnation } : {}), ...(extra.runtimeSlot ? { runtimeSlot: extra.runtimeSlot } : {}),
    ...(extra.exitCode !== undefined ? { exitCode: extra.exitCode } : {}),
  };
}

const linkedPr = (pr: SidebarPrFact | null | undefined) => (pr?.url ? { pr: { state: pr.state, url: pr.url } } : {});

export interface InboxSection { id: InboxSectionId; label: string; items: readonly InboxItem[]; total: number }

export interface InboxModel {
  sections: Record<InboxSectionId, InboxSection>;
  counts: Record<InboxTabId, number>;
  /** Needs you across every computer (the sidebar Inbox row's badge); never follows the filter. */
  badge: number;
  /** The subline: "3 need you · 1 to review · across 4 computers and 3 projects" (waiting items, after the filter). */
  facts: { needsYou: number; review: number; computers: number; projects: number };
  /** The computer filter's choices (every computer the sidebar lists, then the account's other computers). */
  computers: readonly { id: string; label: string }[];
  /** The filter in effect; an unknown id reads as All computers (null). */
  computerId: string | null;
}

export interface InboxModelOptions {
  computerId?: string | null;
  now?: number;
  limit?: number;
  /** The owner's idleShelfDays (auto-settle); the contract default when absent. */
  idleSettleDays?: number;
  /**
   * Every computer on the account (the host's runtime computers, This computer, SSH), for the filter: merged after the
   * sources' computers by id, so a computer with nothing listed is still a choice. Capped at MAX_FILTER_COMPUTERS.
   */
  accountComputers?: readonly { id: string; label: string }[];
}

/** Bounds the filter's choices (Studio's per-computer cap: 1 local + 64 SSH + 20 Matrix). */
const MAX_FILTER_COMPUTERS = 85;

/** The sources' computers, then the account's other computers, by id (the filter's choices and the chips' labels). */
export function inboxComputers(sources: SidebarSources, account: readonly { id: string; label: string }[] = []): { id: string; label: string }[] {
  const out = new Map<string, { id: string; label: string }>();
  for (const computer of [...sources.computers, ...account]) {
    if (out.size >= MAX_FILTER_COMPUTERS) break;
    if (!out.has(computer.id)) out.set(computer.id, { id: computer.id, label: computer.label });
  }
  return [...out.values()];
}

/** A listed item before its chip and age, with where `place` put it (an Inbox section, or a shelf on a queue page). */
export interface InboxCandidate<S extends string = InboxSectionId> extends Omit<InboxItem, "computerChip" | "age"> {
  section: S;
  /** Project identity across computers, for the subline count. */
  projectKey?: string;
}
type Candidate<S extends string = InboxSectionId> = InboxCandidate<S>;

function parseTime(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
}

function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

export interface InboxPlaceInput { status: StudioStatusKind; pr: SidebarPrFact | null | undefined; lifecycle: SidebarLifecycleFacts | null | undefined; updatedAt: string | null | undefined }
/** Where an item goes (null: it is left out). */
export type InboxPlace<S extends string = InboxSectionId> = (input: InboxPlaceInput) => { section: S; failed: boolean } | null;
type Place<S extends string = InboxSectionId> = InboxPlace<S>;

/**
 * The section an item belongs to, or null when it does not wait on the person. effectiveAttention places it, like the
 * sidebar: archived items never wait; snoozed ones sit on Snoozed until they wake; done items settled today (stored) on
 * Settled today.
 */
function placeIn(now: number, idleSettleDays: number | undefined): Place {
  return ({ status, pr, lifecycle, updatedAt }) => {
    const attention = lifecycleAttention(lifecycle, { status: attentionStatusOf(status), updatedAt, pr }, { nowMs: now, idleSettleDays });
    if (attention.archived) return null;
    if (attention.snoozed) return { section: "snoozed", failed: false };
    const { shelf, failed } = sidebarStatusShelf(status, pr);
    if (shelf === "needs-you") return { section: "needs-you", failed };
    if (shelf === "review") return { section: "review", failed: false };
    const settled = parseTime(lifecycle?.settledAt);
    if (shelf === "done" && attention.settled && settled !== null && sameDay(settled, now)) return { section: "settled", failed: false };
    return null;
  };
}

/** An age ("16h") or a bare status word is not a failure reason; the age shows only at the row's right edge. */
const NOT_A_REASON = /^(?:\d+[smhdw]|now|failed|needs you)$/i;

function failureReason(meta: string | null | undefined): string | undefined {
  const text = meta?.trim();
  return text && !NOT_A_REASON.test(text) ? text : undefined;
}

/**
 * The row's subline (Figma 97.9; slice 3 fix for QA d8f13809f0, where a failed chat read "16h"): a failed item gives its
 * reason (with its space), else its context; anything else gives "↳ parent · project · space". Never the age.
 */
export function inboxItemSubline(item: Pick<InboxItem, "failed" | "reason" | "parent" | "project" | "space">): { text: string; failed: boolean } {
  const space = item.space ? `space ${item.space}` : "";
  const context = [item.parent ? `↳ ${item.parent}` : "", item.project ?? "", space].filter(Boolean).join(" · ");
  if (!item.failed) return { text: context, failed: false };
  const text = item.reason ? [item.reason, space].filter(Boolean).join(" · ") : context || "Failed";
  return { text, failed: true };
}

/** The first user space holding a terminal (multi-membership first), by name. */
function terminalSpace(computer: SidebarComputerSource, terminal: ForestItem["terminal"]): string | undefined {
  const id = terminal?.spaceIds?.[0] ?? terminal?.spaceId;
  return id ? computer.spaces?.find((space) => space.id === id)?.name : undefined;
}

/** Oldest first; unknown times last. */
const byTimeAsc = (pick: (item: Candidate<string>) => number | null) => (a: Candidate<string>, b: Candidate<string>) => (pick(a) ?? Number.MAX_SAFE_INTEGER) - (pick(b) ?? Number.MAX_SAFE_INTEGER);

/**
 * A section's order: Needs you oldest waiting first, then failed items; Snoozed by wake time; Settled today newest
 * first; anything else oldest first. Queue pages sort Needs you and Review the same way.
 */
export function sortInboxSection<C extends Candidate<string>>(id: InboxSectionId, items: readonly C[]): C[] {
  const since = (item: Candidate<string>) => parseTime(item.since);
  switch (id) {
    case "needs-you": {
      const sorted = [...items].sort(byTimeAsc(since));
      return [...sorted.filter((item) => !item.failed), ...sorted.filter((item) => item.failed)];
    }
    case "snoozed": return [...items].sort(byTimeAsc((item) => parseTime(item.lifecycle?.snoozedUntil)));
    case "settled": return [...items].sort((a, b) => (parseTime(b.lifecycle?.settledAt) ?? 0) - (parseTime(a.lifecycle?.settledAt) ?? 0));
    default: return [...items].sort(byTimeAsc(since));
  }
}

function nodeCandidates<S extends string>(sources: SidebarSources, place: Place<S>): Candidate<S>[] {
  const out: Candidate<S>[] = [];
  // A cross-computer parent (a swarm coordinator on another computer) is named by its node.
  const nodeTitles = new Map((sources.agents ?? []).map((agent) => [`${agent.runtimeSlot ?? ""}\u0000${agent.nodeId}`, agent.title]));
  for (const computer of sources.computers) {
    const projects = new Map(computer.projects.map((project) => [project.id, project.name]));
    const ctx: ForestRowContext = { looseProjectId: LOOSE_PROJECT_ID, projects };
    const seenTerminals = new Set<string>();
    const walk = (item: ForestItem, parent: ForestItem | null) => {
      // A split is a container (its panes are listed); a discovered Herdr terminal is read-only and never waits.
      const listed = item.kind !== "split" && item.kind !== "herdr";
      const terminalId = item.terminal?.id;
      if (listed && !(terminalId && seenTerminals.has(terminalId))) {
        if (terminalId) seenTerminals.add(terminalId);
        const lifecycle = item.node?.lifecycle ?? item.terminal?.lifecycle ?? null;
        const pr = item.node?.pr ?? item.terminal?.pr;
        const placed = place({ status: item.status, pr, lifecycle, updatedAt: item.updatedAt });
        if (placed) {
          const row = forestRow(item, 0, {}, ctx);
          const projectId = item.terminal?.projectId ?? null;
          const crossParent = !parent && item.node?.parentNodeId ? nodeTitles.get(`${item.node.runtimeSlot ?? ""}\u0000${item.node.parentNodeId}`) : undefined;
          const parentTitle = parent && parent.kind !== "split" ? parent.title : crossParent;
          // A source's own reason wins; else a terminal's exit code ("Exited with code N").
          const reason = placed.failed ? failureReason(item.terminal?.meta ?? item.node?.meta) ?? terminalExitText(item.terminal?.exitCode) : undefined;
          const space = terminalSpace(computer, item.terminal);
          const terminalRef = inboxTerminalRef(computer.id, item.terminal?.id ?? item.node?.terminalId, {
            incarnation: item.terminal?.incarnation ?? item.node?.incarnation ?? undefined, runtimeSlot: item.node?.runtimeSlot, exitCode: item.terminal?.exitCode,
          });
          out.push({
            key: item.key, kind: item.kind === "agent" ? "agent" : "terminal", title: item.title, status: item.status, failed: placed.failed,
            row: placed.failed ? { ...row, failed: true } : row, inert: row.inert === true, computerId: computer.id,
            since: item.updatedAt ?? null, section: placed.section,
            agent: row.session.agent ?? null,
            ...(reason ? { reason } : {}), ...(space ? { space } : {}),
            ...(parentTitle ? { parent: parentTitle } : {}),
            ...(projectId && projects.has(projectId) ? { project: projects.get(projectId)!, projectKey: `${computer.id}\u0000${projectId}` } : {}),
            ...(lifecycle ? { lifecycle } : {}), ...(lifecycle?.item ? { attentionRef: lifecycle.item } : {}), ...linkedPr(pr),
            ...(terminalRef ? { terminalRef } : {}),
          });
        }
      }
      for (const child of item.children) walk(child, item.kind === "split" ? parent : item);
    };
    for (const top of computerForest(computer, sources.agents ?? [])) walk(top, null);
  }
  return out;
}

function chatCandidate<S extends string>(sources: SidebarSources, chat: SidebarChatSource, place: Place<S>): Candidate<S> | null {
  const placed = place({ status: chat.status, pr: chat.pr, lifecycle: chat.lifecycle, updatedAt: chat.updatedAt });
  if (!placed) return null;
  const { id, title, status, meta, ref } = chat;
  // Chats run on a computer: the hosts name it on the chat's tab ref when the source doesn't (lead, 97.9 chips).
  const computerId = chat.computerId ?? (ref?.kind === "chat" ? ref.computerId : null);
  const project = chat.projectId ? sources.computers.find((computer) => computer.id === computerId)?.projects.find((entry) => entry.id === chat.projectId) : undefined;
  return {
    key: sidebarChatKey(id), kind: "chat", title, status, failed: placed.failed, inert: false, computerId,
    row: { type: "chat", key: sidebarChatKey(id), depth: 0, chat: { id, title, status, ...(meta ? { meta } : {}), ...(ref ? { ref } : {}) }, pinned: false, ...(placed.failed ? { failed: true as const } : {}) },
    since: chat.updatedAt ?? null, section: placed.section,
    // WS-5 (87147ba15b): the reviewed, app-safe failure copy wins; the row meta is the older fallback.
    ...(placed.failed && (failureReason(chat.failureReason) ?? failureReason(meta)) ? { reason: (failureReason(chat.failureReason) ?? failureReason(meta))! } : {}),
    ...(project ? { project: project.name, projectKey: `${computerId}\u0000${project.id}` } : {}),
    ...(chat.lifecycle ? { lifecycle: chat.lifecycle } : {}), ...(chat.lifecycle?.item ? { attentionRef: chat.lifecycle.item } : {}), ...linkedPr(chat.pr),
  };
}

/** Bounds the chats read per build, as the sidebar does. */
const MAX_CHATS = 5_000;

/** Every node and chat the sources list, each placed by `place`: the one walk behind the Inbox and the queue pages. */
export function inboxCandidates<S extends string>(sources: SidebarSources, place: InboxPlace<S>): InboxCandidate<S>[] {
  return [
    ...nodeCandidates(sources, place),
    ...(sources.chats ?? []).slice(0, MAX_CHATS).flatMap((chat) => chatCandidate(sources, chat, place) ?? []),
  ];
}

/**
 * Chips name each row's computer whenever there's more than one to tell apart: the items span 2+, or the account has
 * 2+ (the filter shows; Figma 97.9). Filtered to one computer, they say nothing new and drop. Returns the labeler, or
 * null when no row gets a chip.
 */
export function inboxChipLabeler(
  computers: readonly { id: string; label: string }[], visible: readonly { computerId: string | null }[], filtered: boolean,
): ((computerId: string) => string) | null {
  const spanned = new Set(visible.flatMap((item) => (item.computerId ? [item.computerId] : [])));
  if (filtered || (spanned.size < 2 && computers.length < 2)) return null;
  const labels = new Map(computers.map((computer) => [computer.id, computer.label]));
  return (computerId) => labels.get(computerId) ?? computerId;
}

/** Candidates as rows: their age, and their computer chip when `chip` names one. */
export function inboxItemsFrom(candidates: readonly InboxCandidate<string>[], now: number, chip: ((computerId: string) => string) | null): InboxItem[] {
  return candidates.map(({ section: _section, projectKey: _projectKey, ...item }): InboxItem => {
    const age = relativeAge(item.since ?? undefined, now);
    return { ...item, ...(age ? { age } : {}), ...(chip && item.computerId ? { computerChip: chip(item.computerId) } : {}) };
  });
}

export function buildInboxModel(sources: SidebarSources, options: InboxModelOptions = {}): InboxModel {
  const now = options.now ?? sources.now;
  const limit = Math.max(0, options.limit ?? INBOX_LIMIT);
  const computers = inboxComputers(sources, options.accountComputers);
  const computerId = options.computerId && computers.some((computer) => computer.id === options.computerId) ? options.computerId : null;
  const all = inboxCandidates(sources, placeIn(now, options.idleSettleDays));
  const badge = all.filter((item) => item.section === "needs-you").length;
  const visible = computerId ? all.filter((item) => item.computerId === computerId) : all;
  const chip = inboxChipLabeler(computers, visible, computerId !== null);
  const sectionFor = (id: InboxSectionId): InboxSection => {
    const sorted = sortInboxSection(id, visible.filter((item) => item.section === id));
    return { id, label: SECTION_LABELS[id], items: inboxItemsFrom(sorted.slice(0, limit), now, chip), total: sorted.length };
  };
  // Spelled out (not Object.fromEntries + a cast) so a new section id fails to compile until it is listed here.
  const sections: Record<InboxSectionId, InboxSection> = {
    "needs-you": sectionFor("needs-you"), review: sectionFor("review"), snoozed: sectionFor("snoozed"), settled: sectionFor("settled"),
  };
  const waiting = visible.filter((item) => item.section === "needs-you" || item.section === "review");
  return {
    sections,
    counts: {
      "needs-you": sections["needs-you"].total, review: sections.review.total, snoozed: sections.snoozed.total, settled: sections.settled.total, archive: 0,
    },
    badge,
    facts: {
      needsYou: sections["needs-you"].total,
      review: sections.review.total,
      computers: new Set(waiting.flatMap((item) => (item.computerId ? [item.computerId] : []))).size,
      projects: new Set(waiting.flatMap((item) => (item.projectKey ? [item.projectKey] : []))).size,
    },
    computers,
    computerId,
  };
}

const CLOSED_TITLES: Record<AttentionItemRef["kind"], string> = { terminal: "Closed terminal", "native-terminal": "Closed terminal", agent: "Agent", chat: "Chat" };

/**
 * Settled and Archive history (studio.attention.list pages) as Inbox rows: an item the sources still list keeps its row
 * (it opens like a sidebar click); one they no longer list (a closed terminal) shows a kind label and is inert, but can
 * still be unarchived. `since` is when it settled or was archived.
 */
export function inboxHistoryItems(sources: SidebarSources, states: readonly AttentionState[], options: { now: number; shelf: "settled" | "archived" }): InboxItem[] {
  const known = new Map<string, Candidate>();
  const any: Place = ({ status }) => ({ section: "settled", failed: status === "failed" });
  const index = (candidate: Candidate | null) => {
    const ref = candidate?.attentionRef;
    if (candidate && ref && !known.has(attentionItemKey(ref))) known.set(attentionItemKey(ref), candidate);
  };
  nodeCandidates(sources, any).forEach(index);
  for (const chat of (sources.chats ?? []).slice(0, MAX_CHATS)) index(chatCandidate(sources, chat, any));
  return states.map((state): InboxItem => {
    const key = attentionItemKey(state.item);
    const since = (options.shelf === "settled" ? state.settledAt : state.archivedAt) ?? state.updatedAt;
    const age = relativeAge(since ?? undefined, options.now);
    const hit = known.get(key);
    if (hit) {
      const { section: _section, projectKey: _projectKey, ...item } = hit;
      return { ...item, since, ...(age ? { age } : {}), attentionRef: state.item };
    }
    const title = CLOSED_TITLES[state.item.kind];
    const rowKey = `attention:${key}`;
    const row: InboxItem["row"] = state.item.kind === "chat"
      ? { type: "chat", key: rowKey, depth: 0, chat: { id: state.item.chatId, title, status: "idle" }, pinned: false }
      : { type: "session", key: rowKey, depth: 0, computerId: state.item.computerId, projectId: LOOSE_PROJECT_ID, inert: true, session: { id: key, title, kind: state.item.kind === "agent" ? "agent" : "terminal", status: "idle" } };
    return {
      key: rowKey, kind: state.item.kind === "native-terminal" ? "terminal" : state.item.kind, title, status: "idle", failed: false, row, inert: true, computerId: state.item.computerId,
      since, ...(age ? { age } : {}), attentionRef: state.item,
    };
  });
}
