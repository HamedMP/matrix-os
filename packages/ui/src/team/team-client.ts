/**
 * WS-11 `team.*` client namespace (spec 2789 §8).
 *
 * swarm-stub: @matrix-os/client team namespace from WS-2 (`packages/client/src/team/**`).
 * Same method names as the spec so the integrator moves this file into the
 * client package unchanged. Renderers inject a transport: the shell uses
 * same-origin fetch, Electron its authenticated platform transport.
 */
import {
  CreateEmailInvitesResultSchema,
  AcceptInviteResultSchema,
  AccessRequestListSchema,
  AccessRequestSchema,
  AppViewerSchema,
  CollaborativeAppDirectoryResponseSchema,
  SharedWithMePageSchema,
  ShareLinkDefaultsSchema,
  CreateInviteLinkResultSchema,
  FdeCustomerListSchema,
  FleetBatchSchema,
  FleetQuoteSchema,
  FleetTemplateListSchema,
  FleetTemplateSchema,
  FleetViewSchema,
  HandoverPreviewSchema,
  HandoverSchema,
  InviteLandingSchema,
  JoinRequestNewResultSchema,
  JoinRequestPageSchema,
  OrganizationGroupListSchema,
  OrganizationGroupSchema,
  OrganizationInviteListSchema,
  OrganizationInviteSchema,
  OrganizationPayerSchema,
  OrgUsageSchema,
  RevokeInviteResultSchema,
  TeamRosterPageSchema,
  type AcceptInviteResult,
  type AccessDecisionInput,
  type AccessRequest,
  type AppViewer,
  type CreateInviteLinkInput,
  type InviteLanding,
  type InviteRedemptionDecisionInput,
  type JoinRequestPage,
  type SharedWithMeInput,
  type SharedWithMePage,
  type ShareLinkDefaults,
  type CreateInviteLinkResult,
  type FdeEngagement,
  type FleetBatch,
  type FleetQuote,
  type FleetQuoteInput,
  type FleetTemplate,
  type FleetTemplateBody,
  type FleetView,
  type Handover,
  type HandoverInput,
  type HandoverPreview,
  type OrganizationGroup,
  type OrganizationInvite,
  type OrganizationManagementRole,
  type OrganizationPayer,
  type OrgUsage,
  type PayerChangeInput,
  type PayerDecisionInput,
  type TeamRosterPage,
} from "@matrix-os/contracts";
import type { z } from "zod/v4";

export type TeamTransportMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface TeamTransportResponse {
  status: number;
  body: unknown;
}

export type TeamTransport = (method: TeamTransportMethod, path: string, body?: unknown) => Promise<TeamTransportResponse>;

/** Client-side failure kinds. Server text is never shown; each kind maps to fixed copy. */
export type TeamClientErrorKind = "unavailable" | "not_found" | "forbidden" | "conflict" | "invalid" | "unauthenticated" | "failed";

/** Server messages a client may show verbatim. Anything else falls back to fixed copy by kind. */
export const TEAM_SAFE_SERVER_MESSAGES: ReadonlySet<string> = new Set([
  "Already invited",
  "Already a member",
  "At the 2,000-member limit",
  "Too many pending invites. Revoke some first.",
  "This organization has the maximum number of teams",
  "A team with that name already exists",
  "Changed elsewhere",
  "Team not found",
  "Invite not found",
  "Invite a customer admin first",
  "Already the payer",
  "Billing changes aren't available yet",
  "Billing is unavailable. Try again.",
  "No FDE organization serves this customer",
  "More than one FDE organization serves this customer",
  "Sign in again to hand over",
  "Type the organization name to confirm",
  "The new owner must be an admin of this organization",
  "Move billing to the customer first",
  "A handover is already in progress",
  "Handover paused. It resumes on its own shortly.",
  "You already have access",
]);

export class TeamClientError extends Error {
  constructor(readonly kind: TeamClientErrorKind, readonly safeMessage?: string) {
    super(kind);
    this.name = "TeamClientError";
  }
}

