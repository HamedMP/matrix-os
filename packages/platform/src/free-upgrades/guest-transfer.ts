import { createHmac } from 'node:crypto';
import type { Agent, Dispatcher } from 'undici';
import { z } from 'zod/v4';
import {
  FREE_UPGRADE_CONTROL_PATH, freeUpgradeCommandProofInput, type FreeUpgradeCommand, type FreeUpgradeOperation,
} from '@matrix-os/contracts/free-upgrade-transfer';
import { getUserMachine, type PlatformDB, type UserMachineRecord } from '../db.js';
import {
  buildPlatformRuntimeVerificationToken, buildPlatformSpeechRuntimeVerificationToken,
  buildPlatformSyncVerificationToken, buildPlatformVerificationToken,
} from '../platform-token.js';
import type { R2Client } from '../r2-client.js';
import type { SubstrateRegistry } from '../substrates/registry.js';
import type { OnDemandRuntimeSubstrate } from '../substrates/types.js';
import { applyUpstreamCredentials, dispatcherForUpstream } from '../substrates/upstream-transport.js';
import { freeUpgradeStorageToken, getFreeUpgradeDataKey, revokeFreeUpgradeDataKey, sweepFreeUpgradeArtifacts } from './artifacts.js';
import { activeFreeSource } from './holds.js';
import type { UpgradeGuestTransfer } from './runner.js';

const Receipt = z.strictObject({ state: z.enum(['working', 'complete']) });
const FINAL_SOURCE_SLOT = 'upgrade-source';

function ref(machine: UserMachineRecord) {
  return { machineId: machine.machineId, handle: machine.handle, runtimeSlot: machine.runtimeSlot, generation: machine.generation };
}

