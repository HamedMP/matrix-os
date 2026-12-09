/**
 * Team platform calls (spec 2789). These routes are platform-owned REST, not `/api/v1` operations,
 * so `@matrix-os/client` has no namespace for them yet: one small fetcher with a deadline, the
 * Matrix bearer, and Zod at the boundary. Errors are typed; raw server text never reaches the UI.
 */
import { z } from "zod/v4";
import {
  CreateEmailInvitesResultSchema, CreateInviteLinkResultSchema, OrganizationGroupListSchema, OrgUsageSchema, TeamRosterPageSchema,
  type CreateEmailInvitesInput, type CreateInviteLinkInput,
} from "@matrix-os/contracts/team-org";

export type TeamApiErrorCode = "signed_out" | "forbidden" | "not_found" | "invalid" | "unavailable" | "rate_limited";

export class TeamApiError extends Error {
  constructor(readonly code: TeamApiErrorCode) {
    super(code);
    this.name = "TeamApiError";
  }
}

export interface TeamApiDeps {
  fetch: typeof fetch;
  bearer(): Promise<string>;
  /** Origin the renderer calls; "" for its own (the dev server and studio:// forward to the platform). */
  origin?: string;
  timeoutMs?: number;
}

const ORG_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The fields Team reads from `GET /api/organizations` (contracts `OrganizationManagementListSchema`,
 * which has no sub-path export; the root barrel is too heavy for the renderer).
 */
export const OrganizationListSchema = z.object({
  complete: z.boolean(),
  organizations: z.array(z.object({
    organizationId: z.string().regex(ORG_ID),
    name: z.string().trim().min(1).max(200),
    role: z.enum(["org:admin", "org:member"]),
    memberCount: z.number().int().nonnegative(),
  })).max(100),
});

function codeFor(status: number): TeamApiErrorCode {
  if (status === 401) return "signed_out";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 400 || status === 409 || status === 413 || status === 422) return "invalid";
  if (status === 429) return "rate_limited";
  return "unavailable";
}

export function createTeamApi(deps: TeamApiDeps) {
  const timeoutMs = deps.timeoutMs ?? 10_000;
  async function request<T>(path: string, schema: z.ZodType<T>, init: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<T> {
    let response: Response;
    try {
      const token = await deps.bearer();
      response = await deps.fetch(`${deps.origin ?? ""}${path}`, {
        method: init.method ?? "GET",
        headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error: unknown) {
      console.warn("[team] request failed", path.split("/").slice(0, 4).join("/"), error instanceof Error ? error.name : "UnknownError");
      throw new TeamApiError("unavailable");
    }
    if (!response.ok) throw new TeamApiError(codeFor(response.status));
    let json: unknown;
    try {
      json = await response.json();
    } catch (error: unknown) {
      console.warn("[team] response was not JSON", error instanceof Error ? error.name : "UnknownError");
      throw new TeamApiError("unavailable");
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      console.warn("[team] response did not match the contract", path.split("/").slice(0, 4).join("/"));
      throw new TeamApiError("unavailable");
    }
    return parsed.data;
  }
  const org = (organizationId: string) => {
    if (!ORG_ID.test(organizationId)) throw new TeamApiError("invalid");
    return `/api/organizations/${encodeURIComponent(organizationId)}`;
  };
  return {
    organizations: () => request("/api/organizations", OrganizationListSchema),
    roster: (organizationId: string) => request(`${org(organizationId)}/team?limit=100`, TeamRosterPageSchema),
    groups: (organizationId: string) => request(`${org(organizationId)}/groups`, OrganizationGroupListSchema),
    usage: (organizationId: string, month?: string) =>
      request(`${org(organizationId)}/usage${month && /^\d{4}-\d{2}$/.test(month) ? `?month=${month}` : ""}`, OrgUsageSchema),
    inviteByEmail: (organizationId: string, input: CreateEmailInvitesInput) =>
      request(`${org(organizationId)}/invites`, CreateEmailInvitesResultSchema, { method: "POST", body: input }),
    createInviteLink: (organizationId: string, input: Partial<CreateInviteLinkInput> = {}) =>
      request(`${org(organizationId)}/invite-links`, CreateInviteLinkResultSchema, { method: "POST", body: input }),
    /**
     * Activity "Mark all read" (spec 2782 INB-7). The gateway serves it as REST only; there is no
     * `agents.inbox.read` operation in the public API yet, so the SDK cannot call it.
     */
    markInboxRead: (upToSeq: number, device = "studio-next") =>
      request("/api/agents/inbox/read", z.object({ itemIds: z.array(z.string()).max(100) }), { method: "POST", body: { upToSeq, device } }),
  };
}

export type TeamApi = ReturnType<typeof createTeamApi>;

/** Short, safe copy for each error. */
export function teamErrorCopy(error: unknown): string {
  const code = error instanceof TeamApiError ? error.code : "unavailable";
  switch (code) {
    case "forbidden": return "Only team admins can do that.";
    case "invalid": return "Check the details and try again.";
    case "rate_limited": return "Too many tries. Wait a moment.";
    case "signed_out": return "Sign in again to see your team.";
    case "not_found": return "That team is gone.";
    default: return "Couldn't reach your team. Try again.";
  }
}
