import { useCallback, useEffect, useRef, useState } from "react";
import type { OrganizationGroup, OrganizationManagementRole } from "@matrix-os/contracts";
import { randomUUID } from "../random-uuid.js";
import { TeamClientError, type TeamClient } from "./team-client.js";
import { INVITE_UNDO_MS, optimisticInvites, type InviteDraft, type InviteListEntry } from "./invite-model.js";

export type TeamInvitesLoad = "loading" | "ready" | "failed" | "unavailable";

const FALLBACK_COPY: Record<string, string> = {
  conflict: "Changed elsewhere · Review",
  forbidden: "Only admins can manage invites",
  unavailable: "Invites are unavailable right now",
  invalid: "Check the emails and try again",
  not_found: "That invite no longer exists",
};

/** Fixed, allowlisted copy for a failure; raw server text is never shown. */
export function inviteErrorCopy(error: unknown): string {
  if (error instanceof TeamClientError) return error.safeMessage ?? FALLBACK_COPY[error.kind] ?? "Couldn't save · Retry";
  return "Couldn't save · Retry";
}

export interface TeamInvitesController {
  load: TeamInvitesLoad;
  entries: readonly InviteListEntry[];
  groups: readonly OrganizationGroup[];
  error: string | null;
  send(draft: InviteDraft): Promise<boolean>;
  createLink(input: { role: OrganizationManagementRole; groupIds: string[]; requireApproval: boolean }): Promise<string | null>;
  revoke(inviteId: string): Promise<void>;
  undo(inviteId: string): Promise<void>;
  resend(inviteId: string): Promise<void>;
  createGroup(name: string): Promise<OrganizationGroup | null>;
  reload(): void;
  dismissError(): void;
}

