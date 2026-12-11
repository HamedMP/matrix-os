import { mkdir, mkdtemp, readdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSetupImportService, type SetupImportService } from "../../packages/gateway/src/setup-import/service.js";
import { bootstrapSetupImportDatabase, SetupImportStore, type SetupImportDatabase } from "../../packages/gateway/src/setup-import/store.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const owner = "onboarding-owner";
const databasePath = ".local/share/opencode/opencode.db";
const fixtureToken = "ghp_" + "F".repeat(36);

async function seedOpenCode(home: string): Promise<string> {
  await mkdir(join(home, ".local/share/opencode"), { recursive: true });
  const path = join(home, databasePath);
  using db = new DatabaseSync(path);
  // OpenCode 1.x stores IDs and ordering in columns and message/part information as JSON.
  db.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT,
      title TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE account (id TEXT PRIMARY KEY, token TEXT NOT NULL);
  `);
  const session = db.prepare("INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)");
  const message = db.prepare("INSERT INTO message VALUES (?, ?, ?, ?)");
  const part = db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?)");
  session.run("ses_first", "project_a", null, "Duplicate title", 1000, 1002);
  session.run("ses_second", "project_b", null, "Duplicate title", 2000, 2001);
  message.run("msg_first", "ses_first", 1000, '{"role":"user"}');
  message.run("msg_answer", "ses_first", 1002, '{"role":"assistant"}');
  message.run("msg_second", "ses_second", 2000, '{"role":"user"}');
  part.run("prt_first", "msg_first", "ses_first", 1000, JSON.stringify({ type: "text", text: `First question ${fixtureToken}` }));
  part.run("prt_answer", "msg_answer", "ses_first", 1002, '{"type":"text","text":"First answer"}');
  part.run("prt_second", "msg_second", "ses_second", 2000, '{"type":"text","text":"Second question"}');
  db.prepare("INSERT INTO account VALUES (?, ?)").run("fixture-account", "PRIVATE FIXTURE ACCOUNT MATERIAL");
  return path;
}

describe("Setup Import OpenCode history", () => {
  let home: string;
  let matrixHome: string;
  let database: Kysely<SetupImportDatabase>;
  let service: SetupImportService;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "setup-opencode-home-"));
    matrixHome = await mkdtemp(join(tmpdir(), "setup-opencode-matrix-"));
    const engine = await createTestPGlite();
    database = new Kysely({ dialect: engine.dialect });
    await bootstrapSetupImportDatabase(database);
    service = createSetupImportService({ store: new SetupImportStore(database), scanHome: home, matrixHome });
  });

  afterEach(async () => {
    await service.close();
    await database.destroy();
    await Promise.all([home, matrixHome].map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function complete(runId: string) {
    await expect.poll(async () => (await service.getRun(owner, runId)).status, { timeout: 2_000 }).not.toBe("running");
    return service.getRun(owner, runId);
  }

  it("previews distinct sessions and imports only sanitized history once after approval", async () => {
    const path = await seedOpenCode(home);
    const before = await readFile(path);
    const scan = await service.scan(owner, "local");
    expect(scan.tools.find(({ source }) => source === "opencode")).toMatchObject({ found: true, counts: { sessions: 2 } });
    expect(JSON.stringify(scan)).not.toMatch(/ses_first|PRIVATE FIXTURE|First question/);
    const preview = await service.createRun(owner, "local", ["opencode"]);
    expect(preview).toMatchObject({ progress: { done: 0, total: 2 }, items: [{ source: "opencode", count: 2 }] });
    expect(await database.selectFrom("setup_import_files").selectAll().execute()).toEqual([]);
    await expect(readdir(join(matrixHome, "history"))).rejects.toMatchObject({ code: "ENOENT" });

    await service.apply(owner, { runId: preview.id, baseRevision: preview.revision });
    const applied = await complete(preview.id);
    expect(applied).toMatchObject({ status: "completed", progress: { done: 2, total: 2 }, items: [{ summary: "2 imported" }] });
    const files = await database.selectFrom("setup_import_files").selectAll().where("run_id", "=", preview.id).execute();
    expect(files).toHaveLength(2);
    const histories = await Promise.all(files.map((file) => readFile(file.target_path, "utf8")));
    expect(histories.join("\n")).toMatch(/First question \[redacted\]/);
    expect(histories.some((history) => /ses_first[\s\S]*First question[\s\S]*First answer/.test(history))).toBe(true);
    expect(histories.some((history) => /ses_second[\s\S]*Second question/.test(history))).toBe(true);
    expect(histories.join("\n")).not.toContain(fixtureToken);
    expect(histories.join("\n")).not.toContain("PRIVATE FIXTURE ACCOUNT MATERIAL");

    const retry = await service.createRun(owner, "local", ["opencode"]);
    await service.apply(owner, { runId: retry.id, baseRevision: retry.revision });
    expect(await complete(retry.id)).toMatchObject({ items: [{ summary: "0 imported · 2 already here" }] });
    expect(await database.selectFrom("setup_import_files").selectAll().execute()).toHaveLength(2);
    expect(await readFile(path)).toEqual(before);
  });

  it("rejects an OpenCode data directory linked outside the selected home", async () => {
    const outside = await seedOpenCode(matrixHome);
    await mkdir(join(home, ".local/share"), { recursive: true });
    await symlink(join(outside, ".."), join(home, ".local/share/opencode"));
    const scan = await service.scan(owner, "local");
    expect(scan.tools.find(({ source }) => source === "opencode")).toMatchObject({ found: false, counts: { sessions: 0 } });
    await expect(service.createRun(owner, "local", ["opencode"])).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("imports inline OpenCode 1.16 messages alongside older sessions in the same database", async () => {
    const path = await seedOpenCode(home);
    using source = new DatabaseSync(path);
    source.exec(`
      DELETE FROM part WHERE session_id = 'ses_second';
      DELETE FROM message WHERE session_id = 'ses_second';
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL,
        seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    `);
    const insert = source.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)");
    insert.run("msg_inline_answer", "ses_second", "assistant", 7, 2000, 2000, JSON.stringify({ content: [
      { type: "text", id: "text-a", text: "Inline answer" },
      { type: "reasoning", id: "reason-a", text: "Private reasoning fixture" },
    ] }));
    insert.run("msg_inline_question", "ses_second", "user", 5, 2002, 2002, JSON.stringify({ text: "Inline question", files: [], agents: [], references: [] }));

    const preview = await service.createRun(owner, "local", ["opencode"]);
    await service.apply(owner, { runId: preview.id, baseRevision: preview.revision });
    expect(await complete(preview.id)).toMatchObject({ status: "completed", items: [{ summary: "2 imported" }] });
    const files = await database.selectFrom("setup_import_files").selectAll().execute();
    expect(files).toHaveLength(2);
    const histories = await Promise.all(files.map((file) => readFile(file.target_path, "utf8")));
    expect(histories.some((value) => /ses_first[\s\S]*First question/.test(value))).toBe(true);
    const inline = histories.find((value) => value.includes("ses_second"));
    expect(inline).toMatch(/Inline question[\s\S]*Inline answer/);
    expect(inline).not.toContain("Private reasoning fixture");
  });

  it("reports a mixed batch as partial and retries the unreadable session without duplicating successful history", async () => {
    const path = await seedOpenCode(home);
    using source = new DatabaseSync(path);
    source.prepare("UPDATE part SET data = ? WHERE id = ?").run("unreadable", "prt_second");
    const preview = await service.createRun(owner, "local", ["opencode"]);
    await service.apply(owner, { runId: preview.id, baseRevision: preview.revision });
    expect(await complete(preview.id)).toMatchObject({
      status: "partial", progress: { done: 2, total: 2 }, items: [{ summary: "1 imported · 1 skipped" }],
    });
    const initialFiles = await database.selectFrom("setup_import_files").selectAll().execute();
    expect(initialFiles).toHaveLength(1);

    source.prepare("UPDATE part SET data = ? WHERE id = ?").run('{"type":"text","text":"Recovered question"}', "prt_second");
    const retry = await service.createRun(owner, "local", ["opencode"]);
    await service.apply(owner, { runId: retry.id, baseRevision: retry.revision });
    expect(await complete(retry.id)).toMatchObject({ status: "completed", items: [{ summary: "1 imported · 1 already here" }] });
    const retriedFiles = await database.selectFrom("setup_import_files").selectAll().execute();
    expect(retriedFiles).toHaveLength(2);
    expect(retriedFiles).toContainEqual(initialFiles[0]);
  });

  it("keeps the approved OpenCode session selection after a fresh scan and runtime restart", async () => {
    const path = await seedOpenCode(home);
    const preview = await service.createRun(owner, "local", ["opencode"]);
    using source = new DatabaseSync(path);
    source.prepare("INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)").run("ses_later", "project_a", null, "New activity", 3000, 3002);
    source.prepare("INSERT INTO message VALUES (?, ?, ?, ?)").run("msg_later", "ses_later", 3000, '{"role":"user"}');
    source.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?)").run("prt_later", "msg_later", "ses_later", 3000, '{"type":"text","text":"Outside the preview"}');

    await service.close();
    service = createSetupImportService({ store: new SetupImportStore(database), scanHome: home, matrixHome });
    expect((await service.scan(owner, "local")).tools.find(({ source }) => source === "opencode")).toMatchObject({ counts: { sessions: 3 } });
    await service.apply(owner, { runId: preview.id, baseRevision: preview.revision });
    expect(await complete(preview.id)).toMatchObject({ status: "completed", items: [{ summary: "2 imported" }] });
    const files = await database.selectFrom("setup_import_files").selectAll().execute();
    expect(files).toHaveLength(2);
    for (const file of files) expect(await readFile(file.target_path, "utf8")).not.toContain("Outside the preview");
  });
});
