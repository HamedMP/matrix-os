import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAcademyCertificates, type CertificatePublisher } from "../../../packages/gateway/src/academy/certificates.js";
import { runChecks } from "../../../packages/gateway/src/academy/checks.js";
import { bootstrapAcademyDatabase, type AcademyDatabase } from "../../../packages/gateway/src/academy/database.js";
import { AcademyError } from "../../../packages/gateway/src/academy/errors.js";
import { createAcademyRuns } from "../../../packages/gateway/src/academy/runs.js";
import { createAcademyCore, type AcademyWorkspace } from "../../../packages/gateway/src/academy/service.js";
import { startAcademyStudio } from "../../../packages/gateway/src/academy/studio.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

const OWNER = "user_owner";
let clock = new Date("2026-12-09T10:00:00.000Z");
const now = () => clock;

async function setup(options: { publisher?: CertificatePublisher | null } = {}) {
  const instance = await createTestPGlite();
  const db = new Kysely<AcademyDatabase>({ dialect: instance.dialect });
  await bootstrapAcademyDatabase(db);
  const root = await mkdtemp(join(tmpdir(), "academy-"));
  const removed: string[] = [];
  const workspace: AcademyWorkspace = {
    listProjects: async () => [{ slug: "matrix-os", name: "matrix-os", branch: "main" }],
    create: async ({ projectSlug, runId }) => {
      const path = join(root, projectSlug ?? "sample", runId);
      await mkdir(path, { recursive: true });
      return { worktreeId: projectSlug ? "wt_0123456789abcdef" : null, path };
    },
    remove: async ({ path }) => { removed.push(path); await rm(path, { recursive: true, force: true }); },
  };
  const core = createAcademyCore({ db, ownerId: OWNER, computerId: "local", computerName: "Main computer", workspace, scanHistory: async () => [], now });
  const publisher = options.publisher === undefined ? null : options.publisher;
  const certificates = createAcademyCertificates({ db, ownerId: OWNER, holderName: "Sara Lindqvist", publisher, now });
  const runs = createAcademyRuns({ db, ownerId: OWNER, core, workspace, issueCertificate: (trx, trackId) => certificates.issue(trx, trackId), now });
  return { db, root, core, runs, certificates, removed, close: async () => { await db.destroy(); await rm(root, { recursive: true, force: true }); } };
}

type Harness = Awaited<ReturnType<typeof setup>>;
let h: Harness;
beforeEach(async () => { clock = new Date("2026-12-09T10:00:00.000Z"); h = await setup(); });
afterEach(async () => { await h.close(); });

async function expectCode(work: Promise<unknown>, code: string) {
  await expect(work).rejects.toSatisfy((error: unknown) => error instanceof AcademyError && error.code === code);
}

describe("academy database", () => {
  it("applies its migration once", async () => {
    expect((await bootstrapAcademyDatabase(h.db)).applied).toEqual([]);
  });
});

it.each([
  { profile: "local", computerName: undefined, label: "This computer" },
  { profile: undefined, computerName: undefined, label: "Main computer" },
  { profile: "local", computerName: "QA Laptop", label: "QA Laptop" },
])("names the history destination $label in the Academy operation", async ({ profile, computerName, label }) => {
  const module = await startAcademyStudio({
    ownerIds: [OWNER], ownerKysely: h.db, homePath: h.root, env: { MATRIX_PROFILE: profile, MATRIX_COMPUTER_NAME: computerName },
  } as never);
  try {
    const lookup = createOperationHandlerLookup({ isEnabled: async () => true });
    const reply = await lookup("academy.history.status")!({ userId: OWNER, source: "jwt" } as never, {});
    expect(reply).toMatchObject({ ok: true, result: { computerName: label } });
  } finally {
    await module.close?.();
    clearOperationHandlers();
  }
});

