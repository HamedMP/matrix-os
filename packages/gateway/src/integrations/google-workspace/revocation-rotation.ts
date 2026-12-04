import type { WorkspaceCredentials } from "./oauth.js";

/** Retry an ambiguous save under the same revocation lease before compensating upstream. */
export async function persistRevocationRotation(
  credential: WorkspaceCredentials,
  persist: (credential: WorkspaceCredentials) => Promise<void>,
  revokeReplacement: () => Promise<unknown>,
) {
  try {
    await persist(credential);
    return;
  } catch (error: unknown) {
    console.warn("[workspace-oauth] Retrying revocation credential save", error instanceof Error ? error.name : "UnknownError");
  }
  try {
    await persist(credential);
  } catch (error: unknown) {
    await revokeReplacement();
    throw error;
  }
}