export const TEAM_REQUEST_TIMEOUT_MS = 10_000;
/** Largest team response a client reads (a 100-member page is far below this). */
export const TEAM_RESPONSE_MAX_BYTES = 1024 * 1024;

/** Reads at most `maxBytes`, cancelling the body beyond it (repo rule: every response buffer is capped). */
async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new TeamClientError("failed");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export function teamErrorKindForStatus(status: number): TeamClientErrorKind {
  if (status === 401) return "unauthenticated";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 413 || status === 422) return "invalid";
  if (status === 503) return "unavailable";
  return "failed";
}

/** Same-origin fetch transport with the platform session cookie and a 10 s timeout. */
export function createFetchTeamTransport(options: {
  /** The platform origin, or a getter when it can change after sign-in (Electron). */
  baseUrl: string | (() => string);
  fetchImpl?: typeof fetch;
  headers?: () => Promise<Record<string, string>> | Record<string, string>;
}): TeamTransport {
  return async (method, path, body) => {
    const url = new URL(path, typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl);
    const headers: Record<string, string> = { Accept: "application/json", ...(await options.headers?.()) };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await (options.fetchImpl ?? fetch)(url.href, {
      method,
      headers,
      credentials: "same-origin",
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TEAM_REQUEST_TIMEOUT_MS),
    });
    let parsed: unknown = null;
    const text = await readBoundedText(response, TEAM_RESPONSE_MAX_BYTES);
    if (text) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error;
        parsed = null;
      }
    }
    return { status: response.status, body: parsed };
  };
}

async function call(transport: TeamTransport, method: TeamTransportMethod, path: string, body?: unknown): Promise<unknown> {
  let response: TeamTransportResponse;
  try {
    response = await transport(method, path, body);
  } catch (error: unknown) {
    console.warn("[team] request failed", error instanceof Error ? error.name : "UnknownError");
    throw new TeamClientError("failed");
  }
  if (response.status < 200 || response.status >= 300) {
    const message = (response.body as { error?: unknown } | null)?.error;
    const safe = typeof message === "string" && TEAM_SAFE_SERVER_MESSAGES.has(message) ? message : undefined;
    throw new TeamClientError(teamErrorKindForStatus(response.status), safe);
  }
  return response.body;
}

