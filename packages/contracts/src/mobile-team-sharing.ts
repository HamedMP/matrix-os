import type { z } from "zod/v4";

import type { CollaborationDiscoveryItemSchema } from "./collaboration.js";

/**
 * ENG-767 §19 · Figma 100.10 (`3663:2`): team sharing on Web Mobile and Native Mobile.
 * Phones decide invitations and open accepted items read only, even for a Desktop
 * Editor. A pending invitation shows only the inviter, kind and role (§19 security
 * matrix), so the resource name appears after Accept. Directory rows are locators and
 * confer no authority; the owner runtime authorizes every read.
 */
export type MobileDiscoveryItem = z.infer<typeof CollaborationDiscoveryItemSchema>;

export const MOBILE_SHARING_COPY = {
  invitations: "Invitations",
  sharedWithMe: "Shared with me",
  whatYoullGet: "What you'll get",
  phoneNote: "On your phone you can look. Edit and type on a computer.",
  accept: "Accept",
  decline: "Decline",
  terminalWatching: "Watching. Typing happens on a computer.",
  terminalInputOff: "Input is off on the phone",
  chatReadOnly: "Read only on the phone. Reply from a computer.",
  folderReadOnly: "Folders open as a read-only file list.",
  /** Until the owner advertises a server-verified read-only binding (WS-15), nothing opens on the phone. */
  openUnavailable: "Looking at this on the phone isn't available yet. Open it on a computer.",
  revoked: "Your access was removed.",
  unavailable: "This isn't available right now.",
  empty: "Nothing is shared with you yet.",
} as const;

/** The only error copy a phone shows for team sharing: its own refusals, else a generic line. */
export const MOBILE_SHARING_ERRORS = {
  homeOffline: "Their computer isn't answering. Try again later.",
  gone: "This invitation is no longer here.",
  grantDecline: "Declining a team share isn't available yet.",
  signIn: "Sign in again to see shared items.",
  generic: "Couldn't do that. Try again.",
} as const;

const REVIEWED_ERRORS = new Set<string>(Object.values(MOBILE_SHARING_ERRORS));

/**
 * What to show for a failed team sharing action (t22n P2): reviewed copy only, never a
 * raw message (Zod issues, transport or provider errors). Callers log the error by name.
 */
export function teamSharingErrorText(error: unknown): string | null {
  if (error === null || error === undefined) return null;
  return error instanceof Error && REVIEWED_ERRORS.has(error.message) ? error.message : MOBILE_SHARING_ERRORS.generic;
}

type ScopeKind = MobileDiscoveryItem["kind"];

const KIND_LABEL: Record<ScopeKind, string> = { chat: "Chat", terminal: "Terminal", project: "Project", folder: "Folder", file: "File", app: "App" };
const KIND_NOUN: Record<ScopeKind, string> = { chat: "a chat", terminal: "a terminal", project: "a project", folder: "a folder", file: "a file", app: "an app" };
const WHAT_YOULL_GET: Record<ScopeKind, string> = {
  project: "Everything in this project, now and later: files, chats and terminals.",
  folder: "Everything in this folder, now and later: files, chats and terminals.",
  chat: "This chat's messages and discussion.",
  terminal: "This terminal's output, live.",
  file: "This file.",
  app: "This app.",
};

export interface MobileSharingLabels {
  owner(ownerId: string): string | null;
  computer(ownerId: string, runtimeId: string): string | null;
  organization(organizationId: string): string | null;
}

export type MobileInvitationDecision =
  | { kind: "invitation"; invitationId: string; expectedRevision: string }
  | { kind: "grant"; scopeId: string; grantId: string };

export interface MobileInvitationView {
  key: string;
  initial: string;
  title: string;
  kind: string;
  role: string | null;
  where: string;
  whatYoullGet: string;
  note: string;
  /** Null while the owner's computer cannot answer: nothing to decide yet. */
  decision: MobileInvitationDecision | null;
  /** First-open team grants have no decline route yet (WS-11/WS-15), so they offer Accept only. */
  canDecline: boolean;
}

const ROLE_LABEL = { owner: "Owner", editor: "Editor", viewer: "Viewer" } as const;

function initialOf(name: string | null): string {
  return name ? name.trim().charAt(0).toUpperCase() || "?" : "?";
}

