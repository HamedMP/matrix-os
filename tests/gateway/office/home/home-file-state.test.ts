/**
 * What the office home says about a file it cannot check (spec 2788 §5
 * Reconciliation on read; AGENTS.md "misconfiguration is not not-found"):
 * `missing` and `not_found` are for a file that is confirmed gone. A home that
 * cannot be reached, or a file whose state cannot be read, is `unavailable`
 * (retryable), never a missing file.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely } from "kysely";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { AppFileError } from "../../../../packages/gateway/src/app-files/errors.js";
import { bootstrapOfficeHomeDatabase, type OfficeHomeDatabase } from "../../../../packages/gateway/src/office/home/database.js";
import { OfficeHomeRepository } from "../../../../packages/gateway/src/office/home/repository.js";
import { OfficeHomeService } from "../../../../packages/gateway/src/office/home/service.js";

/** Per-path faults of the file check: the disk boundary the service cannot otherwise be made to fail on. */
const faults = vi.hoisted(() => new Map<string, () => Promise<void>>());

vi.mock("../../../../packages/gateway/src/app-files/paths.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../../packages/gateway/src/app-files/paths.js")>();
  return {
    ...real,
    resolveExistingAppFilePath: async (homePath: string, relativePath: string) => {
      await faults.get(relativePath)?.();
      return real.resolveExistingAppFilePath(homePath, relativePath);
    },
  };
});

const OWNER = "user_owner";
let home: string;
let db: Kysely<OfficeHomeDatabase>;
let service: OfficeHomeService;
let warn: ReturnType<typeof vi.spyOn>;

function diskError(code: string): Error {
  return Object.assign(new Error(`${code}: i/o error`), { code });
}

const open = (path: string) => service.touch(OWNER, { app: "docs", path, source: "matrix_home" });
const list = () => service.list(OWNER, { app: "docs", view: "recent", limit: 10 });
const states = async () => Object.fromEntries((await list()).items.map((item) => [item.path, item.state]));

beforeEach(async () => {
  faults.clear();
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  home = await mkdtemp(join(tmpdir(), "office-home-state-"));
  await mkdir(join(home, "docs"));
  await writeFile(join(home, "docs", "plan.docx"), "x");
  await writeFile(join(home, "docs", "notes.docx"), "x");
  db = new Kysely<OfficeHomeDatabase>({ dialect: (await createTestPGlite()).dialect });
  await bootstrapOfficeHomeDatabase(db);
  service = new OfficeHomeService({ homePath: home, repository: new OfficeHomeRepository(db) });
});
afterEach(async () => { warn.mockRestore(); await db.destroy(); await rm(home, { recursive: true, force: true }); });

describe("office home file state", () => {
  // Fault: a home that cannot be reached is reported as missing files: every card is disabled and a touch answers not_found.
  it("fails the list and the touch as unavailable when the home cannot be reached", async () => {
    await open("docs/plan.docx");
    await rm(home, { recursive: true, force: true });
    await expect(list()).rejects.toMatchObject({ name: "OfficeHomeError", code: "unavailable" });
    await expect(open("docs/plan.docx")).rejects.toMatchObject({ name: "OfficeHomeError", code: "unavailable" });
    // A home path that is not a directory is the same misconfiguration.
    await writeFile(home, "not a directory");
    await expect(list()).rejects.toMatchObject({ code: "unavailable" });
    await expect(open("docs/plan.docx")).rejects.toMatchObject({ code: "unavailable" });
    // The request works again once the home is back; nothing was written as missing meanwhile.
    await rm(home, { force: true });
    await mkdir(join(home, "docs"), { recursive: true });
    await writeFile(join(home, "docs", "plan.docx"), "x");
    expect(await states()).toEqual({ "docs/plan.docx": "ok" });
  });

  // Fault: the fix above turns a file that is really gone into an error, or keeps it listed as ok.
  it("keeps missing and not_found for a file that is confirmed gone", async () => {
    await open("docs/plan.docx");
    await open("docs/notes.docx");
    await rm(join(home, "docs", "notes.docx"));
    expect(await states()).toEqual({ "docs/plan.docx": "ok", "docs/notes.docx": "missing" });
    await expect(open("docs/notes.docx")).rejects.toMatchObject({ code: "not_found" });
  });

  // Fault: the home goes away while the files are being checked, so that one response marks every card missing.
  it("fails the list as unavailable when the home goes away during the file checks", async () => {
    await open("docs/plan.docx");
    await open("docs/notes.docx");
    faults.set("docs/plan.docx", () => rm(home, { recursive: true, force: true }));
    await expect(list()).rejects.toMatchObject({ code: "unavailable" });
    await expect(open("docs/plan.docx")).rejects.toMatchObject({ code: "unavailable" });
  });

  // Fault: one file the disk cannot answer for is marked missing, or fails the whole list.
  it("does not mark a file missing, or fail the list, when its state cannot be read", async () => {
    await open("docs/plan.docx");
    await open("docs/notes.docx");
    await rm(join(home, "docs", "notes.docx"));
    for (const failure of [diskError("EIO"), diskError("EACCES"), new AppFileError("unavailable", "home location unresolved")]) {
      faults.set("docs/plan.docx", async () => { throw failure; });
      // Not confirmed gone, so the card stays usable; the file that is gone is still missing.
      expect(await states()).toEqual({ "docs/plan.docx": "ok", "docs/notes.docx": "missing" });
      // A touch has to know the file is there, so it answers the retryable error.
      await expect(open("docs/plan.docx")).rejects.toMatchObject({ code: "unavailable" });
    }
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("file state unknown"), expect.anything());
    // An unexpected failure (a bug, not the disk) is not swallowed.
    faults.set("docs/plan.docx", async () => { throw new TypeError("bug"); });
    await expect(list()).rejects.toBeInstanceOf(TypeError);
  });
});
