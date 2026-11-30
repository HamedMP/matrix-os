/**
 * Access tokens for one Linear workspace: opened from the sealed row, and
 * refreshed (single flight per workspace) when they expire within 5 minutes.
 * A refresh that loses a race to another instance keeps the winner's token.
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

  async function refresh(installation: LinearInstallationRow): Promise<string> {
    const org = installation.organization_id;
    if (!installation.encrypted_refresh_token) throw new LinearApiError("unauthorized");
    const refreshToken = openSecret(installation.encrypted_refresh_token, options.encryptionKey, linearTokenContext(org, "refresh"));
    const next = await options.api.refresh({ refreshToken });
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
      return openSecret(current.encrypted_access_token, options.encryptionKey, linearTokenContext(org, "access"));
    }
    return next.accessToken;
  }

  return {
    async accessToken(installation) {
      const org = installation.organization_id;
      const expiresAt = installation.access_expires_at ? new Date(installation.access_expires_at) : null;
      if (!expiresAt || expiresAt.getTime() - now().getTime() > REFRESH_MARGIN_MS) {
        return openSecret(installation.encrypted_access_token, options.encryptionKey, linearTokenContext(org, "access"));
      }
      const pending = inflight.get(org);
      if (pending) return pending;
      if (inflight.size >= MAX_INFLIGHT) throw new LinearApiError("unavailable");
      const promise = refresh(installation).finally(() => inflight.delete(org));
      inflight.set(org, promise);
      return promise;
    },
  };
}
