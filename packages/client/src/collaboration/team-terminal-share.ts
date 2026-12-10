import {
  CollaborationCanonicalTerminalIncarnationSchema,
  CollaborationGrantSchema,
  CollaborationScopePreflightResponseSchema,
  CollaborationScopeSchema,
  TerminalRefSchema,
} from "@matrix-os/contracts";
import { z } from "zod/v4";

export interface TeamTerminalPreparationApi {
  get(path: string): Promise<unknown>;
  post(path: string, body?: unknown): Promise<unknown>;
  put?(path: string, body?: unknown): Promise<unknown>;
  patch?(path: string, body?: unknown): Promise<unknown>;
}

export class TeamShareError extends Error {
  constructor(public readonly code: "unavailable" | "not_shareable" | "partial", options?: ErrorOptions) {
    super("Team terminal sharing is unavailable", options);
    this.name = "TeamShareError";
  }
}

type TeamTerminalPreparation = {
  runtimeId: string;
  organizationId: string;
  terminalId: string;
  expectedTerminalIncarnation?: string;
};

const terminalRuntimeScopes = (runtimeId: string) => `/api/collaboration/runtimes/${encodeURIComponent(runtimeId)}/scopes`;

/** Re-check the canonical tab binding without creating a scope or writing its label. */
export async function readTeamTerminalSharePreflight(api: Pick<TeamTerminalPreparationApi, "post">, input: TeamTerminalPreparation) {
  if (input.expectedTerminalIncarnation !== undefined
    && !CollaborationCanonicalTerminalIncarnationSchema.safeParse(input.expectedTerminalIncarnation).success) {
    throw new TeamShareError("not_shareable");
  }
  return CollaborationScopePreflightResponseSchema.parse(await api.post(`${terminalRuntimeScopes(input.runtimeId)}/preflight`, {
    kind: "terminal", resourceId: input.terminalId, organizationId: input.organizationId,
    ...(input.expectedTerminalIncarnation ? { expectedTerminalIncarnation: input.expectedTerminalIncarnation } : {}),
  }));
}

/** Prepare a scope without adding an audience. The owner chooses and grants access separately. */
export async function prepareTeamTerminal(api: TeamTerminalPreparationApi, input: TeamTerminalPreparation & { computerLabel: string },
  requestId: () => string) {
  if (!api.put) throw new TeamShareError("unavailable");
  const preflight = await readTeamTerminalSharePreflight(api, input);
  if (!preflight.eligible && !preflight.existingScopeId) throw new TeamShareError("not_shareable");
  const scope = CollaborationScopeSchema.parse(preflight.existingScopeId
    ? await api.get(`/api/collaboration/scopes/${encodeURIComponent(preflight.existingScopeId)}`)
    : await api.post(terminalRuntimeScopes(input.runtimeId), {
      kind: "terminal",
      resourceId: input.terminalId,
      organizationId: input.organizationId,
      clientRequestId: requestId(),
      expectedRevision: preflight.resourceRevision,
      confirmationToken: preflight.confirmationToken,
    }));
  if (scope.kind !== "terminal" || scope.role !== "owner" || scope.resourceId !== input.terminalId
    || scope.organizationId !== input.organizationId || (preflight.existingScopeId && scope.id !== preflight.existingScopeId)) {
    throw new TeamShareError("not_shareable");
  }
  await api.put(`/api/collaboration/scopes/${encodeURIComponent(scope.id)}/terminal/team/label`, {
    computerLabel: input.computerLabel.trim().slice(0, 64),
  });
  return scope;
}

/** Accepts the terminal resource and organization captured by TeamSharePicker. */
export interface TeamTerminalShareResource {
  resource: { kind: string; id: string; runtimeId: string; version: string };
  organizationId: string;
}

export interface TeamTerminalShareSelection extends TeamTerminalShareResource {
  role: "viewer" | "editor";
  audience: { kind: "organization" } | { kind: "people"; actorIds: string[] };
}

