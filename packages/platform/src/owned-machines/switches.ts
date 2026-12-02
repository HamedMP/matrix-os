import {
  PLATFORM_FEATURE_FLAGS,
  resolveRuntimeSwitch,
  type RuntimeSwitch,
  type ServerFeatureFlags,
} from '../feature-flags/server-flags.js';

/**
 * Owned-computer rollout switch (spec 2707). `MATRIX_OWNED_MACHINES_*` still
 * decides whether the feature is installed here; this flag pauses or rolls out
 * new connections per Clerk user (approval) or for the platform (enroll start,
 * which has no owner yet).
 *
 * | Configured, flag known | Cold start / missing flag | No key configured |
 * | --- | --- | --- |
 * | flag | closed: no new connections | open (env enabled it) |
 *
 * Computers already connected keep heartbeats, routing, credential pickup and
 * removal while it is closed.
 */
export type OwnedEnrollmentSwitch = (distinctId: string) => Promise<boolean>;

/** Subject for checks made before an owner is known (a machine starting enrollment). */
export const OWNED_ENROLLMENT_PLATFORM_SUBJECT = 'platform:owned-machines-enrollment';

const ENROLLMENT: RuntimeSwitch = {
  flag: PLATFORM_FEATURE_FLAGS.ownedMachinesEnrollment, whenUnconfigured: true, whenUnknown: false,
};

export function createOwnedEnrollmentSwitch(flags: ServerFeatureFlags | undefined): OwnedEnrollmentSwitch {
  return (distinctId) => resolveRuntimeSwitch(flags, ENROLLMENT, { distinctId });
}
