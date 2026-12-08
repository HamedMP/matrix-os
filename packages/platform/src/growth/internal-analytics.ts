import { MATRIX_TELEMETRY_EVENTS, type MatrixTelemetryEvent } from '@matrix-os/observability';
import { AccountOwnerIdSchema } from '../account-deletion/owner-id.js';
import { createClerkVerifiedEmailReader } from './clerk-email.js';

const growthEvents = Object.entries(MATRIX_TELEMETRY_EVENTS)
  .filter(([name]) => name.startsWith('GROWTH_')).map(([, event]) => event);

function parseList(value: string | undefined): string[] {
  return (value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
}

export function createInternalGrowthClassifier(env: NodeJS.ProcessEnv, timeoutMs?: number) {
  const clerkIds = parseList(env.MATRIX_INTERNAL_CLERK_IDS);
  const domains = parseList(env.MATRIX_INTERNAL_EMAIL_DOMAINS?.toLowerCase());
  const secretKey = env.CLERK_SECRET_KEY?.trim();
  const emails = domains.length && secretKey ? createClerkVerifiedEmailReader({ secretKey, timeoutMs }) : undefined;
  return async (event: MatrixTelemetryEvent, distinctId?: string): Promise<boolean | undefined> => {
    if (!growthEvents.includes(event) || !distinctId || !AccountOwnerIdSchema.safeParse(distinctId).success) return;
    if (clerkIds.includes(distinctId)) return true;
    if (domains.length === 0) return false;
    if (!emails) return undefined;
    try {
      const email = await emails.read(distinctId);
      return email !== null && domains.includes(email.slice(email.lastIndexOf('@') + 1).toLowerCase());
    } catch (error: unknown) {
      console.warn('[posthog] Growth classification unavailable', error instanceof Error ? error.name : 'unknown');
      return undefined;
    }
  };
}