export async function prepareStudioTeamTerminalShare(api: TeamTerminalPreparationApi, selection: TeamTerminalShareResource,
  computerName: string, requestId: () => string) {
  const { resource, organizationId } = selection;
  const [workspaceId, tabId, extra] = resource.id.split(":");
  if (resource.kind !== "terminal" || extra !== undefined || !TerminalRefSchema.safeParse({ workspaceId, tabId }).success) {
    throw new TeamShareError("not_shareable");
  }
  return prepareTeamTerminal(api, {
    runtimeId: resource.runtimeId,
    organizationId,
    terminalId: resource.id,
    computerLabel: computerName,
    expectedTerminalIncarnation: resource.version,
  }, requestId);
}

const ActiveGrants = z.array(CollaborationGrantSchema).max(100)
  .transform((grants) => grants.filter(({ state }) => state === "pending" || state === "active"));
const ContributorTypingEnabled = z.object({ contributorControl: z.literal(true) });

/** Commits the picker's explicit audience on the owner scope prepared from its captured tab version. */
export async function publishStudioTeamTerminalShare(api: TeamTerminalPreparationApi, selection: TeamTerminalShareSelection,
  computerName: string, requestId: () => string): Promise<void> {
  if (!api.patch) throw new TeamShareError("unavailable");
  const audience = selection.audience.kind === "organization" ? [{ kind: "organization" as const }]
    : [...new Set(selection.audience.actorIds)].map((actorId) => ({ kind: "member" as const, actorId }));
  if (audience.length < 1 || audience.length > 32) throw new TeamShareError("not_shareable");
  const scope = await prepareStudioTeamTerminalShare(api, selection, computerName, requestId);
  const base = `/api/collaboration/scopes/${encodeURIComponent(scope.id)}`;
  const preset = selection.role === "editor" ? "contributor" : "viewer";
  const grants = ActiveGrants.parse(await api.get(`${base}/grants`));

  let accessMayBeSaved = false;
  try {
    for (const recipient of audience) {
      const previous = grants.find(({ audience: bound }) => bound.kind === "organization"
        ? recipient.kind === "organization" : recipient.kind === "member" && bound.actorId === recipient.actorId);
      if (previous?.preset === preset) {
        accessMayBeSaved = true;
        continue;
      }
      // Each grant changes the scope revision. Read it again before the next write.
      const current = CollaborationScopeSchema.parse(await api.get(base));
      if (current.id !== scope.id || current.kind !== "terminal" || current.role !== "owner" || current.lifecycle !== "shared"
        || current.resourceId !== scope.resourceId || current.organizationId !== scope.organizationId) throw new TeamShareError("not_shareable");
      const revision = { clientRequestId: requestId(), expectedRevision: current.revision };
      accessMayBeSaved = true;
      const written = CollaborationGrantSchema.parse(previous
        ? await api.patch(`${base}/grants/${encodeURIComponent(previous.id)}`, { ...revision, expectedGrantRevision: previous.revision, preset })
        : await api.post(`${base}/grants`, { ...revision, audience: recipient, preset }));
      if (written.scopeId !== scope.id || written.organizationId !== scope.organizationId || written.preset !== preset
        || (written.state !== "pending" && written.state !== "active")
        || written.audience.kind !== recipient.kind
        || (written.audience.kind === "member" && recipient.kind === "member" && written.audience.actorId !== recipient.actorId)) {
        throw new TeamShareError("not_shareable");
      }
    }
    // Viewing is a grant change only. An explicit editor confirmation opts the scope into input.
    if (preset === "contributor") {
      ContributorTypingEnabled.parse(await api.patch(`${base}/terminal`, { contributorControl: true }));
    }
  } catch (error: unknown) {
    // A previous write may have committed even if the request lost its response.
    if (accessMayBeSaved) throw new TeamShareError("partial", { cause: error });
    throw error;
  }
}
