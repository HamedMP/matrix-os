import { buildPlatformVerificationToken } from '../platform-token.js';

export const REVOCATION_PUSH_TIMEOUT_MS = 5_000;
export const REVOCATION_PUSH_RETRIES = [1_000, 2_000, 4_000] as const;

/**
 * Tells each of the owner's computers that a token was revoked (spec 2773 K4),
 * so its live access JWTs stop within seconds. Best effort: a computer that
 * misses every try still refuses the token when its 5-minute JWT ends.
 */
export function createRevocationPush(options: {
  platformSecret: string;
  /** The owner's computers: handle and gateway origin. */
  computersOf(owner: string): Promise<{ handle: string; gatewayUrl: string }[]>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (event: string, fields: Record<string, string | number>) => void;
}) {
  const fetcher: typeof fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = options.log ?? ((event, fields) => console.warn(`[api-tokens] ${event}`, JSON.stringify(fields)));

  async function pushOne(computer: { handle: string; gatewayUrl: string }, tokenId: string): Promise<boolean> {
    for (let attempt = 0; attempt <= REVOCATION_PUSH_RETRIES.length; attempt++) {
      try {
        const response = await fetcher(new URL('/api/internal/api-tokens/revoked', computer.gatewayUrl), {
          method: 'POST',
          headers: { authorization: `Bearer ${buildPlatformVerificationToken(computer.handle, options.platformSecret)}`, 'content-type': 'application/json' },
          body: JSON.stringify({ tokenIds: [tokenId] }),
          signal: AbortSignal.timeout(REVOCATION_PUSH_TIMEOUT_MS),
          redirect: 'error',
        });
        if (response.ok) return true;
        if (response.status < 500) return false;
      } catch (error: unknown) {
        log('revocation push failed', { attempt, name: error instanceof Error ? error.name : 'UnknownError' });
      }
      const wait = REVOCATION_PUSH_RETRIES[attempt];
      if (wait !== undefined) await sleep(wait);
    }
    return false;
  }

  return async (owner: string, tokenId: string): Promise<{ pushed: number; missed: number }> => {
    if (!options.platformSecret) return { pushed: 0, missed: 0 };
    const computers = await options.computersOf(owner);
    const results = await Promise.all(computers.slice(0, 50).map((computer) => pushOne(computer, tokenId)));
    const pushed = results.filter(Boolean).length;
    if (pushed < results.length) log('revocation push incomplete', { pushed, missed: results.length - pushed });
    return { pushed, missed: results.length - pushed };
  };
}
