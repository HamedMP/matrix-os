import { expect, it, vi } from 'vitest';
import { createTransportVerifier } from '../../../packages/platform/src/compute-nodes/transport-readiness.js';
const node = { owner: 'fixture_owner', nodeId: '00000000-0000-4000-8000-000000000003', revision: 1, transport: 'ssh' as const };
const ssh = { ...node, address: '192.0.2.10', user: 'matrix', port: 2222, identityFile: '/fixture/client', knownHostsFile: '/fixture/known_hosts' };

it('runs only an owner-bound, pinned SSH authentication check and shares concurrent reads', async () => {
  const run = vi.fn(async () => '');
  const verify = createTransportVerifier(JSON.stringify([ssh]),run)!;
  for(const changed of [{ owner: 'other' }, { revision: 2 }, { transport: 'tailscale' as const }]) expect(await verify({...node,...changed})).toBe('checking');
  expect(run).not.toHaveBeenCalled();
  expect(await Promise.all([verify(node),verify(node)])).toEqual(['verified','verified']);
  expect(await verify(node)).toBe('verified');
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith('/usr/bin/ssh',expect.arrayContaining(['StrictHostKeyChecking=yes','IdentitiesOnly=yes','IdentityAgent=none',
    'UserKnownHostsFile=/fixture/known_hosts',`HostKeyAlias=matrix-${node.nodeId}-1`,'matrix@192.0.2.10','true']),expect.any(AbortSignal));
  const refused = createTransportVerifier(JSON.stringify([ssh]),async () => { throw new Error('test SSH rejection'); })!;
  expect(await refused(node)).toBe('failed');
});
it('requires the assigned tailnet peer before and after a successful Tailscale ping', async () => {
  const peer = {...node, transport:'tailscale' as const};
  const target = {...peer, address:'100.64.0.1', peerId:'n123'};
  const who = (id:string) => JSON.stringify({Node:{StableID:id, Addresses:['100.64.0.1/32']}});
  const run=vi.fn().mockResolvedValueOnce(who('n123')).mockResolvedValueOnce('pong from fixture (100.64.0.1) via TSMP in 1ms').mockResolvedValueOnce(who('n123'));
  expect(await createTransportVerifier(JSON.stringify([target]),run)!(peer)).toBe('verified');
  expect(run.mock.calls.map(c=>c[1][0])).toEqual(['whois','ping','whois']);
  for(const replies of [[who('other')],[who('n123'),'pong from fixture (100.64.0.1) via TSMP in 1ms',who('other')],[who('n123'),null]]) {
    const probe=vi.fn(async()=>{const r=replies.shift();if(!r)throw new Error('unreachable');return r;});
    expect(await createTransportVerifier(JSON.stringify([target]),probe)!(peer)).toBe('failed');
  }
});