export function createPlatformFreeUpgradeGuestTransfer(options: {
  db: PlatformDB;
  storage: R2Client;
  secret: string;
  substrates: SubstrateRegistry;
  dispatcher: Agent;
  retrieveStripeSubscription(subscriptionId: string): Promise<unknown>;
}): UpgradeGuestTransfer {
  const { db, storage, secret, substrates, dispatcher } = options;
  async function guest(
    machine: UserMachineRecord,
    id: string,
    operation: FreeUpgradeOperation,
    signal: AbortSignal,
    role?: 'source' | 'target' | 'rollback',
    runtimeTokens?: FreeUpgradeCommand['runtimeTokens'],
  ) {
    const route = substrates.resolveUpstream(machine, { path: FREE_UPGRADE_CONTROL_PATH });
    if (route.kind !== 'upstream') return false;
    const token = buildPlatformVerificationToken(machine.handle, secret);
    const command: FreeUpgradeCommand = {
      id, owner: machine.clerkUserId, machine: machine.machineId, operation, expiresAt: Date.now() + 15_000,
      ...(role ? {
        storageToken: freeUpgradeStorageToken(secret, id, machine.machineId, role),
        ...(operation !== 'quiesce' ? { dataKey: await getFreeUpgradeDataKey(db, id, secret) } : {}),
      } : {}),
      ...(runtimeTokens ? { runtimeTokens } : {}),
    };
    const hmac = (part: string) => createHmac('sha256', token).update(part).digest('hex');
    const headers = new Headers({
      'content-type': 'application/json', authorization: `Bearer ${token}`,
      host: route.upstream.hostHeader, 'x-platform-user-id': machine.clerkUserId,
      'x-platform-verified': hmac(machine.clerkUserId),
      'x-matrix-upgrade-command': hmac(freeUpgradeCommandProofInput(command)),
    });
    applyUpstreamCredentials(headers, route.upstream);
    const result = await fetch(route.upstream.url, {
      method: 'POST', headers, body: JSON.stringify(command), redirect: 'error',
      dispatcher: dispatcherForUpstream(route.upstream, dispatcher),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    } as RequestInit & { dispatcher: Dispatcher });
    if (!result.ok || result.status === 202) {
      await result.body?.cancel();
      return false;
    }
    if (!result.body) return false;
    const reader = result.body.getReader();
    const buffer = Buffer.alloc(1024);
    let offset = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        if (offset + part.value.length > buffer.length) return false;
        buffer.set(part.value, offset);
        offset += part.value.length;
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
    return Receipt.safeParse(JSON.parse(buffer.subarray(0, offset).toString('utf8'))).data?.state === 'complete';
  }

  async function awake(machine: UserMachineRecord) {
    if (machine.status === 'running') return true;
    const substrate = substrates.get('metal');
    if (!substrate.ok || machine.runtimeSlot !== 'primary') return false;
    const at = AbortSignal.timeout(25_000);
    const state = await substrate.substrate.ensureRunning(ref(machine), at);
    if (state.state !== 'running') return false;
    const woken = await db.executor.updateTable('user_machines').set({ status: 'running',
      awake_since: new Date(), next_wake_at: null })
      .where('machine_id', '=', machine.machineId).where('generation', '=', machine.generation)
      .where('runtime_slot', '=', 'primary').where('deleted_at', 'is', null)
      .where('status', 'in', ['running', 'suspended', 'waking', 'suspending', 'resuming'])
      .returning('machine_id').executeTakeFirst();
    return Boolean(woken);
  }

  return {
    async canStart(owner, upgradeId) {
      const row = await activeFreeSource(db, owner);
      if (!row) return false;
      const source = await getUserMachine(db, row.machine_id);
      if (!source || !await awake(source)) return false;
      return guest({ ...source, status: 'running' }, upgradeId, 'probe', AbortSignal.timeout(10_000));
    },
    ensureSourceAwake: awake,
    async prepareRollbackSource(machine, upgradeId) {
      if (machine.runtimeSlot !== FINAL_SOURCE_SLOT) return false;
      const lookup = substrates.get('metal');
      if (!lookup.ok) return false;
      const signal = AbortSignal.timeout(25_000);
      if ((await lookup.substrate.ensureRunning(ref(machine), signal)).state !== 'running') return false;
      const identity = { handle: machine.handle, machineId: machine.machineId, runtimeSlot: 'primary' };
      const epoch = machine.runtimeTokenEpoch;
      return guest({ ...machine, status: 'running' }, upgradeId, 'refresh_source_tokens', signal, undefined, {
        epoch,
        tokens: {
          sync: buildPlatformSyncVerificationToken(identity, secret, epoch),
          fundedAi: buildPlatformRuntimeVerificationToken(identity, secret, epoch),
          speech: buildPlatformSpeechRuntimeVerificationToken(identity, secret, epoch),
        },
      });
    },
    retrieveStripeSubscription: options.retrieveStripeSubscription,
    async suspendSource(source) {
      if (source.runtimeSlot !== FINAL_SOURCE_SLOT) return false;
      const lookup = substrates.get('metal');
      if (!lookup.ok || !lookup.substrate.startsOnDemand) return false;
      const substrate = lookup.substrate as OnDemandRuntimeSubstrate;
      const signal = AbortSignal.timeout(30_000);
      if (!await substrate.isSuspended(ref(source), signal)) {
        const accepted = await substrate.stop(ref(source), signal);
        if (accepted.state === 'failed') return false;
        if (!await substrate.isSuspended(ref(source), signal)) return false;
      }
      const suspended = await db.executor.updateTable('user_machines').set({ status: 'suspended', next_wake_at: null })
        .where('machine_id', '=', source.machineId).where('generation', '=', source.generation)
        .where('runtime_slot', '=', FINAL_SOURCE_SLOT).where('deleted_at', 'is', null)
        .returning('machine_id').executeTakeFirst();
      return Boolean(suspended);
    },
    async run(phase, { upgradeId, source, target, signal }) {
      if (phase === 'delete_artifacts') {
        await revokeFreeUpgradeDataKey(db, upgradeId);
        return true;
      }
      if (!source) return false;
      if (phase === 'resume_source') {
        if (!await awake(source)) return false;
        const runningSource = { ...source, status: 'running' as const };
        return await guest(runningSource, upgradeId, 'resume_source', signal)
          && await guest(runningSource, upgradeId, 'discard', signal);
      }
      if (!target) return false;
      switch (phase) {
        case 'warm':
          return await guest(source, upgradeId, 'capture_warm', signal, 'source')
            && await guest(target, upgradeId, 'restore_warm', signal, 'target');
        case 'export_rollback':
          return await guest(target, upgradeId, 'quiesce', signal, 'rollback')
            && await guest(target, upgradeId, 'capture_rollback', signal, 'rollback')
            && (await storage.headObject(`matrixos-free-upgrades/${upgradeId}/rollback`, { signal })).exists;
        case 'thaw_rollback': return guest(target, upgradeId, 'thaw_rollback', signal);
        case 'quiesce': return guest(source, upgradeId, 'quiesce', signal, 'source');
        case 'final': return guest(source, upgradeId, 'capture_final', signal, 'source');
        case 'restore': return guest(target, upgradeId, 'restore_final', signal, 'target');
        case 'verify': return guest(target, upgradeId, 'verify', signal, 'target');
        case 'activate':
          return await guest(target, upgradeId, 'activate', signal)
            && await guest(target, upgradeId, 'discard', signal);
      }
    },
    async sweepArtifacts() { await sweepFreeUpgradeArtifacts(db, storage); },
  };
}
