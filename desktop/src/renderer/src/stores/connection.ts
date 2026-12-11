import { desktopProviderIdentityKey } from "../lib/provider-settings-identity";
// Connection/auth status store. Holds NO credential — only status snapshots
// from the trusted core (FR-002).
import { create, type StateCreator } from "zustand";
import { pickDefaultOrganizationId } from "@matrix-os/ui/default-organization";
import { invoke, onEvent } from "../lib/operator";
import { createApiClient, type ApiClient } from "../lib/api";
import { clearDraftChats } from "./draft-chat";
import { closeDesktopCollaborationSessions } from "../lib/collaboration";
import { advanceRuntimeGeneration } from "./runtime-generation";
import { reconcileDesktopRuntimeChange } from "./runtime-transition";
import { clearPreloadedAppIcons } from "../features/apps/app-icons";
import { flushActiveNotesBeforeIdentityChange } from "../features/notes/notes-controller";
import { clearDesktopQueryCache } from "../lib/query-client";
import type { InvokeResponse } from "../../../shared/ipc-contract";

export type ConnectionStatus = "loading" | "signed-out" | "signed-in";
export type OrganizationMembershipStatus = "loading" | "none" | "member" | "unavailable";

interface ConnectionState {
  status: ConnectionStatus;
  handle: string | null;
  userId: string | null;
  /**
   * Active organization for collaboration sharing (S20 / T101). The trusted-core
   * auth status does not carry one, so it defaults to the member's oldest
   * organization (DesktopDefaultOrganization), can be switched in the account menu,
   * and the choice is remembered per user. Every share request sends it and the
   * platform re-checks current membership, so a client-side choice cannot widen
   * access -- it only decides which organization the share controls act in.
   */
  organizationId: string | null;
  /** Whether the platform has authoritatively resolved this user's memberships. */
  organizationStatus: OrganizationMembershipStatus;
  displayName: string | null;
  imageUrl: string | null;
  email: string | null;
  platformHost: string;
  runtimeSlot: string;
  // Trusted-core credential generation; advances on every credential
  // replacement so caches keyed on visible identity cannot cross sessions.
  authGeneration: number;
  api: ApiClient | null;
  /** Invalidates catalogs only for an accepted Settings change in this identity. */
  providerCatalogGeneration: number;
  providerCatalogAffectedInstanceIds: readonly string[] | null;
  providerCatalogForceRefresh: boolean;
  invalidateProviderCatalog: (identityKey: string, affectedInstanceIds?: readonly string[] | null, forceRefresh?: boolean) => void;
  refresh: () => Promise<void>;
  /** Chooses the organization share controls act in; null clears it. Remembered per user. */
  selectOrganization: (organizationId: string | null) => void;
  /**
   * Applies a freshly read membership listing: keeps the member's choice while the
   * listing still contains it, otherwise falls back to their oldest organization (none
   * for a user in no organization). Ignored when the listing was read for another
   * account or requested before a listing already applied, and a capped listing never
   * rules a choice out.
   */
  reconcileOrganizations: (listing: { request: number; forUserId: string; organizationIds: readonly string[]; complete: boolean }) => void;
  organizationListingFailed: (listing: { request: number; forUserId: string }) => void;
  /** Numbers a membership listing request so a slower, older response cannot undo a newer one. */
  beginOrganizationListing: () => number;
  selectRuntime: (slot: string, signal?: AbortSignal) => Promise<void>;
  signOut: () => Promise<void>;
}

function invalidateConnectionRuntime(): void {
  clearDesktopQueryCache();
  advanceRuntimeGeneration();
  clearDraftChats();
  clearPreloadedAppIcons();
}

let authRefreshRequest = 0;
let lastAppliedAuthRefresh = 0;
let authTransition = 0;

