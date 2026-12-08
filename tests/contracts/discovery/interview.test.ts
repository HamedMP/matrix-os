import { describe, expect, it } from "vitest";
import {
  defaultInterviewDraft,
  InterviewDraftSchema,
  InvitationBatchSchema,
  orderTopics,
  PublishableInterviewSchema,
  publishBlockers,
  remindEligibility,
} from "../../../packages/contracts/src/discovery/interview.js";

const topic = (id: string, required = true) => ({ id, title: `Topic ${id}`, required, questions: [] });

describe("interview contracts (R4, R5)", () => {
  it("bounds goals to 10 and topics to 12, with at most 8 questions each", () => {
    const draft = defaultInterviewDraft(["Finance"]);
    expect(InterviewDraftSchema.safeParse({ ...draft, goals: Array.from({ length: 11 }, (_, i) => `g${i}`) }).success).toBe(false);
    expect(InterviewDraftSchema.safeParse({ ...draft, topics: Array.from({ length: 13 }, (_, i) => topic(`t${i}`)) }).success).toBe(false);
    expect(InterviewDraftSchema.safeParse({ ...draft, topics: [{ ...topic("a"), questions: Array.from({ length: 9 }, () => "q") }] }).success).toBe(false);
    expect(InterviewDraftSchema.safeParse({ ...draft, topics: [topic("a"), topic("a")] }).success).toBe(false);
  });

  it("locks employee review on and the length between 5 and 30 minutes", () => {
    const draft = defaultInterviewDraft([]);
    expect(InterviewDraftSchema.safeParse({ ...draft, privacy: { employeeReviewsTranscript: false, keepAudioOnHost: true } }).success).toBe(false);
    expect(InterviewDraftSchema.safeParse({ ...draft, interviewer: { ...draft.interviewer, maxMinutes: 31 } }).success).toBe(false);
    expect(InterviewDraftSchema.safeParse({ ...draft, interviewer: { ...draft.interviewer, maxMinutes: 4 } }).success).toBe(false);
  });

  it("allows an incomplete draft but publishes only with a title, a goal and a topic", () => {
    const draft = defaultInterviewDraft(["Finance"]);
    expect(InterviewDraftSchema.safeParse(draft).success).toBe(true);
    expect(publishBlockers(draft)).toEqual(["basics", "goals", "topics"]);
    const ready = { ...draft, title: "How we pay suppliers", goals: ["Map every step"], topics: [topic("receiving")] };
    expect(publishBlockers(ready)).toEqual([]);
    expect(PublishableInterviewSchema.safeParse(ready).success).toBe(true);
  });

  it("asks required topics first, keeping their order", () => {
    expect(orderTopics([topic("a", false), topic("b"), topic("c", false), topic("d")]).map((t) => t.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("caps an invitation batch at 100 people and the message at 1,000 characters", () => {
    const person = { kind: "external" as const, email: "A@Acme.example", roleLabel: "AP clerk", teamLabel: "Finance" };
    const parsed = InvitationBatchSchema.parse({ people: [person] });
    expect(parsed.people[0]).toMatchObject({ email: "a@acme.example" });
    expect(InvitationBatchSchema.safeParse({ people: Array.from({ length: 101 }, () => person) }).success).toBe(false);
    expect(InvitationBatchSchema.safeParse({ people: [person], message: "x".repeat(1001) }).success).toBe(false);
    expect(InvitationBatchSchema.safeParse({ people: [{ ...person, email: "not-an-email" }] }).success).toBe(false);
  });

  it("allows at most 2 reminders, 24 h apart, to open invitations only", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    const base = { status: "invited" as const, remindCount: 0, lastRemindedAt: null, invitedAt: "2026-12-08T12:00:00Z" };
    expect(remindEligibility(base, now)).toBe("ok");
    expect(remindEligibility({ ...base, invitedAt: "2026-12-10T00:00:00Z" }, now)).toBe("too_soon");
    expect(remindEligibility({ ...base, remindCount: 2 }, now)).toBe("limit");
    expect(remindEligibility({ ...base, status: "done" }, now)).toBe("not_open");
    expect(remindEligibility({ ...base, remindCount: 1, lastRemindedAt: "2026-12-10T06:00:00Z" }, now)).toBe("too_soon");
  });
});
