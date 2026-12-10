import { z } from 'zod/v4';
import {
  GUARDIAN_JOURNEY_PHASES,
  GUARDIAN_MESSAGE_MAX_CHARS as CONTRACT_MESSAGE_MAX_CHARS,
  GuardianIncidentCursorSchema,
  GuardianOwnerIdSchema,
} from '@matrix-os/contracts/onboarding-guardian';
import type { JourneyPhase } from '../journey.js';
import { GUARDIAN_MESSAGE_MAX_CHARS } from '../database/onboarding-guardian.js';

export * from '@matrix-os/contracts/onboarding-guardian';

// The shared phase list and message cap must match the platform's own.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const phasesMatch: Same<(typeof GUARDIAN_JOURNEY_PHASES)[number], JourneyPhase> = true;
const capMatches: Same<typeof CONTRACT_MESSAGE_MAX_CHARS, typeof GUARDIAN_MESSAGE_MAX_CHARS> = true;
void phasesMatch;
void capMatches;

const LimitSchema = (max: number) => z.coerce.number().int().min(1).transform(value => Math.min(value, max)).optional();

export const GuardianUsersQuerySchema = z.strictObject({
  cursor: GuardianOwnerIdSchema.optional(),
  limit: LimitSchema(500),
});

export const GuardianIncidentsQuerySchema = z.strictObject({
  after: GuardianIncidentCursorSchema.optional(),
  limit: LimitSchema(200),
});

export const GuardianEmptyQuerySchema = z.strictObject({});
