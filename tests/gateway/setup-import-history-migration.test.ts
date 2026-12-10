import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Kysely } from "kysely";
import { expect, it } from "vitest";
import { bootstrapSetupImportDatabase, SetupImportStore, type SetupImportDatabase } from "../../packages/gateway/src/setup-import/store.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

it("dry-runs only live, unchanged legacy copies belonging to the selected owner", async () => {
  const { migrateLegacySetupImport } = await import("../../packages/gateway/src/setup-import/history-migration.js");
  const matrixHome = await mkdtemp(join(tmpdir(), "matrix-import-migration-"));
  const engine = await createTestPGlite();
  const db = new Kysely<SetupImportDatabase>({ dialect: engine.dialect });
  const ownerId = "fixture-owner";
  const store = new SetupImportStore(db);
  const paths: { targetPath: string; input: string }[] = [];
  const json = JSON.stringify({ sessionId: "fixture-session", config: { password: "fixture private value", enabled: true } }, null, 2);
  const safeJson = JSON.stringify({ sessionId: "fixture-session", config: { password: "[redacted]", enabled: true } });
  const markdown = "# Fixture\n-----BEGIN PRIVATE KEY-----\nfixture-pem-content\n-----END PRIVATE KEY-----\nKeep this line.\n";
  const safeMarkdown = "# Fixture\n[redacted]\nKeep this line.\n";

  const digest = (input: string) => createHash("sha256").update(input).digest("hex");
  async function seed(input: string, options: { source?: string; stored?: string; owner?: string; undone?: boolean; missing?: boolean; link?: string } = {}) {
    const source = options.source ?? "codex";
    const sha256 = digest(input);
    const targetPath = join(matrixHome, "history", source, `${sha256}.jsonl`);
    const stored = options.stored ?? input;
    const runId = randomUUID();
    const itemId = `history-${source}`;
    const owner = options.owner ?? ownerId;
    await mkdir(dirname(targetPath), { recursive: true });
    if (options.link) await symlink(options.link, targetPath);
    else if (!options.missing) await writeFile(targetPath, stored);
    if (!options.missing) paths.push({ targetPath, input: stored });
    await store.recordFile(owner, { runId, itemId, source, sha256, targetPath, bytes: Buffer.byteLength(input) });
    if (options.undone) await store.undoFiles(owner, runId, itemId);
  }

  try {
    await bootstrapSetupImportDatabase(db);
    await seed(json, { source: "antigravity" });
    await seed(markdown, { source: "cursor" });
    await seed('{"sessionId":"clean"}\n');
    await seed('{"token":"fixture original"}\n', { stored: '{"text":"owner edited"}\n' });
    await seed('{"token":"fixture missing"}\n', { missing: true });
    await seed('{"token":"fixture foreign"}\n', { owner: "other-fixture" });
    await seed('{"token":"fixture undone"}\n', { undone: true });
    const untracked = '{"token":"fixture untracked"}\n';
    const untrackedPath = join(matrixHome, "history/codex", `${digest(untracked)}.jsonl`);
    await writeFile(untrackedPath, untracked);
    await seed(untracked, { source: "pi", link: untrackedPath });
    const ledger = await db.selectFrom("setup_import_files").selectAll().orderBy("target_path").execute();
    const codexFiles = (await readdir(join(matrixHome, "history/codex"))).sort();

    const report = await migrateLegacySetupImport(db, { ownerId, matrixHome, mode: "dry-run" });

    expect(report).toEqual({
      mode: "dry-run", examined: 6, wouldRewrite: 2, rewritten: 0, unchanged: 1,
      skipped: { unsafePath: 1, missing: 1, modified: 1, unreadable: 0 },
      bytesBefore: Buffer.byteLength(json) + Buffer.byteLength(markdown),
      bytesAfter: Buffer.byteLength(safeJson) + Buffer.byteLength(safeMarkdown),
    });
    expect(JSON.stringify(report).includes("fixture private value")).toBe(false);
    expect(await db.selectFrom("setup_import_files").selectAll().orderBy("target_path").execute()).toEqual(ledger);
    expect((await readdir(join(matrixHome, "history/codex"))).sort()).toEqual(codexFiles);
    for (const { targetPath, input } of paths) expect(await readFile(targetPath, "utf8")).toBe(input);
    expect(await readFile(untrackedPath, "utf8")).toBe(untracked);
  } finally {
    await db.destroy();
    await rm(matrixHome, { recursive: true, force: true });
  }
});