export function useTeamInvites(options: { client: TeamClient; organizationId: string; now?: () => number }): TeamInvitesController {
  const { client, organizationId } = options;
  const now = options.now ?? Date.now;
  const [load, setLoad] = useState<TeamInvitesLoad>("loading");
  const [entries, setEntries] = useState<InviteListEntry[]>([]);
  const [groups, setGroups] = useState<OrganizationGroup[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const generation = useRef(0);
  /** Revision answered by each revoke; Undo waits for a revoke still in flight. */
  const revokes = useRef(new Map<string, Promise<number | null>>());

  const reload = useCallback(() => {
    const request = ++generation.current;
    Promise.all([client.invites.list(organizationId), client.groups.list(organizationId)])
      .then(([invites, nextGroups]) => {
        if (request !== generation.current) return;
        // Keep client-only rows (sending, conflicts) and session copy links over a refresh.
        setEntries((current) => {
          const local = current.filter((entry) => entry.flag === "sending" || entry.flag === "changed_elsewhere");
          const copyUrls = new Map(current.filter((entry) => entry.copyUrl).map((entry) => [entry.invite.inviteId, entry.copyUrl!]));
          return [...local, ...invites.map((invite) => ({ invite, ...(copyUrls.has(invite.inviteId) ? { copyUrl: copyUrls.get(invite.inviteId)! } : {}) }))];
        });
        setGroups(nextGroups);
        setLoad("ready");
      })
      .catch((failure: unknown) => {
        if (request !== generation.current) return;
        // Members (403) and a closed gate (503) see no invite section at all.
        setLoad(failure instanceof TeamClientError && (failure.kind === "unavailable" || failure.kind === "forbidden") ? "unavailable" : "failed");
      });
  }, [client, organizationId]);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- admin-only platform read with no server-rendered consumer; stale responses are dropped by generation.
  useEffect(() => {
    reload();
    return () => {
      generation.current += 1;
    };
  }, [reload]);

  // Re-render when an Undo window closes so the button disappears on time.
  const nextUndo = entries.reduce<number | null>((soonest, entry) => (entry.undoUntil && (soonest === null || entry.undoUntil < soonest) ? entry.undoUntil : soonest), null);
  useEffect(() => {
    if (nextUndo === null) return;
    const timer = setTimeout(() => setTick((value) => value + 1), Math.max(0, nextUndo - now()) + 20);
    return () => clearTimeout(timer);
  }, [nextUndo, now]);

  const send = useCallback(async (draft: InviteDraft) => {
    const batch = randomUUID();
    const optimistic = optimisticInvites(draft, now(), (index) => `local-${batch}-${index}`);
    const tempIds = new Set(optimistic.map((entry) => entry.invite.inviteId));
    setEntries((current) => [...optimistic, ...current]);
    try {
      const created = await client.invites.create(organizationId, { emailAddresses: draft.emails, role: draft.role, groupIds: draft.groupIds, ...(draft.kind ? { kind: draft.kind } : {}) });
      setEntries((current) => [...created.map((invite) => ({ invite })), ...current.filter((entry) => !tempIds.has(entry.invite.inviteId))]);
      return true;
    } catch (failure: unknown) {
      // Keep the user's rows visible; a conflict asks for review, anything else offers retry.
      const flag = failure instanceof TeamClientError && failure.kind === "conflict" ? "changed_elsewhere" as const : "failed" as const;
      setEntries((current) => current.map((entry) => (tempIds.has(entry.invite.inviteId) ? { ...entry, flag } : entry)));
      setError(inviteErrorCopy(failure));
      return false;
    }
  }, [client, now, organizationId]);

  const createLink = useCallback(async (input: { role: OrganizationManagementRole; groupIds: string[]; requireApproval: boolean }) => {
    try {
      const result = await client.invites.createLink(organizationId, { ...input, expiresInDays: 7 });
      setEntries((current) => [{ invite: result.invite, copyUrl: result.url }, ...current]);
      return result.url;
    } catch (failure: unknown) {
      setError(inviteErrorCopy(failure));
      return null;
    }
  }, [client, organizationId]);

  const revoke = useCallback(async (inviteId: string) => {
    let previous: InviteListEntry | undefined;
    setEntries((current) => current.map((entry) => {
      if (entry.invite.inviteId !== inviteId) return entry;
      previous = entry;
      return { ...entry, invite: { ...entry.invite, status: "revoked" }, undoUntil: now() + INVITE_UNDO_MS };
    }));
    const request = client.invites.revoke(organizationId, inviteId).then(({ revision }) => {
      setEntries((current) => current.map((entry) => (entry.invite.inviteId === inviteId ? { ...entry, invite: { ...entry.invite, revision } } : entry)));
      return revision;
    }, (failure: unknown) => {
      // The server did not revoke: show the row as it really is, with the reason.
      if (previous) setEntries((current) => current.map((entry) => (entry.invite.inviteId === inviteId ? previous! : entry)));
      setError(inviteErrorCopy(failure));
      return null;
    });
    revokes.current.set(inviteId, request);
    // Bounded like the server's pending-invite cap; the oldest finished revoke is forgotten first.
    if (revokes.current.size > 500) revokes.current.delete(revokes.current.keys().next().value!);
    await request;
  }, [client, now, organizationId]);

  const undo = useCallback(async (inviteId: string) => {
    const revision = await revokes.current.get(inviteId);
    if (revision === undefined || revision === null) return;
    try {
      const restored = await client.invites.undoRevoke(organizationId, inviteId, revision);
      revokes.current.delete(inviteId);
      setEntries((current) => current.map((entry) => (entry.invite.inviteId === inviteId ? { invite: restored } : entry)));
    } catch (failure: unknown) {
      setEntries((current) => current.map((entry) => {
        if (entry.invite.inviteId !== inviteId) return entry;
        const { undoUntil: _closed, ...rest } = entry;
        return rest;
      }));
      setError(inviteErrorCopy(failure));
    }
  }, [client, organizationId]);

  const resend = useCallback(async (inviteId: string) => {
    try {
      const fresh = await client.invites.resend(organizationId, inviteId);
      setEntries((current) => [
        { invite: fresh },
        ...current.map((entry) => (entry.invite.inviteId === inviteId ? { ...entry, invite: { ...entry.invite, status: "expired" as const } } : entry)),
      ]);
    } catch (failure: unknown) {
      setError(inviteErrorCopy(failure));
    }
  }, [client, organizationId]);

  const createGroup = useCallback(async (name: string) => {
    try {
      const group = await client.groups.create(organizationId, name);
      setGroups((current) => (current.some((entry) => entry.groupId === group.groupId) ? current : [...current, group]));
      return group;
    } catch (failure: unknown) {
      setError(inviteErrorCopy(failure));
      return null;
    }
  }, [client, organizationId]);

  return {
    load,
    entries,
    groups,
    error,
    send,
    createLink,
    revoke,
    undo,
    resend,
    createGroup,
    reload,
    dismissError: () => setError(null),
  };
}
