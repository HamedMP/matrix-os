export { GOOGLE_WORKSPACE_SERVICES, isGoogleWorkspaceService, type GoogleWorkspaceService } from "@matrix-os/contracts";

const accountPrefix = "matrix_google_workspace_";

export const googleWorkspaceAccountId = (id: string) => `${accountPrefix}${id}`;
export const isWorkspaceAccountId = (id: string) => id.startsWith(accountPrefix);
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
