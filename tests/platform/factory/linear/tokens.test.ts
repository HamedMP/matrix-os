import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { LinearApiError, type LinearAgentApi } from "../../../../packages/platform/src/factory/linear/api.js";
import type { FactoryLinearRepository, LinearInstallationRow } from "../../../../packages/platform/src/factory/linear/repository.js";
import { sealSecret } from "../../../../packages/platform/src/factory/linear/secret-box.js";
import { createLinearTokenSource, linearTokenContext } from "../../../../packages/platform/src/factory/linear/tokens.js";
import { ORG } from "./fixtures.js";

const KEY = randomBytes(32).toString("base64");
const NOW = new Date("2026-12-01T12:00:00Z");
const seal = (kind: "access" | "refresh", value: string) => sealSecret(value, KEY, linearTokenContext(ORG, kind));

/** One workspace whose access token expires within the refresh margin; Linear accepts only its last refresh token. */
function workspace() {
  let generation = 1;
  let row = { organization_id: ORG, encrypted_access_token: seal("access", "access-1"), encrypted_refresh_token: seal("refresh", "refresh-1"),
    access_expires_at: new Date(NOW.getTime() + 60_000) } as LinearInstallationRow;
  const repository = {
    getInstallation: async () => row,
    replaceTokens: async (_org: string, previous: string, next: { access: string; refresh: string | null; expiresAt: Date | null }) => {
      if (row.encrypted_access_token !== previous) return false;
      row = { ...row, encrypted_access_token: next.access, encrypted_refresh_token: next.refresh, access_expires_at: next.expiresAt };
      return true;
    },
  } as unknown as FactoryLinearRepository;
  let beforeAnswer: (() => Promise<void>) | undefined;
  const refresh = vi.fn(async ({ refreshToken }: { refreshToken: string }) => {
    const hook = beforeAnswer;
    beforeAnswer = undefined;
    await hook?.();
    if (refreshToken !== `refresh-${generation}`) throw new LinearApiError("unauthorized");
    generation += 1;
    return { accessToken: `access-${generation}`, refreshToken: `refresh-${generation}`, expiresAt: new Date(NOW.getTime() + 3_600_000) };
  });
  const source = () => createLinearTokenSource({ api: { refresh } as unknown as LinearAgentApi, repository, encryptionKey: KEY, now: () => NOW });
  return { refresh, source, stale: row, duringNextRefresh: (work: () => Promise<void>) => { beforeAnswer = work; } };
}

describe("Linear access tokens", () => {
  it("reuses a token another call already refreshed instead of spending the rotated refresh token again", async () => {
    const linear = workspace();
    const tokens = linear.source();
    // The acknowledgement and the author lookup both hold the row read when the event arrived.
    expect(await tokens.accessToken(linear.stale)).toBe("access-2");
    expect(await tokens.accessToken(linear.stale)).toBe("access-2");
    expect(linear.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps the other instance's token when Linear rejects a refresh that lost the rotation race", async () => {
    const linear = workspace();
    const first = linear.source();
    linear.duringNextRefresh(async () => { expect(await first.accessToken(linear.stale)).toBe("access-2"); });
    expect(await linear.source().accessToken(linear.stale)).toBe("access-2");
  });

  it("still reports a rejected refresh when no newer token was stored", async () => {
    const linear = workspace();
    linear.refresh.mockRejectedValueOnce(new LinearApiError("unauthorized"));
    await expect(linear.source().accessToken(linear.stale)).rejects.toMatchObject({ code: "unauthorized" });
  });
});
