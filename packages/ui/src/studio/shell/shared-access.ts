import { createContext, type ReactNode } from "react";
import { CollaborationScopeSchema, toLogicalRuntimeId, type CollaborationScope } from "@matrix-os/contracts";
import { StudioSharedLocatorSchema, type StudioSharedLocator } from "./shared-open.js";

/**
 * Spec 2789 §19 (ENG-767): how a shared tab re-authorizes. The host adapter reads the exact scope from the owner
 * runtime (`GET /api/collaboration/scopes/:scopeId`, routed by the platform to the scope's registered runtime), never
 * a directory row; this module verifies the answer against the tab's locator and the live selected organization.
 *
 * Runtime: the scope body (CollaborationScopeSchema, strict) names no runtime, so hosts return `{ scope, runtimeId }`
 * with the runtime of the signed direct session that answered (validated against the platform-signed ticket in the
 * direct client's exchange). It must equal the tab's runtime in logical form (`vps:<id>` and `vps-<id>` agree); a missing
 * or different runtime is unavailable, so a tab persisted for one runtime never restores against another (WS-11).
 */
export interface StudioSharedScopeRead { scope: unknown; runtimeId?: unknown }
export type StudioSharedRole = "viewer" | "editor" | "owner";
export type StudioSharedUnavailableReason = "offline" | "revoked" | "not_found" | "unauthenticated" | "wrong_org" | "stale";
export type StudioSharedAccess =
  | { status: "ok"; role: StudioSharedRole; generation: number; scope: CollaborationScope }
  /** Not accepted yet: the host's invitation preview (WS-11's accept/decline renders it). */
  | { status: "pending"; preview: unknown }
  /** `lastSeen`: ISO time of the last verified availability, when the host knows it. */
  | { status: "unavailable"; reason: StudioSharedUnavailableReason; lastSeen?: string };
export type StudioSharedOkAccess = Extract<StudioSharedAccess, { status: "ok" }>;
export interface StudioSharedOfflinePresentation {
  ownerName?: string;
  computerName?: string;
  items?: readonly { scopeId: string; title: string; kind: StudioSharedLocator["kind"]; role: StudioSharedRole }[];
  onMessageOwner?: () => void;
}

/** What the surface hands a per-kind view. */
export interface StudioSharedViewCallbacks {
  /** ENG-570: the terminal incarnation the view attached to; ignored when invalid or unchanged. */
  onTerminalBound(incarnation: string): void;
  /**
   * The view learned its access ended (its stream says so, or its first load was denied/not found; not a network blip):
   * the gate hides the view at once and re-authorizes; a revoked answer is final (WS-5, ENG-767).
   */
  onUnavailable(): void;
}

/** What both hosts provide around their tab panels (StudioSharedContext). */
export interface StudioSharedHost {
  /** Re-authorizes the locator on the owner runtime for the selected organization; aborted on unmount or locator change. */
  reauthorize(locator: StudioSharedLocator, options: { organizationId: string | null; signal: AbortSignal }): Promise<StudioSharedAccess>;
  /**
   * The native view per kind (WS-5 chat, WS-1 terminal, fid-team project/folder/file). Called only after "ok"; a
   * terminal locator keeps its `terminalIncarnation` (ENG-570). `view.onTerminalBound(incarnation)` reports the
   * incarnation a terminal view attached to, so the tab keeps it. Absent: the surface says the kind's view is coming.
   */
  renderShared?(access: StudioSharedOkAccess, locator: StudioSharedLocator, view?: StudioSharedViewCallbacks): ReactNode;
  /** ENG-570: writes a terminal tab's bound incarnation into that tab's ref (it survives a restore). */
  bindTerminalIncarnation?(tabId: string, incarnation: string): void;
  /** The invitation preview for a pending item (WS-11). Absent: a generic "Waiting for you to accept". */
  renderInvitation?(preview: unknown, locator: StudioSharedLocator): ReactNode;
  /** Current signed actor and org only. Labels and siblings must come from authorized data for this owner and runtime. */
  offlinePresentation?(locator: StudioSharedLocator, organizationId: string): StudioSharedOfflinePresentation | null;
  /** Directory or authority events for this locator; each one re-authorizes. Returns an unsubscribe. */
  subscribe?(locator: StudioSharedLocator, onInvalidate: () => void): () => void;
  /** The live selected organization (Clerk / trusted core), read on each render; never from params or storage. */
  activeOrganizationId(): string | null;
  /** False while the host's organization membership is still loading: the tab waits, with no request. Absent = ready. */
  organizationReady?(): boolean;
  /** Closes the tab (the unavailable states' Close). */
  close?(tabId: string): void;
}

