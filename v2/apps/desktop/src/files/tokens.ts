import { randomBytes } from "node:crypto";

export type MediaGrant = {
  readonly name: string;
  readonly mime: string | undefined;
} & ({ readonly lexical: string; readonly real: string } | { readonly bytes: Uint8Array });

type Stored = MediaGrant & { expiresAt: number };

type TokenOptions = {
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly max?: number;
  readonly random?: () => string;
};

export const tokenPattern = /^[\w-]{32}$/;

export const createMediaTokens = ({
  now = Date.now,
  ttlMs = 10 * 60_000,
  max = 256,
  random = () => randomBytes(24).toString("base64url"),
}: TokenOptions = {}) => {
  const grants = new Map<string, Stored>();

  const sweep = () => {
    const time = now();
    for (const [token, grant] of grants) if (grant.expiresAt <= time) grants.delete(token);
  };

  return {
    issue: (grant: MediaGrant) => {
      sweep();
      for (const oldest of grants.keys()) {
        if (grants.size < max) break;
        grants.delete(oldest);
      }
      const token = random();
      const expiresAt = now() + ttlMs;
      grants.set(token, { ...grant, expiresAt });
      return { token, expiresAt };
    },
    use: (token: string): MediaGrant | undefined => {
      if (!tokenPattern.test(token)) return undefined;
      const grant = grants.get(token);
      if (!grant) return undefined;
      grants.delete(token);
      if (grant.expiresAt <= now()) return undefined;
      grant.expiresAt = now() + ttlMs;
      grants.set(token, grant);
      return grant;
    },
    size: () => grants.size,
    clear: () => grants.clear(),
  };
};

export type MediaTokens = ReturnType<typeof createMediaTokens>;
