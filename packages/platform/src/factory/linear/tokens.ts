/**
 * Access tokens for one Linear workspace: opened from the sealed row, and
 * refreshed (single flight per workspace) when they expire within 5 minutes.
 * A refresh always starts from the stored row, not the caller's snapshot, and
 * one that loses a race to another instance keeps the winner's token.
 */
import { LinearApiError, type LinearAgentApi } from "./api.js";
import type { FactoryLinearRepository, LinearInstallationRow } from "./repository.js";
import { openSecret, sealSecret } from "./secret-box.js";

const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const MAX_INFLIGHT = 64;

export const linearTokenContext = (organizationId: string, kind: "access" | "refresh") => `factory-linear:${kind}:${organizationId}`;

export interface LinearTokenSource {
  accessToken(installation: LinearInstallationRow): Promise<string>;
}

export function createLinearTokenSource(options: {
  api: LinearAgentApi; repository: FactoryLinearRepository; encryptionKey: string; now?: () => Date;
}): LinearTokenSource {
  const now = options.now ?? (() => new Date());
  const inflight = new Map<string, Promise<string>>();

  const opened = (installation: LinearInstallationRow) =>
    openSecret(installation.encrypted_access_token, options.encryptionKey, linearTokenContext(installation.organization_id, "access"));
  const fresh = (installation: LinearInstallationRow) => {
    const expiresAt = installation.access_expires_at ? new Date(installation.access_expires_at) : null;
    return !expiresAt || expiresAt.getTime() - now().getTime() > REFRESH_MARGIN_MS;
  };

  async function refresh(snapshot: LinearInstallationRow): Promise<string> {
    const org = snapshot.organization_id;
    // Callers hold the row read when their work started; another call or instance may have
    // refreshed since, and Linear rejects the refresh token it rotated. Start from the stored row.
    const installation = await options.repository.getInstallation(org);
    if (!installation) throw new LinearApiError("unauthorized");
    if (fresh(installation)) return opened(installation);
    if (!installation.encrypted_refresh_token) throw new LinearApiError("unauthorized");
    const refreshToken = openSecret(installation.encrypted_refresh_token, options.encryptionKey, linearTokenContext(org, "refresh"));
    let next: Awaited<ReturnType<LinearAgentApi["refresh"]>>;
    try {
      next = await options.api.refresh({ refreshToken });
    } catch (error) {
      // Lost the rotation race to another instance between the read and Linear's answer: use its token.
      if (error instanceof LinearApiError && error.code === "unauthorized") {
        const current = await options.repository.getInstallation(org);
        if (current && current.encrypted_access_token !== installation.encrypted_access_token && fresh(current)) return opened(current);
      }
      throw error;
    }
    const access = sealSecret(next.accessToken, options.encryptionKey, linearTokenContext(org, "access"));
    const sealedRefresh = next.refreshToken
      ? sealSecret(next.refreshToken, options.encryptionKey, linearTokenContext(org, "refresh"))
      : installation.encrypted_refresh_token;
    const stored = await options.repository.replaceTokens(org, installation.encrypted_access_token, {
      access, refresh: sealedRefresh, expiresAt: next.expiresAt,
    });
    if (!stored) {
      const current = await options.repository.getInstallation(org);
      if (!current) throw new LinearApiError("unauthorized");
      return opened(current);
    }
    return next.accessToken;
  }

  return {
    async accessToken(installation) {
      const org = installation.organization_id;
      if (fresh(installation)) return opened(installation);
      const pending = inflight.get(org);
      if (pending) return pending;
      if (inflight.size >= MAX_INFLIGHT) throw new LinearApiError("unavailable");
      const promise = refresh(installation).finally(() => inflight.delete(org));
      inflight.set(org, promise);
      return promise;
    },
  };
}
