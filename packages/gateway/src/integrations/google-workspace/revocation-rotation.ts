import { GoogleWorkspaceOAuthError, type WorkspaceCredentials } from "./oauth.js";

export interface RevocationRotationCheckpoint {
  readonly pending: boolean;
  setPending(pending: boolean): Promise<void>;
  save(credential: WorkspaceCredentials): Promise<void>;
}

export class RevocationRotationRejected extends GoogleWorkspaceOAuthError {}

export async function rotateRevocationGrant(
  checkpoint: RevocationRotationCheckpoint,
  rotate: () => Promise<WorkspaceCredentials | null>,
  revokeReplacement: (credential: WorkspaceCredentials) => Promise<unknown>,
) {
  const unresolved = checkpoint.pending;
  // Mark the grant before the provider can consume its stored refresh token.
  await checkpoint.setPending(true);
  let replacement: WorkspaceCredentials | null;
  try {
    replacement = await rotate();
  } catch (error: unknown) {
    // An explicit rejection can clear this attempt, but cannot resolve an older one.
    if (!unresolved && error instanceof RevocationRotationRejected) await checkpoint.setPending(false);
    throw error;
  }
  if (!replacement) {
    // Rejection of an earlier token cannot prove the replacement was revoked.
    if (unresolved) throw new GoogleWorkspaceOAuthError("unavailable");
    await checkpoint.setPending(false);
    return null;
  }
  await persistRevocationRotation(replacement, checkpoint.save, () => revokeReplacement(replacement));
  return replacement;
}

/** Retry an ambiguous save under the same revocation lease before compensating upstream. */
async function persistRevocationRotation(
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
