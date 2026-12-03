import { workspaceAccountId } from "@matrix-os/contracts";
export {
  GOOGLE_WORKSPACE_SERVICES, WORKSPACE_OAUTH_SERVICES, WORKSPACE_OAUTH_FAMILIES,
  isGoogleWorkspaceService, isWorkspaceOAuthService, isWorkspaceAccountId, workspaceAccountId, workspaceOAuthFamily,
  type GoogleWorkspaceService, type WorkspaceOAuthService, type WorkspaceOAuthFamily,
} from "@matrix-os/contracts";

export const googleWorkspaceAccountId = (id: string) => workspaceAccountId(id, "google_drive");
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
