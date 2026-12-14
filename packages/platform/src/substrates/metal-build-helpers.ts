import { HostdError } from './hostd-client.js';

/**
 * Stateless helpers for metal builds: error codes for logs, guest env lines in
 * rendered user data, and bounded concurrency for host probes. Split from
 * metal-provisioner.ts, which re-exports withMetalServerEnv.
 */

export function errorCode(error: unknown): string {
  if (error instanceof HostdError) return error.code;
  return error instanceof Error ? error.name : 'unknown';
}

/**
 * Adds `MATRIX_SERVER_PROVIDER=metal`, `MATRIX_SERVER_REF=<machineId>` and
 * `MATRIX_UPDATE_EXPANSION_FACTOR=5` to host.env, right after its `MATRIX_MACHINE_ID` line and at the same indent.
 * hostd assigns the VM id on create, after this renders, so the guest names
 * its platform machine instead. The lines are added here rather than through
 * template placeholders so Hetzner user data, which runs within bytes of its
 * 32 KiB limit, stays byte-identical. Returns null unless the template has
 * exactly one such line.
 */
/**
 * The platform's app origin as a guest env line, so the VM's gateway trusts
 * Browser/Cloud desktop requests from it (the gateway otherwise assumes
 * https://app.matrix-os.com). Only a bare https origin is written.
 */
function publicAppOriginLine(indent: string, origin: string | undefined): string {
  if (origin === undefined) return '';
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return '';
    if (url.origin !== origin.replace(/\/$/, '')) return '';
    return `\n${indent}MATRIX_PUBLIC_APP_URL=${url.origin}`;
  } catch (error) {
    if (error instanceof TypeError) return '';
    throw error;
  }
}

export function withMetalServerEnv(userData: string, machineId: string, publicAppOrigin?: string): string | null {
  const escaped = machineId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^([ \\t]*)MATRIX_MACHINE_ID=${escaped}$`, 'gm');
  const matches = [...userData.matchAll(pattern)];
  if (matches.length !== 1) return null;
  const [line, indent] = matches[0]!;
  const at = matches[0]!.index + line.length;
  // A metal disk holds the app plus its rollback copy (~4.2 GiB each), so the
  // shared update check's default 8x-download headroom refuses the second
  // update on a 40 GiB disk. An update needs ~4.3x (download + unpacked app).
  const added = `\n${indent}MATRIX_SERVER_PROVIDER=metal\n${indent}MATRIX_SERVER_REF=${machineId}`
    + `\n${indent}MATRIX_UPDATE_EXPANSION_FACTOR=5`
    + publicAppOriginLine(indent, publicAppOrigin);
  return userData.slice(0, at) + added + userData.slice(at);
}

export async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