/** Hosts provide it around their tab panels; the registered `__shared__` surface only receives tab props. */
export const StudioSharedContext = createContext<StudioSharedHost | null>(null);

export const STUDIO_SHARED_REAUTHORIZE_TIMEOUT_MS = 10_000;
/** Manual Retry attempts per item while its owner's computer is offline; there is no automatic retry. */
export const STUDIO_SHARED_MAX_RETRIES = 3;

const unavailable = (reason: StudioSharedUnavailableReason): StudioSharedAccess => ({ status: "unavailable", reason });

/** A `{ scope, runtimeId }` read; a bare scope has no `scope` key (CollaborationScopeSchema is strict). */
function isScopeRead(raw: unknown): raw is StudioSharedScopeRead {
  return typeof raw === "object" && raw !== null && "scope" in raw;
}

/**
 * Verifies an owner's scope answer (a bare scope, or `{ scope, runtimeId }`) against the tab's locator and the selected
 * organization: id, owner, kind, organization, runtime when named, lifecycle, read capability, and a generation never
 * older than the tab's (a newer one is a fresh resolution).
 */
export function verifyStudioSharedScope(raw: unknown, locator: StudioSharedLocator, organizationId: string | null): StudioSharedAccess {
  if (!organizationId) return unavailable("wrong_org");
  // Exact runtime: the read must name the signed session's runtime, and it must be the tab's.
  if (!isScopeRead(raw)) return unavailable("not_found");
  const { runtimeId } = raw;
  if (typeof runtimeId !== "string" || toLogicalRuntimeId(runtimeId) !== toLogicalRuntimeId(locator.runtimeId)) return unavailable("not_found");
  const parsed = CollaborationScopeSchema.safeParse(raw.scope);
  if (!parsed.success) return unavailable("not_found");
  const scope = parsed.data;
  if (scope.id !== locator.scopeId || scope.ownerId !== locator.ownerId || scope.kind !== locator.kind) return unavailable("not_found");
  if (scope.organizationId !== organizationId) return unavailable("wrong_org");
  if (scope.lifecycle === "deleting" || scope.lifecycle === "deleted") return unavailable("not_found");
  if (!scope.capabilities.read) return unavailable("revoked");
  const server = BigInt(scope.authorityGeneration);
  // Never roll back to older authority than this tab has already seen.
  if (server < BigInt(locator.authorityGeneration)) return unavailable("stale");
  if (server > BigInt(Number.MAX_SAFE_INTEGER)) return unavailable("not_found");
  return { status: "ok", role: scope.role, generation: Number(server), scope };
}

function errorCode(error: unknown): string | null {
  if (error instanceof Error && error.name === "CollaborationDirectError") {
    const code = (error as Error & { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

/** Maps a failed read to a reason; the copy is the app's, never the error's message. */
export function studioSharedFailure(error: unknown): StudioSharedAccess {
  const code = errorCode(error);
  if (code === null) {
    if (!(error instanceof DOMException) && !(error instanceof TypeError)) console.warn("[studio] shared item check failed", error instanceof Error ? error.name : "UnknownError");
    return unavailable("offline");
  }
  if (code === "host_offline" || code === "unavailable") return unavailable("offline");
  if (code === "denied") return unavailable("revoked");
  if (code === "unauthenticated") return unavailable("unauthenticated");
  return unavailable("not_found");
}

/** Resolves when `promise` does; rejects with an AbortError as soon as `signal` aborts. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException("Request cancelled", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Request cancelled", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (error: unknown) => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

/**
 * The shared reauthorize both hosts use: `readScope` is the host adapter's exact scope-bound owner read. Bounded by a
 * 10 s timeout and the caller's abort; no request at all without a selected organization.
 */
export function createStudioSharedReauthorize(
  readScope: (scopeId: string, signal: AbortSignal) => Promise<unknown>,
  { timeoutMs = STUDIO_SHARED_REAUTHORIZE_TIMEOUT_MS }: { timeoutMs?: number } = {},
): StudioSharedHost["reauthorize"] {
  return async (locator, { organizationId, signal }) => {
    if (!organizationId) return unavailable("wrong_org");
    const parsed = StudioSharedLocatorSchema.safeParse(locator);
    if (!parsed.success) return unavailable("not_found");
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, timeoutMs);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    try {
      const raw = await untilAborted(readScope(parsed.data.scopeId, controller.signal), controller.signal);
      return verifyStudioSharedScope(raw, parsed.data, organizationId);
    } catch (error: unknown) {
      return studioSharedFailure(error);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  };
}
