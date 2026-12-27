import { describe, expect, it, vi } from "vitest";
import { appIntegrationReplyBytes } from "@matrix-os/contracts";
import { createGoogleCalendarAction } from "../../packages/gateway/src/integrations/google-workspace/calendar.js";
import { getService } from "../../packages/gateway/src/integrations/registry.js";

const origin = "https://www.googleapis.com/calendar/v3";
const calendarPath = `${origin}/calendars/team%23ops%40group.calendar.google.com/events`;
const calendarId = "team#ops@group.calendar.google.com";
const credential = {
  accessToken: "matrix-owned-calendar-fixture",
  scopes: ["calendar.calendarlist.readonly", "calendar.events", "calendar.events.freebusy"]
    .map(scope => `https://www.googleapis.com/auth/${scope}`),
};
const time = { start: "2026-12-03T10:00:00Z", end: "2026-12-03T11:00:00Z" };
const range = { timeMin: time.start, timeMax: time.end };
const cases = {
  list_calendars: [{ pageToken: "page+/=", maxResults: 50 }, "GET",
    `${origin}/users/me/calendarList?maxResults=50&pageToken=page%2B%2F%3D`],
  list_events: [{ calendarId, pageToken: "page+/=", maxResults: 30, ...range }, "GET",
    `${calendarPath}?singleEvents=true&orderBy=startTime&maxResults=30&pageToken=page%2B%2F%3D&timeMin=2026-12-03T10%3A00%3A00Z&timeMax=2026-12-03T11%3A00%3A00Z`],
  get_event: [{ calendarId, eventId: "evt" }, "GET", `${calendarPath}/evt`],
  free_busy: [{ items: ["primary", "guest@example.test"], ...range }, "POST", `${origin}/freeBusy`,
    { ...range, items: [{ id: "primary" }, { id: "guest@example.test" }] }],
  create_event: [{ calendarId, summary: "Planning", ...time }, "POST", calendarPath,
    { summary: "Planning", start: { dateTime: time.start }, end: { dateTime: time.end } }],
  update_event: [{ calendarId, eventId: "evt", summary: "Planning" }, "PATCH", `${calendarPath}/evt`, { summary: "Planning" }],
  create_event_with_attendees: [{ calendarId, summary: "Planning", ...time, sendUpdates: "all",
    attendees: [{ email: "guest@example.test" }] }, "POST", `${calendarPath}?sendUpdates=all&conferenceDataVersion=1`,
    { summary: "Planning", start: { dateTime: time.start }, end: { dateTime: time.end }, attendees: [{ email: "guest@example.test" }] }],
  update_event_details: [{ calendarId, eventId: "evt", summary: "Planning", sendUpdates: "none", etag: '"1234567"' },
    "PATCH", `${calendarPath}/evt?sendUpdates=none&conferenceDataVersion=1`, { summary: "Planning" }],
  delete_event: [{ calendarId, eventId: "evt", sendUpdates: "none" }, "DELETE", `${calendarPath}/evt?sendUpdates=none`],
  respond_event: [{ calendarId, eventId: "evt", selfEmail: "owner@example.test", response: "accepted", sendUpdates: "all" },
    "PATCH", `${calendarPath}/evt?sendUpdates=all`, { attendeesOmitted: true,
      attendees: [{ email: "owner@example.test", responseStatus: "accepted" }] }],
} satisfies Record<string, [Record<string, unknown>, string, string, Record<string, unknown>?]>;

describe("Matrix-owned Calendar actions", () => {
  it("covers the existing Calendar catalog without changing published actions", () => {
    expect(Object.keys(cases).sort()).toEqual(Object.keys(getService("google_calendar")!.actions).sort());
  });

  it.each(Object.entries(cases))("runs %s directly with the selected grant", async (actionId, [params, method, url, body]) => {
    const data = actionId === "delete_event" ? { ok: true } : { id: "evt", nextPageToken: "next+/=" };
    const beforeSend = vi.fn(async () => {});
    const fetcher = vi.fn<typeof fetch>(async () => {
      expect(beforeSend).toHaveBeenCalledOnce();
      return actionId === "delete_event" ? new Response(null, { status: 204 }) : Response.json(data);
    });
    const call = createGoogleCalendarAction({ fetcher });

    await expect(call(credential, { actionId, params, beforeSend })).resolves.toEqual({ data });
    expect(fetcher).toHaveBeenCalledOnce();
    const [target, init] = fetcher.mock.calls[0]!;
    expect(String(target)).toBe(url);
    expect(init).toMatchObject({ method, redirect: "error", signal: expect.any(AbortSignal) });
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer matrix-owned-calendar-fixture");
    expect(headers.get("content-type")).toBe(body ? "application/json" : null);
    expect(headers.get("if-match")).toBe(actionId === "update_event_details" ? '"1234567"' : null);
    if (body) expect(JSON.parse(String(init?.body))).toEqual(body);
    else expect(init?.body).toBeUndefined();
  });

  it("rejects unregistered actions, invalid parameters and insufficient grants before dispatch", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const call = createGoogleCalendarAction({ fetcher });

    await expect(call(credential, { actionId: "__proto__" })).rejects.toMatchObject({ statusCode: 400 });
    await expect(call(credential, { actionId: "list_events", params: { calendarId: "../other" } })).rejects.toMatchObject({ statusCode: 400 });
    await expect(call({ ...credential, scopes: [] }, { actionId: "delete_event", params: cases.delete_event[0] }))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not send a Calendar write after its authorization check is canceled", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const call = createGoogleCalendarAction({ fetcher });
    const controller = new AbortController();
    const beforeSend = async () => { controller.abort(); };

    await expect(call(credential, { actionId: "create_event", params: cases.create_event[0], beforeSend,
      signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("keeps waiting for a dispatched Calendar write when the caller disconnects", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      controller.abort();
      init?.signal?.throwIfAborted();
      return Response.json({ id: "confirmed-event" });
    });
    const call = createGoogleCalendarAction({ fetcher });

    await expect(call(credential, { actionId: "create_event", params: cases.create_event[0], signal: controller.signal }))
      .resolves.toEqual({ data: { id: "confirmed-event" } });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([412, 429])("returns a safe %i status without replaying an event update", async status => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ secretDetails: "private event contents" }, {
      status, headers: { "Retry-After": "17", "x-provider-detail": "private event contents" },
    }));
    const call = createGoogleCalendarAction({ fetcher });

    await expect(call(credential, { actionId: "update_event_details", params: cases.update_event_details[0] }))
      .rejects.toMatchObject({ statusCode: status,
        headers: status === 429 ? { "retry-after": "17" } : undefined,
        message: "Calendar request unavailable" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("rejects a streamed Calendar reply above the bridge limit even with a small declared length", async () => {
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(appIntegrationReplyBytes("google_calendar", "list_events") + 1));
      },
      cancel() { canceled = true; },
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(stream, { headers: { "Content-Length": "2" } }));
    const call = createGoogleCalendarAction({ fetcher });

    await expect(call(credential, { actionId: "list_events" })).rejects.toThrow("Google Workspace reply unavailable");
    expect(canceled).toBe(true);
  });
});
