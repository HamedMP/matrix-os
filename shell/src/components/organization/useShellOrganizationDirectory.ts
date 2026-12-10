"use client";

import {
  OrganizationManagementInvitationsSchema,
  OrganizationManagementMembersPageSchema,
  type OrganizationManagementMember,
} from "@matrix-os/contracts";
import { useEffect, useReducer, useState } from "react";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { createShellCollaborationApi, releaseShellCollaborationApi } from "@/lib/collaboration";

type DirectoryApi = ReturnType<typeof createShellCollaborationApi>;
const READ_TIMEOUT_MS = 10_000;

async function listMembers(api: DirectoryApi, organizationId: string, signal: AbortSignal) {
  const members: OrganizationManagementMember[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
    signal.throwIfAborted();
    const path = `/api/organizations/${organizationId}/members${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = OrganizationManagementMembersPageSchema.parse(await api.get(path));
    members.push(...page.members);
    if (!page.nextCursor || cursors.has(page.nextCursor)) break;
    cursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  return members.slice(0, 2_000);
}

async function listInvitations(api: DirectoryApi, organizationId: string) {
  const value = await api.get(`/api/organizations/${organizationId}/invitations`);
  return OrganizationManagementInvitationsSchema.parse(value).invitations;
}

type ReadResult<T> = { key: string; attempt: number; state: "loaded" | "failed"; rows: T[] };

function useDirectoryRows<T>(
  organizationId: string | null, scope: string, revision: number,
  read: (api: DirectoryApi, id: string, signal: AbortSignal) => Promise<T[]>,
) {
  const origin = useBrowserOrigin();
  const key = JSON.stringify([origin, scope, organizationId]);
  const [attempt, retry] = useReducer((current: number) => current + 1, 0);
  const [result, setResult] = useState<ReadResult<T> | null>(null);
  useEffect(() => {
    if (!origin || !organizationId) return;
    const controller = new AbortController();
    const api = createShellCollaborationApi(origin);
    const fail = () => setResult({ key, attempt, state: "failed", rows: [] });
    const timer = setTimeout(() => { controller.abort(); fail(); }, READ_TIMEOUT_MS);
    void read(api, organizationId, controller.signal).then((rows) => {
      if (!controller.signal.aborted) setResult({ key, attempt, state: "loaded", rows });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[organization-management] directory unavailable", error instanceof Error ? error.name : "UnknownError");
      fail();
    }).finally(() => clearTimeout(timer));
    return () => {
      controller.abort();
      clearTimeout(timer);
      releaseShellCollaborationApi(api);
    };
  }, [attempt, key, organizationId, origin, read, revision]);
  if (result?.key === key && (result.state === "loaded" || result.attempt === attempt)) return { ...result, retry };
  return { state: "loading" as const, rows: [], retry };
}

export function useShellOrganizationDirectory(organizationId: string | null, admin: boolean, scope: string, revision: number) {
  const members = useDirectoryRows(organizationId, scope, revision, listMembers);
  const invitations = useDirectoryRows(admin ? organizationId : null, scope, revision, listInvitations);
  return { members, invitations };
}
