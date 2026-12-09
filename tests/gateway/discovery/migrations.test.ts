import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/index.js";
import { DISCOVERY_MIGRATIONS, runDiscoveryMigrations } from "../../../packages/gateway/src/discovery/database.js";
import { listReleasedTranscripts } from "../../../packages/gateway/src/discovery/session-publication.js";
import { createTestDb } from "./helpers.js";

describe("discovery migrations (owner Postgres)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  beforeEach(async () => { handle = await createTestDb(); });
  afterEach(async () => handle.destroy());

  it("applies every version once and records it", async () => {
    expect(await runDiscoveryMigrations(handle.db)).toEqual(DISCOVERY_MIGRATIONS.map((m) => m.version));
    expect(await runDiscoveryMigrations(handle.db)).toEqual([]);
    const rows = await handle.db.selectFrom("discovery_schema_migrations").select("version").execute();
    expect(rows.map((row) => row.version)).toEqual(DISCOVERY_MIGRATIONS.map((m) => m.version));
  });

  describe("forward upgrade from the session schemas the draft has shipped", () => {
    type Era = "original" | "stripped" | "round_four";
    const version = (n: number) => DISCOVERY_MIGRATIONS.find((m) => m.version === n)!;
    const key = (prefix: string, n: number) => `${prefix}_${"a".repeat(25)}${"abcdefgh"[n]}`;
    const pid = key("dpg", 0);
    const iid = key("div", 0);
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute));
    const draft = { ...defaultInterviewDraft(["Finance"]), title: "Paying suppliers", goals: ["Map it"], topics: [{ id: "receiving", title: "Receiving", required: true, questions: ["Where does an invoice arrive?"] }] };
    draft.interviewer = { ...draft.interviewer, maxMinutes: 20 };

    /** Version 3 as each earlier head created it. */
    const sessionsV3 = (era: Era) => ({
      version: 3,
      up: async (trx: any) => {
        await version(3).up(trx);
        if (era === "original") await sql`ALTER TABLE discovery_interview_sessions DROP COLUMN max_minutes`.execute(trx);
        if (era !== "round_four") return;
        await sql`
          ALTER TABLE discovery_interview_sessions
            ADD COLUMN released_at TIMESTAMPTZ,
            ADD COLUMN released_attribution TEXT CHECK (char_length(released_attribution) BETWEEN 1 AND 160),
            ADD CHECK ((released_at IS NULL) = (released_attribution IS NULL)),
            ADD CHECK (released_at IS NULL OR state = 'shared')
        `.execute(trx);
        await sql`CREATE INDEX idx_discovery_sessions_pending_release ON discovery_interview_sessions(interview_id, show_name, id) WHERE state = 'shared' AND released_at IS NULL`.execute(trx);
        await sql`
          ALTER TABLE discovery_consents
            DROP CONSTRAINT discovery_consents_decision_check,
            ADD CHECK (decision IN ('agreed', 'declined', 'withdrawn', 'shared')),
            ADD COLUMN show_name BOOLEAN,
            ADD COLUMN keep_audio BOOLEAN,
            ADD CHECK ((decision = 'shared') = (show_name IS NOT NULL)),
            ADD CHECK ((decision = 'shared') = (keep_audio IS NOT NULL))
        `.execute(trx);
      },
    });

    /** One active interview and four shared ones, as that head would have stored them. */
    async function install(era: Era) {
      // The round-four head ended at version 3. The other two also recorded the reminder repair.
      await runDiscoveryMigrations(handle.db, [version(1), version(2), sessionsV3(era), ...(era === "round_four" ? [] : [version(4)])]);
      const db = handle.db;
      await db.insertInto("discovery_programmes").values({ id: pid, owner_id: "owner_1", title: "Finance", purpose: "", teams: JSON.stringify(["Finance"]), weeks: 6, status: "active", host_kind: "creator_computer", host_label: "this computer", created_by: "owner_1", started_at: at(0), created_at: at(0), updated_at: at(0) }).execute();
      await db.insertInto("discovery_interviews").values({ id: iid, programme_id: pid, status: "published", revision: 2, draft: JSON.stringify(draft), created_by: "owner_1", created_at: at(0), updated_at: at(0), published_at: at(0) }).execute();
      for (let n = 0; n < 5; n += 1) {
        const shared = n > 0;
        const released = era === "round_four" && n > 0 && n < 4;
        await db.insertInto("discovery_participants").values({ id: key("dpt", n), programme_id: pid, kind: "member", actor_id: `member_${n}`, email_hmac: null, email_enc: null, display_name: `Person ${n}`, role_label: "Clerk", team_label: "Finance", created_at: at(0) }).execute();
        await db.insertInto("discovery_invitations").values({
          id: key("dinv", n), programme_id: pid, interview_id: iid, participant_id: key("dpt", n), invited_at: at(0), updated_at: at(n),
          ...(released || (shared && era !== "round_four") ? { status: "done", progress: "Done" } : { status: "in_progress", progress: shared ? "Finished · reviewing" : "Answering" }),
        }).execute();
        await db.insertInto("discovery_interview_sessions").values({
          id: key("dss", n), programme_id: pid, interview_id: iid, invitation_id: key("dinv", n), participant_id: key("dpt", n),
          state: shared ? "shared" : "active", mode: "text", question_index: shared ? 1 : 0, revision: 3, show_name: false, keep_audio: false,
          started_at: at(1), last_active_at: at(n + 1), ended_at: shared ? at(n + 1) : null, shared_at: shared ? at(n + 10) : null, created_at: at(1), updated_at: at(n + 10),
          ...(era === "original" ? {} : { max_minutes: 20 }),
          ...(released ? { released_at: at(13), released_attribution: "Clerk, Finance" } : {}),
        }).execute();
        await db.insertInto("discovery_consents").values({ programme_id: pid, participant_id: key("dpt", n), subject: iid, decision: "agreed", policy_version: "2026-12-01", text_sha256: "a".repeat(64), channel: "matrix", at: at(1) }).execute();
        if (shared && era === "round_four") {
          await db.insertInto("discovery_consents").values({ programme_id: pid, participant_id: key("dpt", n), subject: key("dss", n), decision: "shared", policy_version: "2026-12-01", text_sha256: "b".repeat(64), channel: "matrix", at: at(n + 10), show_name: false, keep_audio: n === 2 }).execute();
        }
      }
      const snapshot = async (table: string, order: string) => db.selectFrom(table).selectAll().orderBy(order).execute();
      return {
        consents: await snapshot("discovery_consents", "id"),
        invitations: (await snapshot("discovery_invitations", "id")).map(({ id, status, progress }) => ({ id, status, progress })),
      };
    }
    const sessions = () => handle.db.selectFrom("discovery_interview_sessions").select(["id", "state", "max_minutes", "released_at", "released_attribution"]).orderBy("id").execute();
    const invitations = async () => (await handle.db.selectFrom("discovery_invitations").select(["id", "status", "progress"]).orderBy("id").execute());

    it("upgrades the stripped schema and keeps shares without a release record private", async () => {
      const before = await install("stripped");
      await expect(sql`SELECT released_at FROM discovery_interview_sessions`.execute(handle.db)).rejects.toThrow();
      expect(await runDiscoveryMigrations(handle.db)).toEqual(DISCOVERY_MIGRATIONS.map((m) => m.version).filter((v) => v > 4));
      // Nothing recorded how these were shown to the organiser, so nothing is published for them.
      expect((await sessions()).map(({ released_at, released_attribution }) => [released_at, released_attribution])).toEqual(Array(5).fill([null, null]));
      // What the roster already showed by name and what people agreed to are left as they were.
      expect(await invitations()).toEqual(before.invitations);
      expect(await handle.db.selectFrom("discovery_consents").selectAll().orderBy("id").execute()).toEqual(before.consents.map((row) => ({ ...row, show_name: null, keep_audio: null })));
      expect((await sessions())[0]).toMatchObject({ state: "active", max_minutes: 20 });
      // The share decision and its choices are accepted afterwards, and only together.
      const consent = { programme_id: pid, participant_id: key("dpt", 1), subject: key("dss", 1), decision: "shared", policy_version: "2026-12-08", text_sha256: "c".repeat(64), channel: "matrix", at: at(30) };
      await expect(handle.db.insertInto("discovery_consents").values(consent).execute()).rejects.toThrow();
      await handle.db.insertInto("discovery_consents").values({ ...consent, show_name: false, keep_audio: false }).execute();
    });

    it("upgrades the round-four schema and preserves its release assignments and consent choices", async () => {
      const before = await install("round_four");
      const released = await sessions();
      expect(await runDiscoveryMigrations(handle.db)).toEqual(DISCOVERY_MIGRATIONS.map((m) => m.version).filter((v) => v > 3));
      expect(await sessions()).toEqual(released);
      expect(released.map(({ released_attribution }) => released_attribution)).toEqual([null, "Clerk, Finance", "Clerk, Finance", "Clerk, Finance", null]);
      expect(await handle.db.selectFrom("discovery_consents").selectAll().orderBy("id").execute()).toEqual(before.consents);
      expect(await invitations()).toEqual(before.invitations);
      // Every share counts as a completion from when it was made, released or not.
      const completed = await handle.db.selectFrom("discovery_invitations").select("completed_at").orderBy("id").execute();
      expect(completed.map((row) => row.completed_at)).toEqual([null, at(11), at(12), at(13), at(14)]);
      const index = await sql<{ n: string }>`SELECT count(*)::text AS n FROM pg_indexes WHERE indexname = 'idx_discovery_sessions_pending_release'`.execute(handle.db);
      expect(index.rows[0]!.n).toBe("1");
    });

    it("keeps a round-four release on record but serves it as aggregate evidence, because its cohort was never verified", async () => {
      await install("round_four");
      const released = await sessions();
      await runDiscoveryMigrations(handle.db);
      // That head counted organisers and named its three authors done in the same step.
      expect(await listReleasedTranscripts(handle.db as never, pid, iid, null)).toEqual({ items: [], nextCursor: null, aggregate: { completed: 3, minimumGroup: 3 } });
      expect(await sessions()).toEqual(released);
      expect(released.filter(({ released_at }) => released_at !== null)).toHaveLength(3);
    });

    /** Version 5 as 5ac5a282e1 shipped it: a session with no stored length limit got five minutes. */
    const firstV5 = {
      version: 5,
      up: async (trx: any) => {
        await sql`
          ALTER TABLE discovery_interview_sessions
            ADD COLUMN IF NOT EXISTS max_minutes INTEGER NOT NULL DEFAULT 5 CHECK (max_minutes BETWEEN 5 AND 30),
            ADD COLUMN released_at TIMESTAMPTZ,
            ADD COLUMN released_attribution TEXT CHECK (char_length(released_attribution) BETWEEN 1 AND 160),
            ADD CONSTRAINT discovery_release_fields CHECK ((released_at IS NULL) = (released_attribution IS NULL)),
            ADD CONSTRAINT discovery_release_state CHECK (released_at IS NULL OR state = 'shared')
        `.execute(trx);
        await sql`CREATE INDEX idx_discovery_sessions_pending_release ON discovery_interview_sessions(interview_id, show_name, id) WHERE state = 'shared' AND released_at IS NULL`.execute(trx);
        await sql`
          WITH ranked AS (
            SELECT s.id, s.interview_id, s.shared_at, s.show_name, p.display_name,
              count(*) OVER (PARTITION BY s.interview_id) AS total,
              count(*) OVER (PARTITION BY s.interview_id, s.show_name) AS same_visibility,
              (row_number() OVER (PARTITION BY s.interview_id, s.show_name ORDER BY s.shared_at, s.id) - 1) AS position
            FROM discovery_interview_sessions s
            JOIN discovery_participants p ON p.id = s.participant_id
            WHERE s.state = 'shared'
          ), eligible AS (
            SELECT *, max(shared_at) OVER (PARTITION BY interview_id, show_name, position / 3) AS group_date
            FROM ranked
            WHERE total >= 3 AND (show_name OR position < same_visibility - same_visibility % 3)
          )
          UPDATE discovery_interview_sessions AS s SET
            released_at = CASE WHEN e.show_name THEN e.shared_at ELSE e.group_date END,
            released_attribution = CASE WHEN e.show_name THEN coalesce(nullif(trim(e.display_name), ''), 'a participant') ELSE 'a participant' END
          FROM eligible e WHERE s.id = e.id
        `.execute(trx);
        await sql`
          UPDATE discovery_invitations AS i SET status = 'in_progress', progress = 'Finished · reviewing'
          FROM discovery_interview_sessions s
          WHERE i.id = s.invitation_id AND i.status = 'done' AND s.state = 'shared' AND s.released_at IS NULL
        `.execute(trx);
        await sql`
          ALTER TABLE discovery_consents
            DROP CONSTRAINT IF EXISTS discovery_consents_decision_check,
            ADD COLUMN show_name BOOLEAN,
            ADD COLUMN keep_audio BOOLEAN,
            ADD CONSTRAINT discovery_consents_decision_check CHECK (decision IN ('agreed', 'declined', 'withdrawn', 'shared')),
            ADD CONSTRAINT discovery_consent_name_choice CHECK ((decision = 'shared') = (show_name IS NOT NULL)),
            ADD CONSTRAINT discovery_consent_audio_choice CHECK ((decision = 'shared') = (keep_audio IS NOT NULL))
        `.execute(trx);
      },
    };
    /** A respondent who starts a five-minute interview after the host recorded version 5. */
    async function startFiveMinuteSession(n: number) {
      const later = new Date(Date.now() + 60_000);
      await handle.db.insertInto("discovery_participants").values({ id: key("dpt", n), programme_id: pid, kind: "member", actor_id: `member_${n}`, email_hmac: null, email_enc: null, display_name: `Person ${n}`, role_label: "Clerk", team_label: "Finance", created_at: later }).execute();
      await handle.db.insertInto("discovery_invitations").values({ id: key("dinv", n), programme_id: pid, interview_id: iid, participant_id: key("dpt", n), status: "in_progress", progress: "Answering", invited_at: later, updated_at: later }).execute();
      await handle.db.insertInto("discovery_interview_sessions").values({
        id: key("dss", n), programme_id: pid, interview_id: iid, invitation_id: key("dinv", n), participant_id: key("dpt", n),
        state: "active", mode: "text", max_minutes: 5, question_index: 0, revision: 1, show_name: false, keep_audio: false,
        started_at: later, last_active_at: later, created_at: later, updated_at: later,
      }).execute();
    }
    const limits = async () => (await sessions()).map(({ max_minutes }) => max_minutes);

    it("repairs the five-minute backfill on a host that recorded the first version 5 over the original schema, and keeps real five-minute limits", async () => {
      await install("original");
      expect(await runDiscoveryMigrations(handle.db, [firstV5])).toEqual([5]);
      // The interview states 20 minutes; a running session would now stop at seven with grace.
      expect(await limits()).toEqual([5, 5, 5, 5, 5]);
      await startFiveMinuteSession(5);

      expect(await runDiscoveryMigrations(handle.db)).toEqual(DISCOVERY_MIGRATIONS.map((m) => m.version).filter((v) => v > 5));
      expect(await limits()).toEqual([20, 20, 20, 20, 20, 5]);
      expect((await sessions())[0]).toMatchObject({ state: "active", max_minutes: 20 });
      // The default that marked the affected host is removed, so the repair cannot apply twice.
      await expect(sql`INSERT INTO discovery_interview_sessions (id, programme_id, interview_id, invitation_id, participant_id, state, mode, created_at, updated_at) SELECT ${key("dss", 7)}, programme_id, interview_id, invitation_id, participant_id, 'deleted', mode, created_at, updated_at FROM discovery_interview_sessions LIMIT 1`.execute(handle.db)).rejects.toThrow();
    });

    it("leaves every stored limit alone where the first version 5 found the limit already stored", async () => {
      await install("stripped");
      // This respondent accepted five minutes before the upgrade, and the row says so.
      await handle.db.updateTable("discovery_interview_sessions").set({ max_minutes: 5 }).where("id", "=", key("dss", 0)).execute();
      expect(await runDiscoveryMigrations(handle.db, [firstV5])).toEqual([5]);
      await runDiscoveryMigrations(handle.db);
      expect(await limits()).toEqual([5, 20, 20, 20, 20]);
    });

    it("gives a running interview from the original schema the length its interview states, not five minutes", async () => {
      await install("original");
      await runDiscoveryMigrations(handle.db);
      expect((await sessions()).map(({ max_minutes }) => max_minutes)).toEqual([20, 20, 20, 20, 20]);
      await expect(handle.db.updateTable("discovery_interview_sessions").set({ max_minutes: 31 }).execute()).rejects.toThrow();
      await expect(sql`INSERT INTO discovery_interview_sessions (id, programme_id, interview_id, invitation_id, participant_id, state, mode, created_at, updated_at) SELECT ${key("dss", 7)}, programme_id, interview_id, invitation_id, participant_id, 'deleted', mode, created_at, updated_at FROM discovery_interview_sessions LIMIT 1`.execute(handle.db)).rejects.toThrow();
    });
  });

  it("rolls a failing version back without recording it", async () => {
    const failing = [{ version: 1, up: async (trx: any) => { await sql`CREATE TABLE discovery_half (id int)`.execute(trx); throw new Error("boom"); } }];
    await expect(runDiscoveryMigrations(handle.db, failing)).rejects.toThrow("boom");
    const tables = await sql<{ n: string }>`SELECT count(*)::text AS n FROM information_schema.tables WHERE table_name = 'discovery_half'`.execute(handle.db);
    expect(tables.rows[0]!.n).toBe("0");
    expect(await handle.db.selectFrom("discovery_schema_migrations").selectAll().execute()).toEqual([]);
  });

  it("enforces the Zod bounds in CHECK constraints", async () => {
    await runDiscoveryMigrations(handle.db);
    const now = new Date();
    const row = { id: "dpg_abcdefghijklmnopqrstuvwxyz", owner_id: "o", title: "t", purpose: "", teams: JSON.stringify(["A"]), weeks: 27, status: "active", host_kind: "creator_computer", host_label: "this computer", created_by: "o", started_at: now, created_at: now, updated_at: now };
    await expect(handle.db.insertInto("discovery_programmes").values(row).execute()).rejects.toThrow();
    await expect(handle.db.insertInto("discovery_programmes").values({ ...row, weeks: 6, id: "dpg_bad" }).execute()).rejects.toThrow();
    await handle.db.insertInto("discovery_programmes").values({ ...row, weeks: 6 }).execute();
  });
});
