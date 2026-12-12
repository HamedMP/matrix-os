import { describe, expect, it } from "vitest";
import { extractPeople } from "../../../../packages/gateway/src/brain/extract/people.js";
import { extractImportantDates, extractRecurring } from "../../../../packages/gateway/src/brain/extract/dates.js";
import type { SourceDoc } from "../../../../packages/gateway/src/brain/extract/types.js";

let n = 0;
const doc = (partial: Partial<SourceDoc>): SourceDoc => ({
  itemId: `item:${++n}`, kind: "email", direction: "received", from: { address: "me@example.com", name: "Me" }, to: [],
  subject: "", date: "2026-11-01T09:00:00.000Z", snippet: "", ...partial,
});
const sent = (to: string, name: string | null, date: string) => doc({ direction: "sent", to: [{ address: to, name }], date: `${date}T09:00:00.000Z` });

describe("people from mail you send (S-2c)", () => {
  it("proposes someone you wrote to at least 3 times, never no-reply or yourself", () => {
    const docs = [
      sent("sam@friends.org", "Sam Lee", "2026-01-02"), sent("sam@friends.org", "Sam Lee", "2026-03-02"), sent("SAM@friends.org", null, "2026-05-02"),
      sent("mia@family.net", "Mia", "2026-02-02"), sent("mia@family.net", "Mia", "2026-04-02"),
      sent("no-reply@shop.com", null, "2026-01-02"), sent("no-reply@shop.com", null, "2026-02-02"), sent("no-reply@shop.com", null, "2026-03-02"),
      sent("me@example.com", "Me", "2026-01-02"), sent("me@example.com", "Me", "2026-02-02"), sent("me@example.com", "Me", "2026-03-02"),
    ];
    const people = extractPeople(docs, { ownAddresses: ["me@example.com"] });
    expect(people.map((p) => p.data)).toEqual([{ name: "Sam Lee", email: "sam@friends.org", relation: null, sentCount: 3 }]);
    expect(people[0]!.evidence.map((e) => e.kind)).toEqual(["sent_mail", "sent_mail", "sent_mail"]);
    expect(people[0]!.key).toBe("person:sam@friends.org");
  });
});

describe("important dates and recurring events", () => {
  it("finds birthdays from calendar entries and from text, with the person", () => {
    const dates = extractImportantDates([
      doc({ kind: "calendar", subject: "Mia's birthday", date: "2026-03-14T00:00:00.000Z" }),
      doc({ kind: "note", subject: "Family", snippet: "Theo's birthday is on 2 May. Our anniversary: June 20." }),
      doc({ kind: "note", subject: "Shopping", snippet: "Buy milk on 3 May" }),
    ]);
    expect(dates.map((d) => d.data).sort((a, b) => a.month - b.month)).toEqual([
      { label: "Mia's birthday", person: "Mia", kind: "birthday", month: 3, day: 14, year: null },
      { label: "Theo's birthday", person: "Theo", kind: "birthday", month: 5, day: 2, year: null },
      { label: "Anniversary", person: null, kind: "anniversary", month: 6, day: 20, year: null },
    ]);
  });

  it("proposes a weekly event after three weekly occurrences, with its next time", () => {
    const at = (day: string) => doc({ kind: "calendar", subject: "Football practice", date: `2026-11-${day}T17:00:00.000Z` });
    const found = extractRecurring([at("03"), at("10"), at("17")]);
    expect(found.map((r) => r.data)).toEqual([{ title: "Football practice", cadence: "weekly", weekday: 2, nextAt: "2026-11-24T17:00:00.000Z" }]);
    expect(extractRecurring([at("03"), at("10")])).toEqual([]);
  });
});

describe("Greptile #4207 date and cap fixes", () => {
  it("recognises multi-word names before 's birthday", () => {
    const dates = extractImportantDates([
      doc({ kind: "calendar", subject: "Mia Park's birthday", date: "2026-03-14T00:00:00.000Z" }),
      doc({ kind: "note", subject: "x", snippet: "Theo van Dijk's birthday is on 2 May." }),
    ]);
    expect(dates.map((d) => d.data.person).sort()).toEqual(["Mia Park", "Theo van Dijk"]);
  });

  it("bounds recipients per message", () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ address: `p${i}@x.org`, name: null }));
    const docs = [1, 2, 3].map((m) => doc({ direction: "sent", to: many, date: `2026-0${m}-02T09:00:00.000Z` }));
    expect(extractPeople(docs).length).toBeLessThanOrEqual(100);
  });
});

describe("Greptile #4207 second review", () => {
  it("keeps lowercase names", () => {
    const dates = extractImportantDates([
      doc({ kind: "calendar", subject: "mia's birthday", date: "2026-03-14T00:00:00.000Z" }),
      doc({ kind: "note", subject: "x", snippet: "theo's birthday is on 2 May." }),
    ]);
    expect(dates.map((d) => d.data.person).sort()).toEqual(["mia", "theo"]);
  });

  it("keeps the newest weekly occurrences when a title has very many", () => {
    const at = (i: number) => doc({ kind: "calendar", subject: "Standup", date: new Date(Date.UTC(2010, 0, 5) + i * 7 * 86_400_000).toISOString() });
    const found = extractRecurring(Array.from({ length: 700 }, (_, i) => at(i)));
    expect(found[0]!.data.nextAt).toBe(new Date(Date.UTC(2010, 0, 5) + 700 * 7 * 86_400_000).toISOString());
  });
});
