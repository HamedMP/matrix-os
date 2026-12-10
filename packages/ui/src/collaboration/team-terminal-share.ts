import {
  CollaborationCanonicalTerminalIncarnationSchema,
  CollaborationScopePreflightResponseSchema,
  CollaborationScopeSchema,
  TerminalRefSchema,
} from "@matrix-os/contracts";

type TeamTerminalPreparationApi = {
  get(path: string): Promise<unknown>;
  post(path: string, body?: unknown): Promise<unknown>;
  put?(path: string, body?: unknown): Promise<unknown>;
};

export class TeamShareError extends Error {
  constructor(public readonly code: "unavailable" | "not_shareable") {
    super("Team terminal sharing is unavailable");
    this.name = "TeamShareError";
  }
}

/** Prepare a scope without adding an audience. The owner chooses and grants access separately. */
export async function prepareTeamTerminal(api: TeamTerminalPreparationApi, input: {
  runtimeId: string;
  organizationId: string;
  terminalId: string;
  computerLabel: string;
  expectedTerminalIncarnation?: string;
}) {
  if (!api.put) throw new TeamShareError("unavailable");
  if (input.expectedTerminalIncarnation !== undefined
    && !CollaborationCanonicalTerminalIncarnationSchema.safeParse(input.expectedTerminalIncarnation).success) {
    throw new TeamShareError("not_shareable");
  }
  const runtime = `/api/collaboration/runtimes/${encodeURIComponent(input.runtimeId)}`;
  const preflight = CollaborationScopePreflightResponseSchema.parse(await api.post(`${runtime}/scopes/preflight`, {
    kind: "terminal", resourceId: input.terminalId, organizationId: input.organizationId,
    ...(input.expectedTerminalIncarnation ? { expectedTerminalIncarnation: input.expectedTerminalIncarnation } : {}),
  }));
  if (!preflight.eligible && !preflight.existingScopeId) throw new TeamShareError("not_shareable");
  const scope = CollaborationScopeSchema.parse(preflight.existingScopeId
    ? await api.get(`/api/collaboration/scopes/${encodeURIComponent(preflight.existingScopeId)}`)
    : await api.post(`${runtime}/scopes`, {
      kind: "terminal",
      resourceId: input.terminalId,
      organizationId: input.organizationId,
      clientRequestId: crypto.randomUUID(),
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
export async function prepareStudioTeamTerminalShare(api: TeamTerminalPreparationApi, selection: {
  resource: { kind: string; id: string; runtimeId: string; version: string };
  organizationId: string;
}, computerName: string) {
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
  });
}
