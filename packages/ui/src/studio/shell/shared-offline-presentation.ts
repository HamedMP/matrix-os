import { toLogicalRuntimeId } from "@matrix-os/contracts";
import type { CollaborationOrganizationShare } from "../../collaboration/direct-api.js";
import type { StudioInboxInvitation } from "./inbox-invitations.js";
import type { StudioSharedOfflinePresentation } from "./shared-access.js";
import type { StudioSharedLocator } from "./shared-open.js";

/**
 * Spec 2789 §19 journey 100.6 (Figma `3653:2`, ENG-767): what a host's `offlinePresentation` may say, from data the
 * session already verified, with no request of its own. The hosts record the selected organization's Team roster and
 * the accepted Team directory pages as they load; a read answers only for the session that recorded them.
 *
 * computerName is never set: no authorized collaboration directory entry names the owner's runtime yet, and the
 * recipient's own computer inventory must not be used for it.
 */

type Member = { actorId: string; displayName: string };
const MAX_ORGANIZATIONS = 4;
const MAX_ENTRIES = 500;
const MAX_ITEMS = 50;
const GENERIC_TITLE: Record<CollaborationOrganizationShare["kind"], string> = {
  chat: "Shared chat", terminal: "Shared terminal", project: "Shared project", folder: "Shared folder",
};

function logical(runtimeId: string): string {
  return toLogicalRuntimeId(runtimeId);
}

/** Bounded per-organization maps: the oldest organization goes first, and each keeps its newest entries. */
function bucket<T>(store: Map<string, Map<string, T>>, organizationId: string): Map<string, T> {
  let entries = store.get(organizationId);
  if (!entries) {
    if (store.size >= MAX_ORGANIZATIONS) store.delete(store.keys().next().value!);
    entries = new Map();
    store.set(organizationId, entries);
  }
  return entries;
}

function put<T>(entries: Map<string, T>, key: string, value: T): void {
  entries.delete(key);
  if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value!);
  entries.set(key, value);
}

export interface StudioSharedPresentationCache {
  /** The live session (`null` signed out); a change forgets everything. */
  bind(binding: string | null): void;
  /** A roster page the platform answered for `requestedOrganizationId`; one for another organization is ignored. */
  recordMembers(requestedOrganizationId: string, answeredOrganizationId: string, members: readonly Member[]): void;
  /** An accepted Team directory page for the session; `first` replaces what the organization had. */
  recordDirectory(binding: string, organizationId: string, items: readonly CollaborationOrganizationShare[], page: { first: boolean }): void;
  /** The offline view's fields for the session's selected organization; null when nothing is verified. */
  present(binding: string, locator: StudioSharedLocator, organizationId: string, invitations?: readonly StudioInboxInvitation[]): StudioSharedOfflinePresentation | null;
}

export function createStudioSharedPresentationCache(): StudioSharedPresentationCache {
  let current: string | null = null;
  const members = new Map<string, Map<string, string>>();
  const directory = new Map<string, Map<string, CollaborationOrganizationShare>>();
  const bind = (binding: string | null) => {
    if (binding === current) return;
    current = binding;
    members.clear();
    directory.clear();
  };
  return {
    bind,
    recordMembers(requested, answered, list) {
      if (requested !== answered) return;
      const entries = bucket(members, requested);
      for (const member of list) put(entries, member.actorId, member.displayName);
    },
    recordDirectory(binding, organizationId, items, { first }) {
      if (current === null) bind(binding);
      if (binding !== current) return;
      if (first) directory.delete(organizationId);
      const entries = bucket(directory, organizationId);
      for (const item of items) if (item.organizationId === organizationId) put(entries, item.scopeId, item);
    },
    present(binding, locator, organizationId, invitations) {
      if (current === null || binding !== current) return null;
      const runtime = logical(locator.runtimeId);
      const ownerName = members.get(organizationId)?.get(locator.ownerId)
        ?? invitations?.find((item) => item.locator.ownerId === locator.ownerId && item.preview.ownerName)?.preview.ownerName;
      const items: NonNullable<StudioSharedOfflinePresentation["items"]>[number][] = [];
      for (const item of directory.get(organizationId)?.values() ?? []) {
        if (items.length >= MAX_ITEMS) break;
        if (item.state !== "available" || item.organizationId !== organizationId || item.ownerId !== locator.ownerId || logical(item.runtimeId) !== runtime) continue;
        items.push({ scopeId: item.scopeId, title: item.title ?? GENERIC_TITLE[item.kind], kind: item.kind, role: item.role });
      }
      if (!ownerName && items.length === 0) return null;
      return { ...(ownerName ? { ownerName } : {}), ...(items.length > 0 ? { items } : {}) };
    },
  };
}