/** Frame 1: an invitation or first-open team grant, or null for anything else. */
export function mobileInvitationView(item: MobileDiscoveryItem, labels: MobileSharingLabels): MobileInvitationView | null {
  if (item.status === "accepted") return null;
  const invitation = item.status === "invited" ? item.resource : undefined;
  const owner = invitation?.owner.displayName ?? labels.owner(item.ownerId);
  const ownerName = owner ?? "Someone";
  const organization = item.organizationId ? labels.organization(item.organizationId) : null;
  const where = ["On " + ownerName, labels.computer(item.ownerId, item.runtimeId) ?? "their computer", item.home ? "Offline" : organization]
    .filter((part): part is string => Boolean(part)).join(" · ");
  const shared = {
    initial: initialOf(owner),
    kind: KIND_LABEL[item.kind],
    where,
    whatYoullGet: WHAT_YOULL_GET[item.kind],
    note: MOBILE_SHARING_COPY.phoneNote,
  };
  if (item.status === "invited") {
    return {
      key: item.invitationId,
      ...shared,
      title: `${ownerName} invited you to ${KIND_NOUN[item.kind]}`,
      role: invitation ? ROLE_LABEL[invitation.role] : null,
      decision: invitation && !item.home ? { kind: "invitation", invitationId: item.invitationId, expectedRevision: invitation.revision } : null,
      canDecline: true,
    };
  }
  return {
    key: item.grantId,
    ...shared,
    title: `${ownerName} shared ${KIND_NOUN[item.kind]} with your team`,
    role: null,
    decision: item.home ? null : { kind: "grant", scopeId: item.scopeId, grantId: item.grantId },
    canDecline: false,
  };
}

/** "Editor · read only here": a Desktop Editor only looks on the phone. */
export function mobileRoleLine(role: "owner" | "editor" | "viewer" | null, lastSeen: string | null): string {
  const base = role === "editor" ? "Editor · read only here" : role ? ROLE_LABEL[role] : null;
  if (!lastSeen) return base ?? "";
  return base ? `${base} · last seen ${lastSeen}` : `Last seen ${lastSeen}`;
}

export interface MobileSharedLocator {
  scopeId: string;
  ownerId: string;
  runtimeId: string;
  kind: ScopeKind;
  authorityGeneration: MobileDiscoveryItem["authorityGeneration"];
}

export interface MobileSharedRow {
  scopeId: string;
  kind: ScopeKind;
  title: string;
  roleLine: string;
  locator: MobileSharedLocator;
}

export interface MobileSharedGroup {
  key: string;
  owner: string;
  initial: string;
  computer: string;
  availability: "online" | "offline";
  rows: MobileSharedRow[];
}

type AcceptedItem = Extract<MobileDiscoveryItem, { status: "accepted" }>;

const GENERIC_TITLE: Record<ScopeKind, string> = {
  chat: "Shared chat", terminal: "Shared terminal", project: "Shared project", folder: "Shared folder", file: "Shared file", app: "Shared app",
};

function titleOf(item: AcceptedItem): string {
  const resource = item.resource;
  if (!resource) return GENERIC_TITLE[item.kind];
  if ("chat" in resource) return resource.chat.title;
  if ("project" in resource) return resource.overview?.name ?? GENERIC_TITLE.project;
  return GENERIC_TITLE.terminal;
}

/**
 * Frame 2: accepted items grouped by owner and computer (`[ownerId, runtimeId]`, as the
 * desktop Team section). A home that denies the caller or no longer recognizes them hides
 * the row; an offline home keeps a generic row so the share is not forgotten.
 */
export function sharedWithMeGroups(items: readonly MobileDiscoveryItem[], labels: MobileSharingLabels): MobileSharedGroup[] {
  const groups = new Map<string, MobileSharedGroup>();
  for (const item of items) {
    if (item.status !== "accepted" || item.home === "denied" || item.home === "unauthenticated") continue;
    const key = `${item.ownerId}/${item.runtimeId}`;
    let group = groups.get(key);
    if (!group) {
      const owner = labels.owner(item.ownerId);
      group = { key, owner: owner ?? "Someone", initial: initialOf(owner), computer: labels.computer(item.ownerId, item.runtimeId) ?? "Their computer", availability: "online", rows: [] };
      groups.set(key, group);
    }
    if (item.home === "offline") group.availability = "offline";
    group.rows.push({
      scopeId: item.scopeId,
      kind: item.kind,
      title: titleOf(item),
      roleLine: item.home === "offline" && !item.resource ? "Offline" : mobileRoleLine(item.resource?.scope.role ?? null, null),
      locator: { scopeId: item.scopeId, ownerId: item.ownerId, runtimeId: item.runtimeId, kind: item.kind, authorityGeneration: item.authorityGeneration },
    });
  }
  return [...groups.values()];
}