export interface TeamClient {
  members: {
    list(input: { organizationId: string; cursor?: string; limit?: number }): Promise<TeamRosterPage>;
  };
  usage: {
    /** Members' Matrix AI spend for one month (`usage.orgRoi`, admins only); the current month when omitted. */
    orgRoi(organizationId: string, month?: string): Promise<OrgUsage>;
  };
  groups: {
    list(organizationId: string): Promise<OrganizationGroup[]>;
    create(organizationId: string, name: string): Promise<OrganizationGroup>;
    rename(organizationId: string, groupId: string, name: string, revision: number): Promise<void>;
    remove(organizationId: string, groupId: string): Promise<void>;
    addMember(organizationId: string, groupId: string, actorId: string): Promise<void>;
    removeMember(organizationId: string, groupId: string, actorId: string): Promise<void>;
  };
  invites: {
    list(organizationId: string): Promise<OrganizationInvite[]>;
    create(organizationId: string, input: { emailAddresses: string[]; role: OrganizationManagementRole; groupIds: string[]; kind?: "email" | "fde" }): Promise<OrganizationInvite[]>;
    createLink(organizationId: string, input: Partial<CreateInviteLinkInput>): Promise<CreateInviteLinkResult>;
    revoke(organizationId: string, inviteId: string): Promise<{ revision: number }>;
    undoRevoke(organizationId: string, inviteId: string, revision: number): Promise<OrganizationInvite>;
    resend(organizationId: string, inviteId: string): Promise<OrganizationInvite>;
    /** People waiting on approval links (admins). Each entry carries the revision its decision must send. */
    joinRequests(organizationId: string, input?: { cursor?: string; limit?: number }): Promise<JoinRequestPage>;
    /** Applies only at the revision the join-request queue returned; a stale one is a conflict. */
    decide(organizationId: string, inviteId: string, input: InviteRedemptionDecisionInput): Promise<AcceptInviteResult>;
  };
  apps: {
    viewer(appRef: string): Promise<AppViewer>;
    accessRequests: {
      create(appRef: string, input: { level?: AccessRequest["requestedLevel"]; message?: string }): Promise<AccessRequest>;
      list(appRef: string): Promise<AccessRequest[]>;
      /** Pending requests on the caller's own apps, optionally for one app id. */
      listMine(appId?: string): Promise<AccessRequest[]>;
      /**
       * An approval confirms the app is shared with the whole organization (`confirmOrgWide`). It
       * may answer `approving`: nobody has access until the owner's org share is on.
       */
      decide(requestId: string, input: AccessDecisionInput): Promise<AccessRequest>;
    };
  };
  sharing: {
    /** Items others shared with the caller (creator-hosted apps today; documents when WS-10 sources land). */
    sharedWithMe(input?: SharedWithMeInput): Promise<SharedWithMePage>;
    /** Defaults for new share links (Settings › Shared links). */
    defaults: {
      get(): Promise<ShareLinkDefaults>;
      update(input: ShareLinkDefaults): Promise<ShareLinkDefaults>;
    };
  };
  fde: {
    /** Customer orgs the caller serves as an FDE (switcher "Customers · as FDE"). */
    customers(): Promise<FdeEngagement[]>;
  };
  fleet: {
    templates: {
      list(ownerOrganizationId: string): Promise<FleetTemplate[]>;
      create(ownerOrganizationId: string, input: { name: string; body: FleetTemplateBody }): Promise<FleetTemplate>;
    };
    quote(organizationId: string, input: FleetQuoteInput): Promise<FleetQuote>;
    provision(organizationId: string, input: { quoteId: string; digest: string; idempotencyKey: string }): Promise<FleetBatch>;
    batch(organizationId: string, batchId: string): Promise<FleetBatch>;
    view(organizationId: string, cursor?: string): Promise<FleetView>;
    payer: {
      get(organizationId: string): Promise<OrganizationPayer>;
      /** An FDE's change waits for a customer admin; a customer admin's applies now. */
      requestChange(organizationId: string, input: PayerChangeInput): Promise<OrganizationPayer>;
      decide(organizationId: string, input: PayerDecisionInput): Promise<OrganizationPayer>;
    };
    handover: {
      preview(organizationId: string): Promise<HandoverPreview>;
      /** Starts a handover, or resumes the one already started with this idempotency key. */
      start(organizationId: string, input: HandoverInput): Promise<Handover>;
    };
  };
  join: {
    landing(code: string): Promise<InviteLanding>;
    accept(code: string): Promise<AcceptInviteResult>;
    requestNew(code: string, email: string): Promise<void>;
  };
}

function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new TeamClientError("failed");
  return result.data;
}


