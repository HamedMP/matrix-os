import { describe, expect, it } from "vitest";
import { runCalendarAgent } from "../../../../home/apps/calendar/src/agent";
import { aliasFor, setup } from "./agent-fixture";

const CLASH = "Couldn't read me@work.example — times may clash. Refresh to try again.";
const WEEK = { type: "this_week" };

// Outcome: while one connected account's calendars did not load, no answer offers or picks a free time.
// Fault: the agent reads only the accounts that loaded and offers times over the missing account's meetings.
describe("calendar agent: an account whose calendars did not load", () => {
  const cases: Array<[string, (prompt: string) => string]> = [
    ["find_slots", () => JSON.stringify({ intent: "find_slots", window: WEEK })],
    ["propose_times", () => JSON.stringify({ intent: "propose_times", title: "Plan", window: WEEK })],
    ["draft_event, no time", () => JSON.stringify({ intent: "draft_event", title: "Plan", window: WEEK })],
    ["draft_event at 11:00", () => JSON.stringify({ intent: "draft_event", title: "Plan", time: "11:00", window: WEEK })],
    ["reschedule, no time", (prompt) => JSON.stringify({ intent: "reschedule", event: aliasFor(prompt, "1:1 with Sam"), window: WEEK })],
    ["reschedule at 11:00", (prompt) => JSON.stringify({ intent: "reschedule", event: aliasFor(prompt, "1:1 with Sam"), time: "11:00", window: WEEK })],
  ];

  for (const [name, reply] of cases) {
    it(`refuses ${name} and names the account`, async () => {
      const { deps, context } = setup(reply);
      const answer = await runCalendarAgent("find a time", { ...context, unreadAccountsMessage: CLASH }, deps);
      expect(answer.kind).toBe("error");
      expect(answer.text).toBe(CLASH);
      expect(answer.slots).toEqual([]);
    });
  }

  it("still answers when every account was read", async () => {
    const { deps, context } = setup(() => JSON.stringify({ intent: "find_slots", window: WEEK }));
    const answer = await runCalendarAgent("find a time", { ...context, unreadAccountsMessage: null }, deps);
    expect(answer.kind).toBe("slots");
    expect(answer.slots.length).toBeGreaterThan(0);
  });
});
