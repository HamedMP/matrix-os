const COMPUTER_ID = /^[a-z0-9][a-z0-9-]{0,62}:[A-Za-z0-9_-]{1,64}$/;
const ITEM_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export function inboxItemHref(computerId: string, itemId: string): string {
  return `/inbox-item/${encodeURIComponent(computerId)}/${encodeURIComponent(itemId)}`;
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