export function createTeamClient(transport: TeamTransport): TeamClient {
  return {
    members: {
      async list({ organizationId, cursor, limit }) {
        const query = new URLSearchParams();
        if (cursor) query.set("cursor", cursor);
        if (limit) query.set("limit", String(limit));
        const suffix = query.size > 0 ? `?${query.toString()}` : "";
        const body = await call(transport, "GET", `/api/organizations/${encodeURIComponent(organizationId)}/team${suffix}`);
        return parsed(TeamRosterPageSchema, body);
      },
    },
    usage: {
      orgRoi: async (organizationId, month) => parsed(OrgUsageSchema, await call(transport, "GET",
        `/api/organizations/${encodeURIComponent(organizationId)}/usage${month ? `?month=${encodeURIComponent(month)}` : ""}`)),
    },
    groups: {
      list: async (organizationId) => parsed(OrganizationGroupListSchema, await call(transport, "GET", `${orgPath(organizationId)}/groups`)).groups,
      create: async (organizationId, name) => parsed(OrganizationGroupSchema, await call(transport, "POST", `${orgPath(organizationId)}/groups`, { name })),
      rename: async (organizationId, groupId, name, revision) => {
        await call(transport, "PATCH", `${orgPath(organizationId)}/groups/${encodeURIComponent(groupId)}`, { name, revision });
      },
      remove: async (organizationId, groupId) => {
        await call(transport, "DELETE", `${orgPath(organizationId)}/groups/${encodeURIComponent(groupId)}`);
      },
      addMember: async (organizationId, groupId, actorId) => {
        await call(transport, "PUT", `${orgPath(organizationId)}/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(actorId)}`);
      },
      removeMember: async (organizationId, groupId, actorId) => {
        await call(transport, "DELETE", `${orgPath(organizationId)}/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(actorId)}`);
      },
    },
    invites: {
      list: async (organizationId) => parsed(OrganizationInviteListSchema, await call(transport, "GET", `${orgPath(organizationId)}/invites`)).invites,
      create: async (organizationId, input) => parsed(CreateEmailInvitesResultSchema, await call(transport, "POST", `${orgPath(organizationId)}/invites`, input)).invites,
      createLink: async (organizationId, input) => parsed(CreateInviteLinkResultSchema, await call(transport, "POST", `${orgPath(organizationId)}/invite-links`, input)),
      revoke: async (organizationId, inviteId) => parsed(RevokeInviteResultSchema, await call(transport, "DELETE", `${orgPath(organizationId)}/invites/${encodeURIComponent(inviteId)}`)),
      undoRevoke: async (organizationId, inviteId, revision) => parsed(OrganizationInviteSchema, await call(transport, "POST", `${orgPath(organizationId)}/invites/${encodeURIComponent(inviteId)}/undo-revoke`, { revision })),
      resend: async (organizationId, inviteId) => parsed(OrganizationInviteSchema, await call(transport, "POST", `${orgPath(organizationId)}/invites/${encodeURIComponent(inviteId)}/resend`, {})),
      async joinRequests(organizationId, input = {}) {
        const query = new URLSearchParams();
        if (input.cursor) query.set("cursor", input.cursor);
        if (input.limit) query.set("limit", String(input.limit));
        const suffix = query.size > 0 ? `?${query.toString()}` : "";
        return parsed(JoinRequestPageSchema, await call(transport, "GET", `${orgPath(organizationId)}/join-requests${suffix}`));
      },
      decide: async (organizationId, inviteId, input) => parsed(AcceptInviteResultSchema, await call(transport, "POST", `${orgPath(organizationId)}/invites/${encodeURIComponent(inviteId)}/decide`,
        { actorId: input.actorId, decision: input.decision, revision: input.revision })),
    },
    apps: {
      viewer: async (appRef) => parsed(AppViewerSchema, await call(transport, "GET", `/api/team/apps/${encodeURIComponent(appRef)}/viewer`)),
      accessRequests: {
        create: async (appRef, input) => parsed(AccessRequestSchema, await call(transport, "POST", `/api/team/apps/${encodeURIComponent(appRef)}/access-requests`, input)),
        list: async (appRef) => parsed(AccessRequestListSchema, await call(transport, "GET", `/api/team/apps/${encodeURIComponent(appRef)}/access-requests`)).requests,
        listMine: async (appId) => parsed(AccessRequestListSchema, await call(transport, "GET", `/api/team/access-requests${appId ? `?appId=${encodeURIComponent(appId)}` : ""}`)).requests,
        decide: async (requestId, input) => parsed(AccessRequestSchema, await call(transport, "POST", `/api/team/access-requests/${encodeURIComponent(requestId)}/decide`,
          input.decision === "approve"
            ? { decision: input.decision, revision: input.revision, confirmOrgWide: input.confirmOrgWide }
            : { decision: input.decision, revision: input.revision })),
      },
    },
    sharing: {
      defaults: {
        get: async () => parsed(ShareLinkDefaultsSchema, await call(transport, "GET", "/api/share-links/defaults")),
        update: async (input) => parsed(ShareLinkDefaultsSchema, await call(transport, "PUT", "/api/share-links/defaults", input)),
      },
      async sharedWithMe(input = {}) {
        // Only apps are shared through this read today; asking for documents alone is an empty page, never an error.
        if (input.kinds && !input.kinds.includes("app")) return { items: [] };
        const query = new URLSearchParams({ fields: "display" });
        if (input.cursor) query.set("cursor", input.cursor);
        if (input.limit) query.set("limit", String(input.limit));
        const page = parsed(CollaborativeAppDirectoryResponseSchema, await call(transport, "GET", `/api/collaboration/shared-apps?${query.toString()}`));
        return parsed(SharedWithMePageSchema, {
          items: page.items.map((item) => ({
            kind: "app",
            id: item.scopeId,
            title: item.name ?? item.appId,
            sharedBy: item.owner.displayName,
            organizationId: item.organizationId,
            ...(item.iconUrl ? { iconUrl: item.iconUrl } : {}),
            openPath: `/shared/app/${item.scopeId}`,
          })),
          ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        });
      },
    },
    fleet: {
      templates: {
        list: async (ownerOrganizationId) => parsed(FleetTemplateListSchema, await call(transport, "GET", `${orgPath(ownerOrganizationId)}/fleet/templates`)).templates,
        create: async (ownerOrganizationId, input) => parsed(FleetTemplateSchema, await call(transport, "POST", `${orgPath(ownerOrganizationId)}/fleet/templates`, input)),
      },
      quote: async (organizationId, input) => parsed(FleetQuoteSchema, await call(transport, "POST", `${orgPath(organizationId)}/fleet/quotes`, input)),
      provision: async (organizationId, input) => parsed(FleetBatchSchema, await call(transport, "POST", `${orgPath(organizationId)}/fleet/batches`, input)),
      view: async (organizationId, cursor) => parsed(FleetViewSchema, await call(transport, "GET", `${orgPath(organizationId)}/fleet${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`)),
      batch: async (organizationId, batchId) => parsed(FleetBatchSchema, await call(transport, "GET", `${orgPath(organizationId)}/fleet/batches/${encodeURIComponent(batchId)}`)),
      payer: {
        get: async (organizationId) => parsed(OrganizationPayerSchema, await call(transport, "GET", `${orgPath(organizationId)}/payer`)),
        requestChange: async (organizationId, input) => parsed(OrganizationPayerSchema, await call(transport, "POST", `${orgPath(organizationId)}/payer`, input)),
        decide: async (organizationId, input) => parsed(OrganizationPayerSchema, await call(transport, "POST", `${orgPath(organizationId)}/payer/decide`, input)),
      },
      handover: {
        preview: async (organizationId) => parsed(HandoverPreviewSchema, await call(transport, "GET", `${orgPath(organizationId)}/handover`)),
        start: async (organizationId, input) => parsed(HandoverSchema, await call(transport, "POST", `${orgPath(organizationId)}/handover`, input)),
      },
    },
    fde: {
      customers: async () => parsed(FdeCustomerListSchema, await call(transport, "GET", "/api/fde/customers")).customers,
    },
    join: {
      // The code travels in the body only, never in an API path (spec 2789 §9).
      landing: async (code) => parsed(InviteLandingSchema, await call(transport, "POST", "/api/join/landing", { code })),
      accept: async (code) => parsed(AcceptInviteResultSchema, await call(transport, "POST", "/api/join/accept", { code })),
      requestNew: async (code, email) => {
        parsed(JoinRequestNewResultSchema, await call(transport, "POST", "/api/join/request", { code, email }));
      },
    },
  };
}

function orgPath(organizationId: string): string {
  return `/api/organizations/${encodeURIComponent(organizationId)}`;
}
