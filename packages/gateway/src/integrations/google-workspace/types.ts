import { WORKSPACE_ACCOUNT_PREFIXES, isGoogleWorkspaceService, type WorkspaceOAuthService } from "@matrix-os/contracts";
export { isWorkspaceAccountId, GOOGLE_WORKSPACE_SERVICES, WORKSPACE_OAUTH_SERVICES, isGoogleWorkspaceService, isWorkspaceOAuthService,
  type GoogleWorkspaceService, type WorkspaceOAuthService } from "@matrix-os/contracts";

export const WORKSPACE_OAUTH_FAMILIES = ["google-workspace", "linear", "slack", "discord", "github", "notion", "jira", "dropbox", "box", "zendesk", "asana", "intercom", "airtable", "clickup", "todoist", "hubspot", "stripe", "xero", "quickbooks", "zoom"] as const;
export type WorkspaceOAuthFamily = (typeof WORKSPACE_OAUTH_FAMILIES)[number];

export const workspaceOAuthFamily = (service: WorkspaceOAuthService): WorkspaceOAuthFamily =>
  isGoogleWorkspaceService(service) ? "google-workspace" : service === "xero_accounting_api" ? "xero" : service;
export const googleWorkspaceAccountId = (id: string) => WORKSPACE_ACCOUNT_PREFIXES["google-workspace"] + id;
export const workspaceAccountId = (id: string, service: WorkspaceOAuthService) =>
  WORKSPACE_ACCOUNT_PREFIXES[workspaceOAuthFamily(service)] + id;
export function isDirectDiscord(row: { id: string; service: string; pipedream_account_id: string }) {
  return row.service === "discord" && row.pipedream_account_id === workspaceAccountId(row.id, "discord");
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
