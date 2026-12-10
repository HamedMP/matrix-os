import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod/v4";
import { ComputeNodeIdSchema, ComputeNodeOwnerIdSchema } from "@matrix-os/contracts/compute-nodes";

const exec = promisify(execFile);
const binding = z.object({ owner: ComputeNodeOwnerIdSchema, nodeId: ComputeNodeIdSchema, revision: z.number().int().positive() });
const address = z.union([z.ipv4(), z.ipv6()]);
// OpenSSH expands special characters in file options. Accept only simple operator-owned paths.
const file = z.string().max(512).regex(/^\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/);
const targetSchema = z.discriminatedUnion("transport", [
  binding.extend({ transport: z.literal("ssh"), address, user: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/),
    port: z.number().int().min(1).max(65535), identityFile: file, knownHostsFile: file }).strict(),
  binding.extend({ transport: z.literal("tailscale"), address, peerId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).strict(),
]);
export type TransportBinding = z.infer<typeof binding> & { transport: "ssh" | "tailscale" };
export type TransportState = "checking" | "failed" | "verified";
export type VerifyComputeTransport = (node: TransportBinding) => Promise<TransportState>;
type Run = (file: string, args: string[], signal: AbortSignal) => Promise<string>;
const runCommand: Run = async (command, args, signal) => (await exec(command, args, {
  signal, timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 128 * 1024, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
})).stdout;

async function check(target: z.infer<typeof targetSchema>, run: Run): Promise<TransportState> {
  const signal = AbortSignal.timeout(8000);
  if (target.transport === 'ssh') {
    await run('/usr/bin/ssh', ['-F','/dev/null','-T','-n','-o','BatchMode=yes','-o','PreferredAuthentications=publickey',
      '-o','IdentitiesOnly=yes','-o','IdentityAgent=none','-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no',
      '-o','GlobalKnownHostsFile=/dev/null','-o',`UserKnownHostsFile=${target.knownHostsFile}`,
      '-o',`HostKeyAlias=matrix-${target.nodeId}-${target.revision}`,'-o','ClearAllForwardings=yes','-o','ConnectTimeout=5',
      '-i',target.identityFile,'-p',String(target.port),'--',`${target.user}@${target.address}`,'true'], signal);
    return 'verified';
  }
  const who = async () => {
    const result = await run('/usr/bin/tailscale', ['whois','--json',target.address], signal);
    const peer = z.object({ Node: z.object({ StableID: z.string(), Addresses: z.array(z.string()) }) }).parse(JSON.parse(result)).Node;
    return peer.StableID === target.peerId && peer.Addresses.includes(`${target.address}/${target.address.includes(':') ? 128 : 32}`);
  };
  if (!await who()) return 'failed';
  const pong = await run('/usr/bin/tailscale', ['ping','--tsmp','--c=1','--timeout=4s',target.address], signal);
  // The CLI can exit successfully for a local address without sending a packet.
  return pong.startsWith('pong from ') && await who() ? 'verified' : 'failed';
}

/** Only platform operator bindings can supply a destination, host key file or identity. */
export function createTransportVerifier(raw: string | undefined, run: Run = runCommand): VerifyComputeTransport | undefined {
  if (!raw) return undefined;
  if (raw.length > 128 * 1024) throw new Error('Invalid compute readiness targets');
  const key = (n: TransportBinding) => JSON.stringify([n.owner,n.nodeId,n.revision,n.transport]);
  const targets = new Map<string,{ target: z.infer<typeof targetSchema>; result?: Promise<TransportState>; expires: number }>();
  try {
    for (const target of z.array(targetSchema).max(128).parse(JSON.parse(raw))) {
      if (targets.has(key(target))) throw new Error('Duplicate target');
      targets.set(key(target), { target, expires: 0 });
    }
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new Error('Invalid compute readiness targets');
  }
  let active = 0;
  return async node => {
    const entry = targets.get(key(node));
    if (!entry) return 'checking';
    if (entry.result && entry.expires > Date.now()) return entry.result;
    if (active >= 4) return 'checking';
    active++;
    entry.expires = Infinity;
    entry.result = check(entry.target, run).catch((error: unknown): TransportState => {
      if (!(error instanceof Error)) throw error;
      return 'failed';
    }).finally(() => { active--; entry.expires = Date.now() + 15_000; });
    return entry.result;
  };
}
