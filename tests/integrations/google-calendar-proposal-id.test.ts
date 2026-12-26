import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { GOOGLE_CALENDAR_SCHEDULING_WRITE_ACTIONS } from "../../packages/gateway/src/integrations/google-calendar-scheduling.js";
import { executeIntegrationAction } from "../../packages/gateway/src/integrations/action-execution.js";
import { integrationActionFailure } from "../../packages/gateway/src/integrations/call-outcome.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import type { ServiceDefinition } from "../../packages/gateway/src/integrations/types.js";

/**
 * Spec 2788 (C4): a calendar proposal is added exactly once. The create carries a
 * caller-chosen event id, so Google refuses a second insert of the same proposal.
 */
const SERVICE = "google_calendar";
const writes = GOOGLE_CALENDAR_SCHEDULING_WRITE_ACTIONS[SERVICE]!;
const create = writes.create_event_with_attendees!;
const timed = { summary: "Kickoff", start: "2026-10-19T10:00:00Z", end: "2026-10-19T10:30:00Z", sendUpdates: "all" };
const ID = "mp0123456789abcdef0123456789abcdef";

function run(actionId: string, params: Record<string, unknown>, proxyPost = vi.fn(async () => ({ id: ID }) as unknown)) {
  const client = { proxyPost, proxyPatch: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient;
  const action = writes[actionId]!;
  const result = executeIntegrationAction({ pipedream: client, externalUserId: "owner",
    connection: { pipedream_account_id: "account" }, def: { id: SERVICE, actions: writes } as ServiceDefinition,
    actionDef: action, serviceId: SERVICE, actionId, params });
  return { proxyPost, result };
}

describe("Google Calendar create with a proposal id", () => {
  it("sends the event id and the proposal id as a private extended property", async () => {
    const params = { ...timed, id: ID, proposalId: "agent:row-42" };
    for (const key of ["id", "proposalId"]) expect(create.params[key], key).toMatchObject({ type: "string", required: false });
    const { proxyPost, result } = run("create_event_with_attendees", params);
    await result;
    expect(proxyPost).toHaveBeenCalledTimes(1);
    expect(proxyPost.mock.calls[0]![0]).toStrictEqual({
      externalUserId: "owner", accountId: "account",
      url: "https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all&conferenceDataVersion=1",
      body: {
        summary: "Kickoff",
        start: { dateTime: "2026-10-19T10:00:00Z" }, end: { dateTime: "2026-10-19T10:30:00Z" },
        id: ID,
        extendedProperties: { private: { matrixProposalId: "agent:row-42" } },
      },
    });
  });

  it.each([
    ["an id outside base32hex", { id: "mpWXYZ0123" }],
    ["an id with a path", { id: "abcde/../x" }],
    ["an id shorter than Google allows", { id: "ab12" }],
    ["an id longer than the bound", { id: "a".repeat(65) }],
    ["a non-string id", { id: 12345 }],
    ["an empty proposal id", { proposalId: "" }],
    ["a proposal id with a control character", { proposalId: "agent:row\n42" }],
    ["a proposal id longer than the bound", { proposalId: "p".repeat(257) }],
    ["raw extended properties", { extendedProperties: { private: { other: "x" } } }],
  ])("refuses %s before any provider call", async (_name, extra) => {
    expect(create.paramsSchema!.safeParse({ ...timed, ...extra }).success).toBe(false);
    const { proxyPost, result } = run("create_event_with_attendees", { ...timed, ...extra });
    await expect(result).rejects.toThrow("Invalid action parameters");
    expect(proxyPost).not.toHaveBeenCalled();
  });

  it("does not let an update choose an event id or a proposal id", () => {
    const update = writes.update_event_details!;
    expect(update.paramsSchema!.safeParse({ eventId: "evt", sendUpdates: "none", summary: "x" }).success).toBe(true);
    expect(update.paramsSchema!.safeParse({ eventId: "evt", sendUpdates: "none", summary: "x", id: ID }).success).toBe(false);
    expect(update.paramsSchema!.safeParse({ eventId: "evt", sendUpdates: "none", summary: "x", proposalId: "agent:1" }).success).toBe(false);
  });

  // The adapter reconciles a refused duplicate by reading the event, so the refusal
  // must reach it as a plain failure: never as "choose an account" (409) and never
  // with Google's text.
  it("reports Google's duplicate-id refusal as a generic failure", async () => {
    const duplicate = Object.assign(new Error("The requested identifier already exists. owner@example.com"), { statusCode: 409 });
    const { result } = run("create_event_with_attendees", { ...timed, id: ID }, vi.fn(async () => { throw duplicate; }));
    const error: unknown = await result.catch((caught: unknown) => caught);
    expect(error).toBe(duplicate);
    const app = new Hono();
    app.get("/", c => integrationActionFailure(c, error, SERVICE, "create_event_with_attendees"));
    const response = await app.request("/");
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Integration call failed" });
  });
});
