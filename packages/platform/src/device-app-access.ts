import type { Socket } from 'node:net';
import { deviceAppMayOpenSocket, deviceAppMayRequest } from '@matrix-os/contracts/device-app-access';
import type { DeviceAppGrants, DeviceAppIdentity } from './device-app-grants.js';
import type { AppDomainIdentity, ExplicitVmRoute } from './session-routing-identity.js';

export const DEVICE_APP_SOCKET_CHECK_MS = 10_000;

export type DeviceAppRouteDecision =
  | { kind: 'other' }
  | { kind: 'refused'; status: 401 | 403 }
  | { kind: 'allowed'; identity: AppDomainIdentity & { deviceApp: DeviceAppIdentity } };

/**
 * Lets an app signed in for a month reach the few routes it may use on one
 * computer. The identity carries no session provenance, so nothing that needs a
 * person in a browser (approvals, new tokens) accepts it.
 */
export async function authorizeDeviceAppRoute(input: {
  grants: DeviceAppGrants;
  authorization: string | undefined;
  route: ExplicitVmRoute;
  /** An HTTP method, or `socket` for a WebSocket upgrade. */
  method: string;
}): Promise<DeviceAppRouteDecision> {
  const access = await input.grants.authorize(input.authorization);
  if (access.kind === 'other') return access;
  if (access.kind === 'refused') return { kind: 'refused', status: 401 };
  const { scope, userId } = access.identity;
  const allowed = input.method === 'socket'
    ? deviceAppMayOpenSocket(scope, input.route.upstreamPath)
    : deviceAppMayRequest(scope, input.method, input.route.upstreamPath);
  if (!allowed) return { kind: 'refused', status: 403 };
  return { kind: 'allowed', identity: {
    handle: input.route.handle, userId, source: 'auth', deviceApp: access.identity,
    ...(input.route.runtimeSlot ? { runtimeSlot: input.route.runtimeSlot } : {}),
  } };
}

/** An open connection ends with the sign-in it was opened with, at the latest after one check. */
export function closeSocketWithSignIn(socket: Socket, grants: DeviceAppGrants, identity: DeviceAppIdentity,
  intervalMs = DEVICE_APP_SOCKET_CHECK_MS): void {
  const timer = setInterval(() => {
    grants.live(identity.grantId, identity.userId).then((current) => {
      if (!current) socket.destroy();
    }).catch((err: unknown) => {
      // Not knowing is not permission: the app connects again once the platform can check.
      console.warn('[device-app] connection check failed:', err instanceof Error ? err.name : typeof err);
      socket.destroy();
    });
  }, intervalMs);
  timer.unref?.();
  socket.once('close', () => clearInterval(timer));
}
