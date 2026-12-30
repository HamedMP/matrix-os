import { partialMatchKey, type QueryKey } from "@tanstack/react-query";

/**
 * Keeps what a query shows while a new key loads, as long as the old key starts
 * the same way: what one account or computer has is never shown for another.
 */
export function keepPreviousWithin(prefix: QueryKey) {
  return <T>(previous: T | undefined, query?: { queryKey: QueryKey }): T | undefined => (
    query && partialMatchKey(query.queryKey, prefix) ? previous : undefined
  );
}
