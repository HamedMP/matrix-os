import { GOOGLE_WORKSPACE_SERVICES } from "@matrix-os/contracts";
export { GOOGLE_WORKSPACE_SERVICES, isGoogleWorkspaceService, type GoogleWorkspaceService } from "@matrix-os/contracts";

const accountPrefix = "matrix_google_workspace_";

const linearAccountPrefix = "matrix_linear_";
export const WORKSPACE_OAUTH_SERVICES = [...GOOGLE_WORKSPACE_SERVICES, "linear"] as const;
export type WorkspaceOAuthService = (typeof WORKSPACE_OAUTH_SERVICES)[number];
export type WorkspaceOAuthFamily = "google-workspace" | "linear";

export const googleWorkspaceAccountId = (id: string) => `${accountPrefix}${id}`;
export const workspaceAccountId = (id: string, service: WorkspaceOAuthService) =>
  service === "linear" ? `${linearAccountPrefix}${id}` : googleWorkspaceAccountId(id);
export const isWorkspaceAccountId = (id: string) => id.startsWith(accountPrefix) || id.startsWith(linearAccountPrefix);
export const workspaceOAuthFamily = (service: WorkspaceOAuthService): WorkspaceOAuthFamily =>
  service === "linear" ? "linear" : "google-workspace";
export function isWorkspaceOAuthService(service: string): service is WorkspaceOAuthService {
  return WORKSPACE_OAUTH_SERVICES.some(id => service === id);
}

export interface GoogleWorkspaceCredential {
  accessToken: string;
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