describe("home and tracks", () => {
  // Fault: a new owner sees zeros as progress instead of the placement.
  it("offers the placement and starter tracks before any data", async () => {
    const home = await h.core.home();
    expect(home.hasData).toBe(false);
    expect(home.today).toBeNull();
    expect(home.placement).toEqual({ trackId: "prompting-foundations", lessonId: "prompting-foundations-l1" });
    expect(home.tracks.map((track) => track.id)).toEqual(["prompting-foundations", "agentic-coding", "connect-tools"]);
    expect(home.advent?.url).toBe("https://matrix.page/advent");
  });

  it("locks lessons past the next open one", async () => {
    const detail = await h.core.getTrack("agentic-coding");
    expect(detail.lessons.map((lesson) => lesson.state)).toEqual(["not_started", "not_started", "locked", "locked", "locked", "locked"]);
    expect(detail.projects).toEqual([{ id: "matrix-os", name: "matrix-os", branch: "main", computerName: "Main computer" }]);
    await expectCode(h.core.getTrack("nope"), "not_found");
  });

  it("hides dismissed picks and ignores an invalid insights snapshot", async () => {
    const pick = { id: "pick-1", title: "Repeated test failures", detail: "23× this month", severity: "medium", trackId: "agentic-coding", lessonId: "agentic-coding-l5", minutes: 10 };
    const snapshot = { sessionCount: 40, windowDays: 90, persona: null, skills: [], sources: [], usage: null, style: [], picks: [pick], findings: { fixed: 1, total: 3 }, hoursBackPerWeek: 2, tutorTip: null };
    await h.db.insertInto("academy_insights").values({ owner_id: OWNER, snapshot: JSON.stringify(snapshot), computed_at: clock }).execute();
    expect((await h.core.home()).picks.map((entry) => entry.id)).toEqual(["pick-1"]);
    await h.core.dismissPick("pick-1");
    await h.core.dismissPick("pick-1");
    expect((await h.core.home()).picks).toEqual([]);
    await h.db.updateTable("academy_insights").set({ snapshot: JSON.stringify({ sessionCount: "lots" }) }).execute();
    expect((await h.core.home()).hasData).toBe(false);
  });
});

describe("lesson runs", () => {
  it("starts in a throwaway worktree, fails with the named criterion, then passes and records progress once", async () => {
    const run = await h.runs.start({ lessonId: "agentic-coding-l1", computerId: "local", project: "matrix-os" });
    expect(run).toMatchObject({ status: "running", branch: "academy/agentic-coding-l1-1", project: "matrix-os" });
    expect((await stat(run.worktree)).isDirectory()).toBe(true);
    expect(await h.runs.check(run.id)).toEqual({ status: "failed", failedCriteria: ["Brief written"] });
    await writeFile(join(run.worktree, "BRIEF.md"), "# Goal\nFix the flaky test.");
    expect(await h.runs.check(run.id)).toMatchObject({ status: "passed", points: 20, criteria: ["Brief written"] });
    await h.runs.check(run.id);
    const rows = await h.db.selectFrom("academy_progress").selectAll().execute();
    expect(rows).toHaveLength(1);
    const home = await h.core.home();
    expect(home.stats.lessonsDone).toBe(1);
    expect(home.streak.current).toBe(1);
    expect(home.today).toMatchObject({ lessonId: "agentic-coding-l2", position: "Lesson 2/6", project: "matrix-os" });
  });

  it("refuses locked lessons, unknown projects and a second concurrent check", async () => {
    await expectCode(h.runs.start({ lessonId: "agentic-coding-l4", computerId: "local", project: null }), "conflict");
    await expectCode(h.runs.start({ lessonId: "agentic-coding-l1", computerId: "local", project: "other" }), "invalid_request");
    await expectCode(h.runs.start({ lessonId: "missing-l1", computerId: "local", project: null }), "not_found");
    const run = await h.runs.start({ lessonId: "agentic-coding-l1", computerId: "local", project: null });
    await h.db.updateTable("academy_runs").set({ status: "checking" }).where("id", "=", run.id).execute();
    await expectCode(h.runs.check(run.id), "conflict");
    await expectCode(h.runs.check("not-a-uuid"), "not_found");
  });

  it("reports couldn't-run when the worktree is gone, without recording progress", async () => {
    const run = await h.runs.start({ lessonId: "agentic-coding-l1", computerId: "local", project: null });
    await rm(run.worktree, { recursive: true, force: true });
    expect(await h.runs.check(run.id)).toEqual({ status: "couldnt_run" });
    expect(await h.db.selectFrom("academy_progress").selectAll().execute()).toEqual([]);
  });

  it("keeps only a passed exercise and discards by removing the worktree", async () => {
    const run = await h.runs.start({ lessonId: "agentic-coding-l2", computerId: "local", project: null });
    await expectCode(h.runs.keep(run.id), "conflict");
    await writeFile(join(run.worktree, "PLAN.md"), "plan");
    await h.runs.check(run.id);
    expect((await h.runs.keep(run.id)).status).toBe("kept");
    await h.runs.discard(run.id);
    expect(h.removed).toEqual([run.worktree]);
    await expectCode(h.runs.discard(run.id), "conflict");
  });

  it("expires exercises nobody kept after 7 days", async () => {
    const run = await h.runs.start({ lessonId: "agentic-coding-l1", computerId: "local", project: null });
    clock = new Date(clock.getTime() + 8 * 86_400_000);
    expect(await h.runs.sweep()).toBe(1);
    expect(h.removed).toEqual([run.worktree]);
    expect(await h.runs.sweep()).toBe(0);
  });
});

