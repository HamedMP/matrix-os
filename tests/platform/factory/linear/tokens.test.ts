import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { LinearApiError, type LinearAgentApi } from "../../../../packages/platform/src/factory/linear/api.js";
import type { FactoryLinearRepository, LinearInstallationRow } from "../../../../packages/platform/src/factory/linear/repository.js";
import { openSecret, sealSecret } from "../../../../packages/platform/src/factory/linear/secret-box.js";
import { createLinearTokenSource, linearTokenContext } from "../../../../packages/platform/src/factory/linear/tokens.js";
import { ORG } from "./fixtures.js";

const KEY = randomBytes(32).toString("base64");
const NOW = new Date("2026-12-01T12:00:00Z");
const access = (value: string) => sealSecret(value, KEY, linearTokenContext(ORG, "access"));
const refresh = (value: string) => sealSecret(value, KEY, linearTokenContext(ORG, "refresh"));

/**
 * One Linear workspace whose refresh tokens rotate: Linear accepts only the
 * refresh token it issued last, as a rotating OAuth server does.
 */
function workspace() {
  let generation = 1;
  let row: LinearInstallationRow = {
    organization_id: ORG, owner_id: "user_owner", installed_by: "user_owner", app_user_id: "app-user", owner_linear_user_id: null,
    organization_name: "Finna", encrypted_access_token: access("access-1"), encrypted_refresh_token: refresh("refresh-1"),
    // Expiring within the refresh margin.
    access_expires_at: new Date(NOW.getTime() + 60_000), state: "active", updated_at: NOW,
  } as LinearInstallationRow;
  const repository = {
    getInstallation: vi.fn(async () => row),
    replaceTokens: vi.fn(async (_org: string, previous: string, next: { access: string; refresh: string | null; expiresAt: Date | null }) => {
      if (row.encrypted_access_token !== previous) return false;
      row = { ...row, encrypted_access_token: next.access, encrypted_refresh_token: next.refresh, access_expires_at: next.expiresAt };
      return true;
    }),
  };
  let beforeAnswer: (() => Promise<void>) | null = null;
  const api = {
    refresh: vi.fn(async ({ refreshToken }: { refreshToken: string }) => {
      const hook = beforeAnswer;
      beforeAnswer = null;
      if (hook) await hook();
      if (refreshToken !== `refresh-${generation}`) throw new LinearApiError("unauthorized");
      generation += 1;
      return { accessToken: `access-${generation}`, refreshToken: `refresh-${generation}`, expiresAt: new Date(NOW.getTime() + 3_600_000) };
    }),
  };
  const source = () => createLinearTokenSource({
    api: api as unknown as LinearAgentApi, repository: repository as unknown as FactoryLinearRepository, encryptionKey: KEY, now: () => NOW,
  });
  return {
    api, repository, source,
    snapshot: () => row,
    /** Runs `work` while the next refresh call is in flight at Linear, before Linear answers it. */
    duringNextRefresh(work: () => Promise<void>) { beforeAnswer = work; },
  };
}

describe("Linear access tokens", () => {
  it("reuses the token another call already refreshed instead of spending the rotated refresh token again", async () => {
    const linear = workspace();
    const tokens = linear.source();
    // The forwarder and the author lookup both hold the row read when the event arrived.
    const stale = linear.snapshot();
    expect(await tokens.accessToken(stale)).toBe("access-2");
    expect(await tokens.accessToken(stale)).toBe("access-2");
    expect(linear.api.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps the token another instance stored when Linear rejects a refresh that lost the rotation race", async () => {
    const linear = workspace();
    const first = linear.source();
    const second = linear.source();
    const stale = linear.snapshot();
    // The second instance's refresh reaches Linear with refresh-1 just after the first instance rotated it.
    linear.duringNextRefresh(async () => { expect(await first.accessToken(stale)).toBe("access-2"); });
    expect(await second.accessToken(stale)).toBe("access-2");
    const stored = linear.snapshot();
    expect(openSecret(stored.encrypted_access_token, KEY, linearTokenContext(ORG, "access"))).toBe("access-2");
    expect(openSecret(stored.encrypted_refresh_token!, KEY, linearTokenContext(ORG, "refresh"))).toBe("refresh-2");
  });

  it("still reports a refresh Linear rejects when no other call stored a newer token", async () => {
    const linear = workspace();
    const stale = linear.snapshot();
    // Linear revoked the grant: nothing newer will appear.
    linear.api.refresh.mockImplementationOnce(async () => { throw new LinearApiError("unauthorized"); });
    await expect(linear.source().accessToken(stale)).rejects.toMatchObject({ code: "unauthorized" });
  });
});
