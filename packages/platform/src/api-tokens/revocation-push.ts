import {
  runtimeHostChannel, type RuntimeHostChannelOptions, type RuntimeHostMachine, type RuntimeHostSend,
} from '../substrates/runtime-host-channel.js';

export const REVOCATION_PUSH_TIMEOUT_MS = 5_000;
export const REVOCATION_PUSH_RETRIES = [1_000, 2_000, 4_000] as const;

/**
 * Push through the machine's authenticated gateway channel. Delivery is best
 * effort. A computer that misses the push still enforces the JWT expiry.
 */
export function createRevocationPush(options: RuntimeHostChannelOptions & {
  computersOf(owner: string): Promise<RuntimeHostMachine[]>;
  sleep?: (ms: number) => Promise<void>;
  log?: (event: string, fields: Record<string, string | number>) => void;
}) {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = options.log ?? ((event, fields) => console.warn(`[api-tokens] ${event}`, JSON.stringify(fields)));

  async function pushOne(send: RuntimeHostSend, tokenId: string): Promise<boolean> {
    for (let attempt = 0; attempt <= REVOCATION_PUSH_RETRIES.length; attempt++) {
      try {
        const answer = await send({
          method: 'POST', path: '/api/internal/api-tokens/revoked',
          body: JSON.stringify({ tokenIds: [tokenId] }), timeoutMs: REVOCATION_PUSH_TIMEOUT_MS,
        });
        if (!answer.asleep) {
          await answer.response.body?.cancel();
          if (answer.response.ok) return true;
          log('revocation push refused', { attempt, status: answer.response.status });
        }
      } catch (error: unknown) {
        log('revocation push failed', { attempt, name: error instanceof Error ? error.name : 'UnknownError' });
      }
      const wait = REVOCATION_PUSH_RETRIES[attempt];
      if (wait !== undefined) await sleep(wait);
    }
    return false;
  }

  return async (owner: string, tokenId: string): Promise<{ pushed: number; missed: number }> => {
    const computers = await options.computersOf(owner);
    const results = await Promise.all(computers.slice(0, 50).map(async (computer) => {
      if (!options.platformSecret) return false;
      const send = runtimeHostChannel(options, computer);
      return send ? pushOne(send, tokenId) : false;
    }));
    const pushed = results.filter(Boolean).length;
    const missed = computers.length - pushed;
    if (missed > 0) log('revocation push incomplete', { pushed, missed });
    return { pushed, missed };
  };
}
