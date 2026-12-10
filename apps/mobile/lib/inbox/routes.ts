const COMPUTER_ID = /^[a-z0-9][a-z0-9-]{0,62}:[A-Za-z0-9_-]{1,64}$/;
const ITEM_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export function inboxItemHref(computerId: string, itemId: string): string {
  return `/inbox-item/${encodeURIComponent(computerId)}/${encodeURIComponent(itemId)}`;
}

/** M4.7 Pick a winner for a race on a computer. */
export function raceHref(computerId: string, raceId: string): string {
  return `/race/${encodeURIComponent(computerId)}/${encodeURIComponent(raceId)}`;
}

const RACE_ID = /^[A-Za-z0-9-]{1,64}$/;

export function parseRaceParams(params: { computer?: string | string[]; race?: string | string[] }): { computerId: string; raceId: string } | null {
  const computerId = first(params.computer);
  const raceId = first(params.race);
  if (!computerId || !raceId || !COMPUTER_ID.test(computerId) || !RACE_ID.test(raceId)) return null;
  return { computerId, raceId };
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function parseInboxItemParams(params: { computer?: string | string[]; item?: string | string[] }): { computerId: string; itemId: string } | null {
  const computerId = first(params.computer);
  const itemId = first(params.item);
  if (!computerId || !itemId || !COMPUTER_ID.test(computerId) || !ITEM_ID.test(itemId)) return null;
  return { computerId, itemId };
}
