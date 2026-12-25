import type { BrainEntityKind } from "@matrix-os/contracts/brain";
import type { BrainEntityRepository } from "../entities/repository.js";
import { extractImportantDates, extractRecurring } from "./dates.js";
import { extractPeople } from "./people.js";
import { extractSubscriptions } from "./subscriptions.js";
import type { SourceDoc } from "./types.js";

/** Documents one extraction pass reads; a source sends more in later passes. */
export const EXTRACTION_MAX_DOCS = 20_000;

export type BrainExtractionCounts = Record<BrainEntityKind, number> & { stored: number };

/**
 * One deterministic pass over a source's documents (S-7: local parsers, no model): every extractor
 * runs, and the results are stored as candidates for the owner to confirm (O-4).
 */
export async function runBrainExtraction(
  repository: BrainEntityRepository,
  ownerId: string,
  docs: readonly SourceDoc[],
  options: { ownAddresses?: readonly string[]; googleSourceId?: string; signal?: AbortSignal },
): Promise<BrainExtractionCounts> {
  const batch = docs.slice(0, EXTRACTION_MAX_DOCS);
  const subscriptions = extractSubscriptions(batch);
  const people = extractPeople(batch, { ownAddresses: options.ownAddresses });
  const dates = extractImportantDates(batch);
  const recurring = extractRecurring(batch);
  const stored = await repository.upsertCandidates(ownerId, [...subscriptions, ...people, ...dates, ...recurring], options.googleSourceId, options.signal);
  return { subscription: subscriptions.length, person: people.length, important_date: dates.length, recurring: recurring.length, stored };
}
