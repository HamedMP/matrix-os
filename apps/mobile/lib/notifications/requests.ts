import { AuthenticatedRequestError, buildGatewayRequestUrl, fetchAuthenticatedResponse } from "@/lib/requests/http";
import type { z } from "zod/v4";
import { NotificationOpenPageSchema } from "@matrix-os/contracts";
import type { NotificationRuntime } from "./wire";

const MAX_OPEN_PAGES = 100;
const PAGE_SIZE = "100";
const READ_ERROR = "Open notifications unavailable.";
const UNSUPPORTED_STATUSES = [404, 405, 501];

export async function fetchOpenNotifications(input: {
  token: string;
  gatewayUrl: string;
  expectedRuntime: NotificationRuntime | null;
  signal: AbortSignal;
}) {
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  let handle = input.expectedRuntime?.handle ?? null;
  let runtimeSlot: string | undefined;
  for (let index = 0; index < MAX_OPEN_PAGES; index += 1) {
    if (input.signal.aborted) return null;
    const query: Record<string, string> = { state: "open", limit: PAGE_SIZE };
    if (cursor) query.cursor = cursor;
    const page: z.infer<typeof NotificationOpenPageSchema> | null = await fetchAuthenticatedResponse({
      token: input.token,
      url: buildGatewayRequestUrl(input.gatewayUrl, "/api/notifications", query),
      errorMessage: READ_ERROR,
      signal: input.signal,
      expectedStatuses: UNSUPPORTED_STATUSES,
    }, async (response) => response.ok ? NotificationOpenPageSchema.parse(await response.json()) : null);
    if (!page) return null;
    if (handle !== null && page.handle !== handle) throw new Error(READ_ERROR);
    if (index > 0 && runtimeSlot !== page.runtimeSlot) throw new Error(READ_ERROR);
    if (page.runtimeSlot !== undefined && input.expectedRuntime && page.runtimeSlot !== input.expectedRuntime.runtimeSlot) {
      throw new Error(READ_ERROR);
    }
    handle = page.handle;
    runtimeSlot = page.runtimeSlot;
    page.notifications.forEach(({ id }) => ids.add(id));
    cursor = page.nextCursor;
    if (cursor === null) return { handle, runtimeSlot, ids, badge: page.badge };
    if (cursors.has(cursor)) throw new Error(READ_ERROR);
    cursors.add(cursor);
  }
  throw new Error(READ_ERROR);
}

export async function recordNotificationOpened(gatewayUrl: string, token: string, id: string): Promise<void> {
  const errorMessage = "Opening notification could not be recorded.";
  await fetchAuthenticatedResponse({
    url: buildGatewayRequestUrl(gatewayUrl, `/api/notifications/${id}/opened`),
    token,
    method: "POST",
    errorMessage,
    expectedStatuses: [404, 405, 501],
  }, async (response) => {
    if (![204, 404, 405, 501].includes(response.status)) {
      throw new AuthenticatedRequestError(errorMessage, response.status);
    }
  });
}
