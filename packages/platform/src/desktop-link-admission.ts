import { createHmac } from 'node:crypto';
import type { Socket } from 'node:net';
import { desktopLinkAdmissionMessage } from '@matrix-os/contracts/desktop-link';
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type ServerFeatureFlags } from './feature-flags/server-flags.js';
import { buildPlatformVerificationToken } from './platform-token.js';

const DESKTOP_LINK_SWITCH = { flag: PLATFORM_FEATURE_FLAGS.desktopLink, whenUnconfigured: false, whenUnknown: false };
const MAX_ACTIVE_UPGRADES = 4096;

/** Platform alone owns flag evaluation, so a tenants' runtime needs only its usual transport key. */
export function createDesktopLinkAdmission(flags: ServerFeatureFlags | undefined) {
  const active = new Map<Socket, string>();
  let closed = false;
  const enabled = async (ownerId: string): Promise<boolean> => {
    try {
      return await resolveRuntimeSwitch(flags, DESKTOP_LINK_SWITCH, { distinctId: ownerId });
    } catch (error: unknown) {
      console.warn('[platform] desktop link rollout check failed:', error instanceof Error ? error.name : 'unknown');
      return false;
    }
  };
  const stopWatching = flags?.onFlagChange(DESKTOP_LINK_SWITCH.flag, () => {
    for (const [socket, ownerId] of active) {
      void enabled(ownerId).then(allowed => { if (!allowed) socket.destroy(); });
    }
  });
  return {
    async allow(socket: Socket, ownerId: string): Promise<boolean> {
      if (closed || !ownerId || socket.destroyed || active.size >= MAX_ACTIVE_UPGRADES) return false;
      // Track before awaiting evaluation so a rollout change during admission also sees this link.
      active.set(socket, ownerId);
      socket.once('close', () => active.delete(socket));
      if (await enabled(ownerId) && !closed && !socket.destroyed) return true;
      active.delete(socket);
      return false;
    },
    shutdown(): void {
      if (closed) return;
      closed = true;
      stopWatching?.();
      for (const socket of active.keys()) socket.destroy();
      active.clear();
    },
  };
}

export function buildDesktopLinkAdmissionProof(input: {
  ownerId: string; machineId: string; handle: string; expiresAt: number; platformSecret: string;
}): string {
  const key = buildPlatformVerificationToken(input.handle, input.platformSecret);
  const signature = createHmac('sha256', key)
    .update(desktopLinkAdmissionMessage(input.ownerId, input.machineId, input.expiresAt)).digest('hex');
  return `${input.expiresAt}.${signature}`;
}
