import {
  PLATFORM_FEATURE_FLAGS,
  resolveRuntimeSwitch,
  type RuntimeSwitch,
  type ServerFeatureFlags,
} from '../feature-flags/server-flags.js';

/**
 * Owned-computer kill switch (spec 2707, D11). `MATRIX_OWNED_MACHINES_*` still
 * decides whether the feature is installed here. Anyone may connect a server
 * (Hamed, 2026-12-04), so the flag is evaluated for the platform, never per
 * owner, and only pauses new connections when it is explicitly off.
 *
 * | Configured, flag known | Cold start / missing flag | No key configured |
 * | --- | --- | --- |
 * | flag | open | open (env enabled it) |
 *
 * Computers already connected keep heartbeats, routing, credential pickup and
 * removal while it is closed.
 */
export type OwnedEnrollmentSwitch = (distinctId: string) => Promise<boolean>;

/** The one subject the switch is evaluated for, so it can never act as a per-owner invite gate. */
export const OWNED_ENROLLMENT_PLATFORM_SUBJECT = 'platform:owned-machines-enrollment';

const ENROLLMENT: RuntimeSwitch = {
  flag: PLATFORM_FEATURE_FLAGS.ownedMachinesEnrollment, whenUnconfigured: true, whenUnknown: true,
};

export function createOwnedEnrollmentSwitch(flags: ServerFeatureFlags | undefined): OwnedEnrollmentSwitch {
  return (distinctId) => resolveRuntimeSwitch(flags, ENROLLMENT, { distinctId });
}
