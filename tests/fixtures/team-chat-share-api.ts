import { vi } from "vitest";

/**
 * A fake owner-side collaboration transport for Chat's team Share… (ENG-767): the L1 Chat preflight and create, the
 * capability grant route, the selected organization's members, and an existing shared project scope. Answers use
 * the real contract shapes; any other request fails the test.
 */
export const TEAM_SHARE_RUNTIME_ID = "vps:10000000-0000-4000-8000-000000000001";
export const TEAM_SHARE_SCOPE_ID = "20000000-0000-4000-8000-000000000001";
export const TEAM_SHARE_PROJECT_SCOPE_ID = "20000000-0000-4000-8000-000000000002";
export const TEAM_SHARE_TOKEN = "t".repeat(64);
export const TEAM_SHARE_SCOPES = `/api/collaboration/runtimes/${encodeURIComponent(TEAM_SHARE_RUNTIME_ID)}/scopes`;
export const TEAM_SHARE_GRANTS = `/api/collaboration/scopes/${TEAM_SHARE_SCOPE_ID}/grants`;

export function teamShareChatScope(revision = "1") {
  return {
    id: TEAM_SHARE_SCOPE_ID, ownerId: "user_owner", organizationId: "org_team", kind: "chat", resourceId: "chat_one",
    membershipMode: "direct", lifecycle: "shared", revision, authEpoch: "1", authorityGeneration: "1", role: "owner",
    capabilities: { read: true, discuss: true, manageMembers: true, requestAi: true },
  };
}

function member(actorId: string, displayName: string) {
  return { actorId, displayName, role: "org:member", joinedAt: "2026-12-01T00:00:00.000Z" };
}

export function teamShareCollaborationApi(options: {
  preflight?: () => Promise<unknown>;
  create?: () => Promise<unknown>;
  organizations?: unknown;
} = {}) {
  let revision = 1;
  const post = vi.fn(async (path: string, body: { kind?: string } & Record<string, unknown>) => {
    if (path === `${TEAM_SHARE_SCOPES}/preflight` && body.kind === "chat") {
      return options.preflight ? options.preflight() : { eligible: true, resourceRevision: "7", confirmationToken: TEAM_SHARE_TOKEN };
    }
    if (path === `${TEAM_SHARE_SCOPES}/preflight` && body.kind === "project") {
      return { eligible: true, resourceRevision: "2", confirmationToken: TEAM_SHARE_TOKEN, existingScopeId: TEAM_SHARE_PROJECT_SCOPE_ID, existingLifecycle: "shared" };
    }
    if (path === TEAM_SHARE_SCOPES) return options.create ? options.create() : teamShareChatScope(String(revision));
    if (path === TEAM_SHARE_GRANTS) {
      revision += 1;
      return {
        id: `3000000${revision}-0000-4000-8000-000000000001`, scopeId: TEAM_SHARE_SCOPE_ID, organizationId: "org_team",
        audience: body.audience, preset: body.preset, state: "pending", policyVersion: "presets-v1", revision: "1",
        createdAt: "2026-12-10T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z",
      };
    }
    throw new Error(`Unexpected POST ${path}`);
  });
  const get = vi.fn(async (path: string) => {
    if (path === "/api/organizations") return options.organizations ?? { complete: true, organizations: [{ organizationId: "org_team", name: "Matrix Team" }] };
    if (path === "/api/organizations/org_team/members") {
      return { members: [member("user_owner", "Me"), member("user_ana", "Ana"), member("user_bo", "Bo")] };
    }
    if (path === TEAM_SHARE_GRANTS) return [];
    if (path === `/api/collaboration/scopes/${TEAM_SHARE_SCOPE_ID}`) return teamShareChatScope(String(revision));
    if (path === `/api/collaboration/scopes/${TEAM_SHARE_PROJECT_SCOPE_ID}`) {
      return { ...teamShareChatScope(), id: TEAM_SHARE_PROJECT_SCOPE_ID, kind: "project", resourceId: "proj_matrix" };
    }
    throw new Error(`Unexpected GET ${path}`);
  });
  return { baseUrl: "https://app.matrix-os.com", get, post, patch: vi.fn(), delete: vi.fn(), direct: { close: vi.fn() } };
}

/** The writes after the preflight: the scope create, then the grants, in order. */
export function teamShareWrites(api: ReturnType<typeof teamShareCollaborationApi>) {
  return api.post.mock.calls.filter(([path]) => !path.endsWith("/preflight"));
}

/** A PostHog flag source that reports `team-chat-shares` as given. */
export function teamShareFlags(enabled: boolean) {
  const subscribe = vi.fn((key: string, listener: (value: boolean | undefined) => void) => {
    listener(key === "team-chat-shares" ? enabled : false);
    return () => undefined;
  });
  return { subscribe };
}

/** Today's snapshot Share transport (the owner gateway's `/api/chats/:id/shares` routes). */
export const SNAPSHOT_PREVIEW = { title: "Release notes", revision: 1, fingerprint: "a".repeat(64), messages: [{ role: "user", text: "Hello" }] };
