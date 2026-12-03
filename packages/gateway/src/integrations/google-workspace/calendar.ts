import { appIntegrationReplyBytes, MAX_APP_CAPABILITY_BYTES } from "@matrix-os/contracts";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { validateActionParams } from "../parameter-validation.js";
import { getService } from "../registry.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "./provider-response.js";
import type { GoogleWorkspaceActionInput, GoogleWorkspaceCredential } from "./types.js";

const serviceId = "google_calendar";
const apiOrigin = "https://www.googleapis.com";
const deadlineMs = 10_000;

const calendarListScope = "https://www.googleapis.com/auth/calendar.calendarlist.readonly";
const eventsScope = "https://www.googleapis.com/auth/calendar.events";
const availabilityScope = "https://www.googleapis.com/auth/calendar.events.freebusy";
export const GOOGLE_CALENDAR_SCOPES = [calendarListScope, eventsScope, availabilityScope] as const;

class CalendarRequestError extends Error {
  constructor(readonly statusCode = 502, readonly headers?: { "retry-after": string }) {
    super("Calendar request unavailable");
  }
}

function providerFailure(response: Response): CalendarRequestError {
  discardGoogleWorkspaceBody(response.body);
  const status = [400, 401, 403, 404, 410, 412, 429].includes(response.status) ? response.status : 502;
  const retryAfter = response.headers.get("retry-after");
  return new CalendarRequestError(status,
    status === 429 && retryAfter && /^\d{1,8}$/.test(retryAfter) ? { "retry-after": retryAfter } : undefined);
}

function scopeFor(actionId: string): string {
  if (actionId === "list_calendars") return calendarListScope;
  if (actionId === "free_busy") return availabilityScope;
  return eventsScope;
}

/** Dispatches only actions already declared in the production Calendar registry. */
export function createGoogleCalendarAction(options: { fetcher?: typeof fetch } = {}) {
  const fetcher = options.fetcher ?? fetch;
  return async (credential: GoogleWorkspaceCredential, input: GoogleWorkspaceActionInput): Promise<{ data: unknown }> => {
    const { actionId, params = {} } = input;
    const actions = getService(serviceId)?.actions;
    if (!actions || !Object.hasOwn(actions, actionId)) throw new CalendarRequestError(400);
    const action = actions[actionId]!;
    const api = action.directApi;
    if (!api || !validateActionParams(action, params).valid) throw new CalendarRequestError(400);
    if (!credential.scopes.includes(scopeFor(actionId))) throw new CalendarRequestError(403);

    const target = new URL(typeof api.url === "function" ? api.url(params) : api.url);
    if (target.origin !== apiOrigin || !target.pathname.startsWith("/calendar/v3/") ||
      target.username || target.password || target.hash) throw new CalendarRequestError(400);
    for (const [name, value] of Object.entries(api.mapParams?.(params) ?? {})) target.searchParams.set(name, value);

    const headers = new Headers(api.staticHeaders);
    headers.set("Authorization", `Bearer ${credential.accessToken}`);
    headers.set("Accept", "application/json");
    const ifMatch = api.ifMatch?.(params);
    if (ifMatch !== undefined) headers.set("If-Match", ifMatch);
    const body = api.mapBody && JSON.stringify(api.mapBody(params));
    if (body !== undefined) {
      if (Buffer.byteLength(body) > MAX_APP_CAPABILITY_BYTES) throw new CalendarRequestError(400);
      headers.set("Content-Type", "application/json");
    }

    const deadline = AbortSignal.timeout(deadlineMs);
    const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    // Caller cancellation can stop admission. A dispatched write has its own deadline.
    const signal = action.risk === "read" ? admission : deadline;
    if (input.beforeSend) await withinIntegrationDeadline(input.beforeSend, admission);
    const response = await withinIntegrationDeadline(() => {
      admission.throwIfAborted();
      return fetcher(target.href, { method: api.method, headers, body, redirect: "error", signal });
    }, signal);
    if (!response.ok) throw providerFailure(response);
    if (response.status === 204 && api.method === "DELETE") return { data: { ok: true } };

    const data = await readGoogleWorkspaceJson(response, appIntegrationReplyBytes(serviceId, actionId), signal);
    if (data === null || typeof data !== "object" || Array.isArray(data)) throw new CalendarRequestError();
    return { data };
  };
}
