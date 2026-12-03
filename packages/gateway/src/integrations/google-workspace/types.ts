import { GOOGLE_WORKSPACE_SERVICES, WORKSPACE_ACCOUNT_PREFIXES } from "@matrix-os/contracts";
export { GOOGLE_WORKSPACE_SERVICES, isGoogleWorkspaceService, isWorkspaceAccountId, type GoogleWorkspaceService } from "@matrix-os/contracts";

export const WORKSPACE_OAUTH_SERVICES = [...GOOGLE_WORKSPACE_SERVICES, "linear", "slack", "github", "discord", "jira"] as const;
export type WorkspaceOAuthService = (typeof WORKSPACE_OAUTH_SERVICES)[number];
export const WORKSPACE_OAUTH_FAMILIES = ["google-workspace", "linear", "slack", "github", "discord", "jira"] as const;
export type WorkspaceOAuthFamily = (typeof WORKSPACE_OAUTH_FAMILIES)[number];

export const workspaceOAuthFamily = (service: WorkspaceOAuthService): WorkspaceOAuthFamily =>
  service === "linear" || service === "slack" || service === "github" || service === "discord" || service === "jira" ? service : "google-workspace";
export const googleWorkspaceAccountId = (id: string) => WORKSPACE_ACCOUNT_PREFIXES["google-workspace"] + id;
export const workspaceAccountId = (id: string, service: WorkspaceOAuthService) =>
  WORKSPACE_ACCOUNT_PREFIXES[workspaceOAuthFamily(service)] + id;
export function isDirectDiscord(row: { id: string; service: string; pipedream_account_id: string }) {
  return row.service === "discord" && row.pipedream_account_id === workspaceAccountId(row.id, "discord");
}

export function isWorkspaceOAuthService(service: string): service is WorkspaceOAuthService {
  return WORKSPACE_OAUTH_SERVICES.some(id => service === id);
}

export interface GoogleWorkspaceCredential {
  accessToken: string;
  clientId?: string;
  subject?: string;
  scopes: readonly string[];
}

export interface GoogleWorkspaceActionInput {
  actionId: string;
  params?: Record<string, unknown>;
  beforeSend?: () => Promise<void>;
  signal?: AbortSignal;
}

export type GoogleWorkspaceAction = (
  credential: GoogleWorkspaceCredential,
  input: GoogleWorkspaceActionInput,
) => Promise<{ data: unknown; summary?: string }>;