const connectionState: StateCreator<ConnectionState> = (set, get) => ({
  status: "loading",
  handle: null,
  userId: null,
  organizationId: null,
  organizationStatus: "loading",
  displayName: null,
  imageUrl: null,
  email: null,
  platformHost: "",
  runtimeSlot: "primary",
  authGeneration: 0,
  api: null,
  providerCatalogGeneration: 0,
  providerCatalogAffectedInstanceIds: null,
  providerCatalogForceRefresh: true,
  invalidateProviderCatalog: (identityKey, affectedInstanceIds = null, forceRefresh = true) => {
    if (desktopProviderIdentityKey(get()) !== identityKey) return;
    set((state) => ({ providerCatalogGeneration: state.providerCatalogGeneration + 1,
      providerCatalogAffectedInstanceIds: affectedInstanceIds?.slice(0, 512) ?? null,
      providerCatalogForceRefresh: forceRefresh }));
  },

  refresh: async () => {
    const request = ++authRefreshRequest;
    const transition = authTransition;
    let status: InvokeResponse<"auth:status">;
    try {
      status = await invoke("auth:status", {});
    } catch (error: unknown) {
      console.warn("[connection] failed to refresh auth status:", error instanceof Error ? error.message : String(error));
      // Boot still fails closed. A transport failure provides no information about a known session.
      if (transition === authTransition && get().status === "loading") {
        invalidateConnectionRuntime();
        set({ status: "signed-out", handle: null, userId: null, organizationId: null, organizationStatus: "none", displayName: null, imageUrl: null, email: null, api: null });
      }
      return;
    }

    const previous = get();
    if (transition !== authTransition || status.authGeneration < previous.authGeneration
        || (status.authGeneration === previous.authGeneration && request < lastAppliedAuthRefresh)) return;
    lastAppliedAuthRefresh = request;
    const identityChanged =
      previous.status !== (status.signedIn ? "signed-in" : "signed-out")
      || previous.handle !== (status.handle ?? null)
      || previous.userId !== (status.userId ?? null)
      || previous.platformHost !== status.platformHost
      || previous.runtimeSlot !== status.runtimeSlot
      || previous.authGeneration !== status.authGeneration;
    // Fence in-flight requests before publishing the replacement identity.
    if (identityChanged) invalidateConnectionRuntime();
    const api = status.signedIn
      ? createApiClient({
          baseUrl: status.platformHost,
          getRuntimeSlot: () => get().runtimeSlot,
          // A 401 means the session token expired/was revoked. Drop it in the
          // trusted core (which emits auth:changed → refresh → sign-in screen).
          onUnauthorized: () => {
            const current = get();
            if (transition !== authTransition || current.status !== "signed-in" || current.authGeneration !== status.authGeneration
                || current.userId !== status.userId || current.runtimeSlot !== status.runtimeSlot) return;
            void invoke("auth:session-expired", {}).catch((error: unknown) => {
              console.warn("[connection] failed to confirm session expiry:", error instanceof Error ? error.name : "UnknownError");
            });
          },
        })
      : null;
    const assertedOrganizationId = readOrganizationId(status);
    const organizationId = assertedOrganizationId ?? readSelectedOrganization(status.userId ?? null);
    set({
      status: status.signedIn ? "signed-in" : "signed-out",
      handle: status.handle ?? null,
      userId: status.userId ?? null,
      organizationId,
      organizationStatus: status.signedIn
        ? assertedOrganizationId ? "member" : identityChanged ? "loading" : previous.organizationStatus
        : "none",
      displayName: status.displayName ?? null,
      imageUrl: status.imageUrl ?? null,
      email: status.email ?? null,
      platformHost: status.platformHost,
      runtimeSlot: status.runtimeSlot,
      authGeneration: status.authGeneration,
      api,
    });
  },

  selectOrganization: (organizationId) => {
    const valid = organizationId === null || ORGANIZATION_ID.test(organizationId) ? organizationId : null;
    set({ organizationId: valid, organizationStatus: valid ? "member" : "none" });
    writeSelectedOrganization(get().userId, valid);
  },

  beginOrganizationListing: () => {
    organizationListingRequests += 1;
    return organizationListingRequests;
  },

  reconcileOrganizations: ({ request, forUserId, organizationIds, complete }) => {
    if (forUserId !== get().userId || request < lastAppliedOrganizationListing) return;
    lastAppliedOrganizationListing = request;
    const current = get().organizationId;
    if (current && organizationIds.includes(current)) {
      set({ organizationStatus: "member" });
      return;
    }
    if (current && !complete) {
      // An incomplete refresh cannot revoke membership established by an earlier
      // authoritative listing. Preserve that verified state so merely opening the
      // account menu during an upstream failure does not disable sharing. A saved
      // but never verified selection remains loading/unavailable instead.
      set((state) => ({
        organizationStatus: state.organizationStatus === "member" ? "member" : "unavailable",
      }));
      return;
    }
    const fallback = pickDefaultOrganizationId(organizationIds);
    if (fallback !== current) {
      get().selectOrganization(fallback);
      return;
    }
    set({ organizationStatus: complete ? "none" : "unavailable" });
  },

  organizationListingFailed: ({ request, forUserId }) => {
    if (forUserId !== get().userId || request < lastAppliedOrganizationListing) return;
    lastAppliedOrganizationListing = request;
    set((state) => ({
      organizationStatus: state.organizationStatus === "member" ? "member" : "unavailable",
    }));
  },

  selectRuntime: async (slot, signal) => {
    // The trusted core emits runtime:changed before the runtime:select invoke
    // resolves. If the wired listener refreshed immediately, the new slot and
    // API would become observable before reconciliation, letting surfaces load
    // the new computer under the old runtime generation only to be wiped.
    runtimeSwitchesInFlight += 1;
    let selectionStarted = false;
    const selectionId = signal ? crypto.randomUUID() : null;
    const cancel = () => {
      if (selectionId) void invoke("runtime:cancel-selection", { selectionId }).catch((error: unknown) => {
        console.warn("[connection] could not cancel computer selection:", error instanceof Error ? error.name : "UnknownError");
      });
    };
    try {
      // Finish note persistence before the trusted core replaces the credential
      // used by the currently selected runtime. A failed save leaves the user on
      // the current computer with their dirty editor state still mounted.
      await flushActiveNotesBeforeIdentityChange();
      if (signal?.aborted) return;
      selectionStarted = true;
      signal?.addEventListener("abort", cancel, { once: true });
      await invoke("runtime:select", selectionId ? { slot, selectionId } : { slot });
      // Clear previous-computer state only after the trusted core confirms the
      // switch, and before the new slot becomes observable to the UI.
      clearDesktopQueryCache();
      reconcileDesktopRuntimeChange();
      // Publish the slot only after invalidating the previous ApiClient. The
      // trusted auth snapshot below may settle on a later turn; keeping the old
      // client observable in that gap lets a newly opened action issue a write
      // while the UI already identifies itself as the replacement computer.
      authTransition += 1;
      set({ runtimeSlot: slot, api: null });
    } catch (err: unknown) {
      if (signal?.aborted) return;
      // The switch never happened: keep every surface on the still-selected
      // computer and refresh the auth snapshot so the API client stays valid.
      if (selectionStarted) await get().refresh();
      throw err;
    } finally {
      signal?.removeEventListener("abort", cancel);
      runtimeSwitchesInFlight -= 1;
    }
    // Publish the post-switch snapshot (handle, authGeneration, API) now that
    // the previous computer's state is gone.
    await get().refresh();
  },

  signOut: async () => {
    await flushActiveNotesBeforeIdentityChange();
    await invoke("auth:sign-out", {});
    authTransition += 1;
    // Signing out is a runtime identity boundary just like switching
    // computers. Advance the shared generation and synchronously remove every
    // previous-owner cache before publishing signed-out state, so an in-flight
    // request cannot repopulate the next account's desktop.
    clearDesktopQueryCache();
    reconcileDesktopRuntimeChange();
    set({ status: "signed-out", handle: null, userId: null, organizationId: null, organizationStatus: "none", displayName: null, imageUrl: null, email: null, api: null });
  },
});

