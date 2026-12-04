import { GOOGLE_WORKSPACE_SERVICES } from "@matrix-os/contracts";
export { GOOGLE_WORKSPACE_SERVICES, isGoogleWorkspaceService, type GoogleWorkspaceService } from "@matrix-os/contracts";

const accountPrefix = "matrix_google_workspace_";

const linearAccountPrefix = "matrix_linear_";
const slackAccountPrefix = "matrix_slack_";
const discordAccountPrefix = "matrix_discord_";
const githubAccountPrefix = "matrix_github_";
const jiraAccountPrefix = "matrix_jira_";
export const WORKSPACE_OAUTH_SERVICES = [...GOOGLE_WORKSPACE_SERVICES, "linear", "slack", "github", "discord", "jira"] as const;
export type WorkspaceOAuthService = (typeof WORKSPACE_OAUTH_SERVICES)[number];
export const WORKSPACE_OAUTH_FAMILIES = ["google-workspace", "linear", "slack", "github", "discord", "jira"] as const;
export type WorkspaceOAuthFamily = (typeof WORKSPACE_OAUTH_FAMILIES)[number];

export const googleWorkspaceAccountId = (id: string) => `${accountPrefix}${id}`;
export const workspaceAccountId = (id: string, service: WorkspaceOAuthService) =>
  service === "linear" ? `${linearAccountPrefix}${id}`
    : service === "slack" ? `${slackAccountPrefix}${id}`
    : service === "github" ? `${githubAccountPrefix}${id}`
    : service === "discord" ? `${discordAccountPrefix}${id}`
    : service === "jira" ? `${jiraAccountPrefix}${id}` : googleWorkspaceAccountId(id);
export const isWorkspaceAccountId = (id: string) => id.startsWith(accountPrefix) || id.startsWith(linearAccountPrefix) || id.startsWith(slackAccountPrefix) || id.startsWith(githubAccountPrefix)
  || id.startsWith(discordAccountPrefix) || id.startsWith(jiraAccountPrefix);
export const workspaceOAuthFamily = (service: WorkspaceOAuthService): WorkspaceOAuthFamily =>
  service === "linear" || service === "slack" || service === "github" || service === "discord" || service === "jira" ? service : "google-workspace";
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
