import {
  CollaborationTeamTerminalInputModeResultSchema,
  CollaborationTeamTerminalRequestControlResultSchema,
  OrganizationManagementListSchema,
  OrganizationManagementMembersPageSchema,
  TeamTerminalProjectionSchema,
  type CollaborationTeamTerminalInputMode,
  type CollaborationTeamTerminalDecideControlAction,
} from "@matrix-os/contracts";

type TeamTerminalRequest = (method: "GET" | "POST", path: string, body?: unknown) => Promise<unknown>;

/** The host supplies its possession-bound transport and the verified Team scope. */
export function createTeamTerminalRequests(scopeId: string, request: TeamTerminalRequest) {
  const path = `/api/collaboration/scopes/${encodeURIComponent(scopeId)}/terminal`;
  return {
    async read(options?: { includeControlRequests?: boolean }) {
      const query = options?.includeControlRequests ? "?control=requests" : "";
      return TeamTerminalProjectionSchema.parse(await request("GET", `${path}/team${query}`));
    },
    async setInputMode(input: { mode: CollaborationTeamTerminalInputMode; incarnation: string; clientRequestId: string }) {
      return CollaborationTeamTerminalInputModeResultSchema.parse(await request("POST", `${path}/actions`, {
        type: "input_mode", ...input,
      }));
    },
    async requestControl(input: { incarnation: string; clientRequestId: string }) {
      return CollaborationTeamTerminalRequestControlResultSchema.parse(await request("POST", `${path}/actions`, {
        type: "request_control", ...input,
      }));
    },
    async decideControlRequest(input: Omit<CollaborationTeamTerminalDecideControlAction, "type">) {
      return CollaborationTeamTerminalInputModeResultSchema.parse(await request("POST", `${path}/actions`, {
        type: "decide_control_request", ...input,
      }));
    },
  };
}

export interface TeamShareOrganizationDirectory {
  name: string;
  members: { actorId: string; displayName: string }[];
  incomplete: boolean;
}

export async function readTeamShareOrganization(api: { get(path: string): Promise<unknown> }, organizationId: string,
  actorId: string, current: () => boolean): Promise<TeamShareOrganizationDirectory | null> {
  const { organizations } = OrganizationManagementListSchema.parse(await api.get("/api/organizations"));
  if (!current()) return null;
  const org = organizations.find(({ organizationId: id }) => id === organizationId);
  if (!org) throw new Error("Organization unavailable");
  const members: TeamShareOrganizationDirectory["members"] = [];
  const path = `/api/organizations/${encodeURIComponent(organizationId)}/members`;
  let cursor: string | undefined;
  // Each response has at most 100 records. This also bounds a repeating cursor.
  for (let count = 0; count < 20; count += 1) {
    const page = OrganizationManagementMembersPageSchema.parse(await api.get(cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path));
    if (!current()) return null;
    members.push(...page.members.filter((member) => member.actorId !== actorId).map(({ actorId, displayName }) => ({ actorId, displayName })));
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return { name: org.name, members, incomplete: Boolean(cursor) };
}