export const useConnection = create<ConnectionState>()((set, get, store) => {
  const subscribe = store.subscribe;
  // Every observer, including the mounted shell, must receive the core's published state.
  store.subscribe = (listener) => subscribe((next, previous) => {
    try {
      listener(next, previous);
    } catch (error: unknown) {
      console.warn("[connection] subscriber failed:", error instanceof Error ? error.name : "UnknownError");
    }
  });
  return connectionState(set, get, store);
});

let wired = false;
let connectionEventCleanups: Array<() => void> = [];
let runtimeSwitchesInFlight = 0;

function refreshFromConnectionEvent(): void {
  void useConnection
    .getState()
    .refresh()
    .catch((err: unknown) => {
      console.warn("[connection] failed to refresh after connection event:", err instanceof Error ? err.message : String(err));
    });
}

function refreshFromRuntimeChangedEvent(): void {
  // selectRuntime reconciles and refreshes itself; refreshing here would
  // publish the new slot before the previous computer's state is cleared.
  if (runtimeSwitchesInFlight > 0) return;
  refreshFromConnectionEvent();
}

export function wireConnectionEvents(): void {
  if (wired) return;
  wired = true;
  connectionEventCleanups = [
    // S06 / T034: direct collaboration sessions end with the actor; nothing shared survives a sign-in change.
    onEvent("auth:changed", closeDesktopCollaborationSessions),
    onEvent("auth:changed", refreshFromConnectionEvent),
    onEvent("runtime:changed", refreshFromRuntimeChangedEvent),
  ];
}

export function unwireConnectionEvents(): void {
  for (const cleanup of connectionEventCleanups) {
    cleanup();
  }
  connectionEventCleanups = [];
  wired = false;
}

const ORGANIZATION_ID = /^org_[A-Za-z0-9_-]{1,124}$/;
// The sign-in loader and the account menu read memberships independently; responses can
// arrive out of order, and only the newest request applied so far may decide.
let organizationListingRequests = 0;
let lastAppliedOrganizationListing = 0;
const SELECTED_ORGANIZATION_KEY = "matrix.desktop.selectedOrganization:";

function readOrganizationId(status: unknown): string | null {
  if (!status || typeof status !== "object") return null;
  const value = Reflect.get(status, "organizationId");
  return typeof value === "string" && ORGANIZATION_ID.test(value) ? value : null;
}

// Keyed by user so one person's choice never applies to the next account signed in.
function readSelectedOrganization(userId: string | null): string | null {
  if (!userId) return null;
  try {
    const value = window.localStorage.getItem(SELECTED_ORGANIZATION_KEY + userId);
    return value && ORGANIZATION_ID.test(value) ? value : null;
  } catch (error: unknown) {
    console.warn("[connection] selected organization unreadable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

function writeSelectedOrganization(userId: string | null, organizationId: string | null): void {
  if (!userId) return;
  try {
    const key = SELECTED_ORGANIZATION_KEY + userId;
    if (organizationId) window.localStorage.setItem(key, organizationId);
    else window.localStorage.removeItem(key);
  } catch (error: unknown) {
    console.warn("[connection] selected organization not saved", error instanceof Error ? error.name : "UnknownError");
  }
}
