const accountPrefix = "matrix_google_workspace_";
export const GOOGLE_WORKSPACE_SERVICES = ["google_drive", "google_calendar"] as const;
export type GoogleWorkspaceService = (typeof GOOGLE_WORKSPACE_SERVICES)[number];

export const googleWorkspaceAccountId = (id: string) => `${accountPrefix}${id}`;
export const isWorkspaceAccountId = (id: string) => id.startsWith(accountPrefix);
export function isGoogleWorkspaceService(service: string): service is GoogleWorkspaceService {
  return service === "google_drive" || service === "google_calendar";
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
