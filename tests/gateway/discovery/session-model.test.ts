import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultInterviewDraft, SESSION_TRANSITIONS, type SessionState } from "../../../packages/contracts/src/discovery/index.js";
import { runDiscoveryMigrations } from "../../../packages/gateway/src/discovery/database.js";
import { DiscoveryError } from "../../../packages/gateway/src/discovery/errors.js";
import { InterviewService } from "../../../packages/gateway/src/discovery/interview-service.js";
import { ProgrammeService } from "../../../packages/gateway/src/discovery/programme-service.js";
import { interviewScript, SessionService } from "../../../packages/gateway/src/discovery/session-service.js";
import { createTestDb } from "./helpers.js";

/**
 * Model-based test for the session lifecycle (the implementation side of
 * specs/2790-discover-automate/models/DiscoverySession.tla). Random command
 * sequences, including stale revisions, run against the real service on
 * Postgres; after every step the observed state must be reachable from the
 * previous one through SESSION_TRANSITIONS, the programme sees transcripts only
 * after Share, and the revision moves by exactly one per accepted write.
 */
type Command = { kind: "answer" | "pause" | "resume" | "end" | "share" | "delete" | "edit"; stale: boolean };

const commandArb: fc.Arbitrary<Command> = fc.record({
  kind: fc.constantFrom("answer", "pause", "resume", "end", "share", "delete", "edit"),
  stale: fc.boolean(),
});

const draft = { ...defaultInterviewDraft(["Ops"]), title: "Close the month", goals: ["Map it"], topics: [{ id: "close", title: "Closing", required: true, questions: ["First?", "Then?", "Last?"] }] };

describe("session lifecycle model", () => {
  it("only follows the transition table, never exposes unshared content and never loses an update", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(commandArb, { minLength: 1, maxLength: 12 }), async (commands) => {
        const handle = await createTestDb();
        try {
          const db = handle.db as never;
          await runDiscoveryMigrations(db);
          const programmes = new ProgrammeService({ db, ownerId: "o", host: { kind: "creator_computer", label: "x" } });
          const interviews = new InterviewService({ db, hostKey: async () => { throw new DiscoveryError("unavailable"); } });
          const sessions = new SessionService({ db, interviews });
          const { programme } = await programmes.create("o", { title: "P", teams: ["Ops"], weeks: 2 });
          const iv = await interviews.publish(programme.id, (await interviews.create(programme.id, "o", draft)).id, 1);
          const actor = { actorId: "m1", displayName: "Member" };
          await interviews.invite(programme.id, iv.id, { people: [{ kind: "member", actorId: actor.actorId, displayName: actor.displayName, roleLabel: "", teamLabel: "" }], message: "", dueAt: null });
          const card = (await sessions.mine(programme.id, iv.id, actor.actorId)).consentCard;
          let current = await sessions.start(programme.id, iv.id, actor, { cardHash: card.cardHash });
          let deleted = false;

          for (const command of commands) {
            if (deleted) break;
            const before = current;
            const base = command.stale ? before.revision - 1 || 1 : before.revision;
            try {
              switch (command.kind) {
                case "answer": current = await sessions.answer(before.id, actor.actorId, base, "an answer"); break;
                case "pause": current = await sessions.control(before.id, actor.actorId, base, "pause"); break;
                case "resume": current = await sessions.control(before.id, actor.actorId, base, "resume"); break;
                case "end": current = await sessions.control(before.id, actor.actorId, base, "end"); break;
                case "share": current = await sessions.share(before.id, actor.actorId, base, { showName: false, keepAudio: false }); break;
                case "edit": {
                  const seg = before.segments.find((s) => s.speaker === "respondent");
                  if (!seg) continue;
                  current = await sessions.editSegment(before.id, actor.actorId, seg.seq, base, "edited");
                  break;
                }
                case "delete": await sessions.deleteEverything(before.id, actor.actorId); deleted = true; break;
              }
              if (!deleted) {
                if (command.stale && before.revision > 1) throw new Error("a stale base must never write");
                expect(current.revision).toBe(before.revision + 1);
                if (current.state !== before.state) expect(SESSION_TRANSITIONS[before.state as SessionState]).toContain(current.state);
              }
            } catch (error: unknown) {
              if (!(error instanceof DiscoveryError)) throw error;
              current = await sessions.get(before.id, actor.actorId);
              expect(current.revision).toBe(before.revision);
              expect(current.state).toBe(before.state);
            }
            const shared = (await sessions.sharedTranscripts(programme.id, iv.id)).items;
            if (deleted || current.state !== "shared") expect(shared).toEqual([]);
            else expect(shared).toHaveLength(1);
          }
          if (deleted) expect(await handle.db.selectFrom("discovery_transcript_segments").selectAll().execute()).toEqual([]);
          expect(interviewScript(draft)).toHaveLength(3);
        } finally {
          await handle.destroy();
        }
      }),
      { numRuns: 12 },
    );
  }, 240_000);
});