describe("certificates", () => {
  async function finishTrack(harness: Harness) {
    const files: Record<string, [string, string]> = {
      "prompting-foundations-l1": ["BRIEF.md", "Goal\nCheck"], "prompting-foundations-l2": ["BRIEF.md", "Context"],
      "prompting-foundations-l3": ["CHECKED.md", "x"], "prompting-foundations-l4": ["BRIEF.md", "Next step"],
    };
    for (const [lessonId, [file, text]] of Object.entries(files)) {
      const run = await harness.runs.start({ lessonId, computerId: "local", project: null });
      await writeFile(join(run.worktree, file), text);
      expect((await harness.runs.check(run.id)).status).toBe("passed");
    }
  }

  it("issues one private certificate when a track is finished", async () => {
    await finishTrack(h);
    const certs = await h.certificates.list();
    expect(certs).toHaveLength(1);
    expect(certs[0]).toMatchObject({ trackId: "prompting-foundations", state: "private", verifyUrl: null, holderName: "Sara Lindqvist", lessonCount: 4 });
  });

  // Fault: the public page receives the private impact or the owner id.
  it("publishes only name, track and date, and revokes before going private", async () => {
    await h.close();
    const calls: Array<[string, unknown]> = [];
    const publisher: CertificatePublisher = {
      publish: vi.fn(async (slug, cert) => { calls.push(["publish", cert]); expect(slug).toMatch(/^[A-Za-z0-9_-]{22}$/); }),
      revoke: vi.fn(async (slug) => { calls.push(["revoke", slug]); }),
      verifyUrl: (slug) => `https://app.matrix-os.com/cert/${slug}`,
    };
    h = await setup({ publisher });
    await finishTrack(h);
    const [cert] = await h.certificates.list();
    const published = await h.certificates.publish(cert!.id);
    expect(published.state).toBe("published");
    expect(published.verifyUrl).toMatch(/^https:\/\/app\.matrix-os\.com\/cert\//);
    expect(Object.keys(calls[0]![1] as object).sort()).toEqual(["holderName", "issuedAt", "lessonCount", "trackTitle", "trackVersion"]);
    const hidden = await h.certificates.unpublish(cert!.id);
    expect(hidden).toMatchObject({ state: "private", verifyUrl: null });
    expect(calls.map(([kind]) => kind)).toEqual(["publish", "revoke"]);
  });

  it("stays published when the revoke fails, and cannot publish without the platform", async () => {
    await finishTrack(h);
    const [cert] = await h.certificates.list();
    await expectCode(h.certificates.publish(cert!.id), "publish_failed");
    await h.close();
    const publisher: CertificatePublisher = { publish: async () => undefined, revoke: async () => { throw new Error("down"); }, verifyUrl: (slug) => `https://x/cert/${slug}` };
    h = await setup({ publisher });
    await finishTrack(h);
    const [again] = await h.certificates.list();
    await h.certificates.publish(again!.id);
    await expectCode(h.certificates.unpublish(again!.id), "publish_failed");
    expect((await h.certificates.list())[0]!.state).toBe("published");
  });
});

describe("settings", () => {
  it("writes with the caller's revision and rejects a stale one", async () => {
    expect(await h.core.getSettings()).toEqual({ tutorEnabled: true, contributeToTeam: true, revision: 0 });
    expect(await h.core.putSettings({ tutorEnabled: true, contributeToTeam: false, baseRevision: 0 })).toEqual({ tutorEnabled: true, contributeToTeam: false, revision: 1 });
    await expectCode(h.core.putSettings({ tutorEnabled: false, contributeToTeam: true, baseRevision: 0 }), "conflict");
  });
});

describe("checks", () => {
  // Fault: a lesson's check reads files outside the exercise worktree.
  it("never follows symlinks or paths out of the worktree", async () => {
    const outside = join(h.root, "secret.md");
    await writeFile(outside, "Goal");
    const worktree = join(h.root, "wt");
    await mkdir(worktree);
    await symlink(outside, join(worktree, "BRIEF.md"));
    expect(await runChecks(worktree, [{ label: "Brief", rule: { kind: "file_contains", path: "BRIEF.md", text: "Goal" } }])).toEqual({ status: "failed", failedCriteria: ["Brief"] });
    expect(await runChecks(worktree, [{ label: "Escape", rule: { kind: "file_exists", path: "../secret.md" } }])).toEqual({ status: "failed", failedCriteria: ["Escape"] });
    expect(await readdir(worktree)).toEqual(["BRIEF.md"]);
  });
});
