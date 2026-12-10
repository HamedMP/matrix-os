import { z } from "zod/v4";
import {
  CollaborationActorIdSchema, CollaborationIdSchema, CollaborationRuntimeIdSchema, CollaborationTerminalIncarnationSchema,
} from "@matrix-os/contracts";
import { STUDIO_SHARED_RESOURCE_KINDS, StudioTabRefSchema, type StudioSharedTabRef, type StudioTabRef } from "@matrix-os/contracts/studio";
import { studioHost } from "../registry/studio-host.js";

/**
 * Spec 2789 §19 (ENG-767): an item someone shared with the actor (a chat, terminal, project, folder or file on the
 * owner's computer) opens in one Studio tab whose ref is the contract's first-class `{ kind: "shared" }` locator
 * (WS-3): the ids that name it and the authority generation the actor last saw. Never an organization id, role, label
 * or content; the surface re-authorizes against the owner runtime on every mount (StudioSharedSurface). The tab key is
 * `shared|<scopeId>`, so a newer generation updates the same tab (mergeStudioSharedRef), never a second one.
 */
export const STUDIO_SHARED_KINDS = STUDIO_SHARED_RESOURCE_KINDS;
export type StudioSharedKind = (typeof STUDIO_SHARED_KINDS)[number];

/** WS-11's directory locator (TeamSharedLocator): stricter than the tab contract (actor ids, generation ≥ 1). */
export const StudioSharedLocatorSchema = z.strictObject({
  scopeId: CollaborationIdSchema,
  runtimeId: CollaborationRuntimeIdSchema,
  ownerId: CollaborationActorIdSchema,
  kind: z.enum(STUDIO_SHARED_KINDS),
  authorityGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  /** ENG-570: the terminal incarnation the actor last attached to; WS-1's adapter decides whether it still binds. */
  terminalIncarnation: CollaborationTerminalIncarnationSchema.optional(),
}).refine((locator) => locator.kind === "terminal" || locator.terminalIncarnation === undefined, "Only a terminal has an incarnation");
export type StudioSharedLocator = z.infer<typeof StudioSharedLocatorSchema>;

/** The tab ref for a locator, or null when the locator (or the ref it makes) is invalid. */
export function studioSharedRef(locator: StudioSharedLocator): StudioSharedTabRef | null {
  const parsed = StudioSharedLocatorSchema.safeParse(locator);
  if (!parsed.success) return null;
  const { kind, terminalIncarnation, ...ids } = parsed.data;
  const ref = StudioTabRefSchema.safeParse({ kind: "shared", resourceKind: kind, ...ids, ...(terminalIncarnation === undefined ? {} : { terminalIncarnation }) });
  return ref.success && ref.data.kind === "shared" ? ref.data : null;
}

/** The exact locator a shared ref carries, or null for any other ref or one the directory would refuse. */
export function studioSharedLocator(ref: StudioTabRef | null | undefined): StudioSharedLocator | null {
  if (ref?.kind !== "shared") return null;
  const { resourceKind, scopeId, runtimeId, ownerId, authorityGeneration, terminalIncarnation } = ref;
  const parsed = StudioSharedLocatorSchema.safeParse({
    scopeId, runtimeId, ownerId, kind: resourceKind, authorityGeneration, ...(terminalIncarnation === undefined ? {} : { terminalIncarnation }),
  });
  return parsed.success ? parsed.data : null;
}

/**
 * One key per authorization: two mounts for the same item and generation agree; a different item, owner, runtime or
 * generation starts over. The terminal incarnation is left out: binding one (ENG-570) never re-authorizes.
 */
export function studioSharedLocatorKey(locator: StudioSharedLocator): string {
  return [locator.scopeId, locator.runtimeId, locator.ownerId, locator.kind, locator.authorityGeneration].join("|");
}

/** Whether a tab ref is a shared item's tab. */
export function isStudioSharedRef(ref: StudioTabRef | null | undefined): ref is StudioSharedTabRef {
  return ref?.kind === "shared";
}

/**
 * The ref an open shared tab keeps when the same scope is opened again: a newer-or-equal generation replaces it (with
 * the tab's established terminal incarnation unless the new ref names one); an older one, or another scope, never
 * replaces it. Returns `existing` itself when nothing changes, so hosts can skip the update.
 */
export function mergeStudioSharedRef(existing: StudioSharedTabRef, incoming: StudioSharedTabRef): StudioSharedTabRef {
  if (incoming.scopeId !== existing.scopeId || incoming.authorityGeneration < existing.authorityGeneration) return existing;
  const terminalIncarnation = incoming.terminalIncarnation ?? (incoming.resourceKind === "terminal" ? existing.terminalIncarnation : undefined);
  const next: StudioSharedTabRef = { ...incoming, ...(terminalIncarnation === undefined ? {} : { terminalIncarnation }) };
  const same = next.resourceKind === existing.resourceKind && next.runtimeId === existing.runtimeId && next.ownerId === existing.ownerId
    && next.authorityGeneration === existing.authorityGeneration && next.terminalIncarnation === existing.terminalIncarnation;
  return same ? existing : next;
}

/**
 * Opens (or focuses) the shared item's tab through the bound Studio host. Returns false, opening nothing, when the
 * locator is invalid. WS-11's Team rows call it with a directory locator.
 */
export function openStudioShared(locator: StudioSharedLocator, options: { title?: string } = {}): boolean {
  const ref = studioSharedRef(locator);
  if (!ref) {
    console.warn("[studio] openStudioShared refused an invalid locator");
    return false;
  }
  studioHost.host.openTab(ref, { title: options.title ?? "Shared item" });
  return true;
}
