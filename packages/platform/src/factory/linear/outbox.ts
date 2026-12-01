/**
 * The Linear delivery outbox (spec 2730 "Failure modes"). The webhook route
 * stores each acknowledged event, sealed, in its receipt row before answering
 * Linear; the forwarder clears it once delivered or answered as unreachable.
 * `recoverLinearEvents` hands events whose holder stopped (crash, redeploy)
 * back to the forwarder, oldest first, from any instance.
 */
import type { LinearForwarder } from "./forwarder.js";
import type { FactoryLinearRepository } from "./repository.js";
import { openSecret, sealSecret } from "./secret-box.js";
import type { NormalizedLinearEvent } from "./webhook.js";

/** Recovered per sweep, at most (the forwarder's own capacity also bounds it). */
const RECOVERY_BATCH = 32;

const eventContext = (organizationId: string, eventId: string) => `factory-linear:event:${organizationId}:${eventId}`;

export function sealLinearEvent(event: NormalizedLinearEvent, encryptionKey: string): string {
  return sealSecret(JSON.stringify(event), encryptionKey, eventContext(event.organizationId, event.eventId));
}

function openLinearEvent(sealed: string, organizationId: string, eventId: string, encryptionKey: string): NormalizedLinearEvent | null {
  // Authenticated encryption bound to the row: an opened value is the event this platform stored.
  const event = JSON.parse(openSecret(sealed, encryptionKey, eventContext(organizationId, eventId))) as NormalizedLinearEvent;
  return event.organizationId === organizationId && event.eventId === eventId ? event : null;
}

/** One recovery sweep; returns how many events were handed back to the forwarder. */
export async function recoverLinearEvents(deps: {
  repository: FactoryLinearRepository;
  forwarder: LinearForwarder;
  encryptionKey: string;
}): Promise<number> {
  if (!deps.forwarder.hasCapacity()) return 0;
  const rows = await deps.repository.claimPendingEvents(RECOVERY_BATCH);
  let recovered = 0;
  for (const [index, row] of rows.entries()) {
    if (!row.encrypted_event || deps.forwarder.holds(row.organization_id, row.event_id)) continue;
    const installation = await deps.repository.getInstallation(row.organization_id);
    let event: NormalizedLinearEvent | null = null;
    try {
      event = openLinearEvent(row.encrypted_event, row.organization_id, row.event_id, deps.encryptionKey);
    } catch (error: unknown) {
      console.warn("[factory-linear] pending event unreadable", error instanceof Error ? error.name : "UnknownError");
    }
    if (!installation || !event || installation.owner_id !== row.owner_id) {
      // Uninstalled, now another owner's workspace, or unreadable: never deliver it elsewhere; its text goes now.
      await deps.repository.completeEventDelivery(row.organization_id, row.event_id);
      continue;
    }
    if (!deps.forwarder.accept(event, installation)) {
      // At capacity: hand this and the remaining claims back uncounted, so load never uses up their attempts.
      for (const unused of rows.slice(index)) await deps.repository.releaseEventClaim(unused.organization_id, unused.event_id);
      break;
    }
    recovered += 1;
  }
  return recovered;
}
