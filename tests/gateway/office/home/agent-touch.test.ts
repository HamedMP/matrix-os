import * as fs from "node:fs/promises";
import { copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely } from "kysely";
import { ownerFileLockLocation } from "../../../../packages/contracts/src/owner-file-lock";
import { writeAppFile } from "../../../../packages/gateway/src/app-files/write-ops";
import { runEngineOperation } from "../../../../packages/gateway/src/office/engine-operations";
import type { OfficeEngine } from "../../../../packages/gateway/src/office/engine-pool";
import { OfficeDocumentService } from "../../../../packages/gateway/src/office/service";
import { agentEditToucher } from "../../../../packages/gateway/src/office/gateway-wiring";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { bootstrapOfficeHomeDatabase, type OfficeHomeDatabase } from "../../../../packages/gateway/src/office/home/database.js";
import { OfficeHomeRepository } from "../../../../packages/gateway/src/office/home/repository.js";
import { OfficeHomeService } from "../../../../packages/gateway/src/office/home/service.js";
import { FIXTURES } from "../helpers";

vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>() }));

const engine: OfficeEngine = { run: (operation, input) => runEngineOperation(operation, input), close: async () => undefined };
let home: string;
let db: Kysely<OfficeHomeDatabase>;
let homeService: OfficeHomeService;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "office-agent-touch-"));
  await mkdir(join(home, "docs"));
  await copyFile(join(FIXTURES, "basic.docx"), join(home, "docs", "basic.docx"));
  db = new Kysely<OfficeHomeDatabase>({ dialect: (await createTestPGlite()).dialect });
  await bootstrapOfficeHomeDatabase(db);
  homeService = new OfficeHomeService({ homePath: home, repository: new OfficeHomeRepository(db) });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.destroy();
  await rm(home, { recursive: true, force: true });
});

const propose = (service: OfficeDocumentService) => service.proposeDocumentEdits({
  path: "docs/basic.docx", author: "Matrix Agent",
  edits: [{ op: "replaceText", blockId: "b3", find: "three priorities", replace: "four priorities" }],
} as never);

async function settled(): Promise<void> { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); }

describe("agent edits mark the home row (spec 2788 §5)", () => {
  // Fault: an agent proposal leaves the home row saying the owner (or nobody) edited it.
  it("marks the row edited by the agent", async () => {
    const service = new OfficeDocumentService({ homePath: home, engine, onEdited: agentEditToucher(homeService, "owner") });
    expect((await propose(service)).saved).toBe(true);
    await settled();
    const listed = await homeService.list("owner", { app: "docs", view: "recent", limit: 10 });
    expect(listed.items[0]).toMatchObject({ path: "docs/basic.docx", lastEditedBy: { kind: "agent", label: "Assistant" } });
  });

  it("keeps the newer owner edit when an older Assistant edit is published late", async () => {
    const path = "docs/basic.docx";
    const target = join(home, path);
    const ownerBytes = await readFile(target);
    const olderWriteTime = new Date(Date.now() - 10_000);
    const assistantLookup = Promise.withResolvers<void>();
    const resumeAssistant = Promise.withResolvers<void>();
    const assistantPublished = Promise.withResolvers<void>();

    const rename = fs.rename;
    const stat = fs.stat;
    vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
      await utimes(from, olderWriteTime, olderWriteTime);
      await rename(from, to);
      // Pause the Assistant's Home lookup only, after its file write has already committed.
      vi.spyOn(fs, "stat").mockImplementationOnce(async (...args) => {
        assistantLookup.resolve();
        await resumeAssistant.promise;
        return stat(...args);
      });
    });

    const repository = new OfficeHomeRepository(db);
    const service = new OfficeHomeService({
      homePath: home, repository,
      publish: ({ revision }) => { if (revision === 3) assistantPublished.resolve(); },
    });
    // The owner has the file open: their dated save updates its row and never creates one.
    await service.touch("owner", { app: "docs", path, source: "matrix_home", edited: false });
    const documents = new OfficeDocumentService({ homePath: home, engine, onEdited: agentEditToucher(service, "owner") });
    const assistant = await propose(documents);
    expect(assistant.saved).toBe(true);
    await assistantLookup.promise;
    try {
      const ownerWrite = await writeAppFile(home, { path, contentBase64: ownerBytes.toString("base64"), ifVersion: assistant.version });
      await service.touch("owner", { app: "docs", path, source: "matrix_home", intent: "save", editedAt: ownerWrite.modifiedAt });
      resumeAssistant.resolve();
      await assistantPublished.promise;

      const { items } = await service.list("owner", { app: "docs", view: "recent", limit: 10 });
      expect(items[0]).toMatchObject({
        lastEditedAt: ownerWrite.modifiedAt,
        lastEditedBy: { kind: "owner", label: "You" },
      });
    } finally {
      resumeAssistant.resolve();
    }
  });

  it("returns metadata for the app's own write if another writer publishes on lock release", async () => {
    const path = "docs/owner-copy.docx";
    const target = join(home, path);
    const replacement = join(home, "docs/replacement.docx");
    const { lockPath } = await ownerFileLockLocation(home, target);
    await writeFile(replacement, "later replacement");
    const rmOriginal = fs.rm;
    const ownWrite = Buffer.from("owner edit");
    let mtimeAtRelease: string | undefined;
    vi.spyOn(fs, "rm").mockImplementation(async (...args) => {
      await rmOriginal(...args);
      if (args[0] !== lockPath) return;
      mtimeAtRelease = new Date(Number((await fs.lstat(target, { bigint: true })).mtimeMs)).toISOString();
      await fs.rename(replacement, target);
    });

    const reply = await writeAppFile(home, { path, contentBase64: ownWrite.toString("base64"), ifVersion: null });
    expect(await readFile(target, "utf8")).toBe("later replacement");
    expect(reply).toMatchObject({ size: ownWrite.length, modifiedAt: mtimeAtRelease });
  });

  // Fault: an agent edit is stored as an open, so a file the owner did not open jumps to the top of Recent.
  it("credits the Assistant without moving the file in Recent", async () => {
    let tick = 0;
    const ticking = new OfficeHomeService({ homePath: home, repository: new OfficeHomeRepository(db, () => new Date(Date.UTC(2026, 11, 8, 0, 0, tick++))) });
    await copyFile(join(FIXTURES, "basic.docx"), join(home, "docs", "later.docx"));
    const opened = await ticking.touch("owner", { app: "docs", path: "docs/basic.docx", source: "matrix_home", edited: false });
    await ticking.touch("owner", { app: "docs", path: "docs/later.docx", source: "matrix_home", edited: false });
    await agentEditToucher(ticking, "owner")("docs/basic.docx", opened.lastOpenedAt);
    const listed = await ticking.list("owner", { app: "docs", view: "recent", limit: 10 });
    expect(listed.items.map((item) => item.path)).toEqual(["docs/later.docx", "docs/basic.docx"]);
    expect(listed.items[1]).toMatchObject({ lastOpenedAt: opened.lastOpenedAt, lastEditedBy: { kind: "agent", label: "Assistant" } });
  });

  // Fault: the touch runs while the path lock is still held (two locks / lock-order risk).
  it("runs the touch after the path lock is released", async () => {
    let heldDuringTouch: number | null = null;
    let service: OfficeDocumentService;
    service = new OfficeDocumentService({
      homePath: home, engine,
      onEdited: async () => { heldDuringTouch = (service as unknown as { mutex: { size: number } }).mutex.size; },
    });
    await propose(service);
    await settled();
    expect(heldDuringTouch).toBe(0);
  });

  // Fault: a failing home write fails the agent's edit.
  it("never fails the edit when the touch fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const service = new OfficeDocumentService({ homePath: home, engine, onEdited: async () => { throw new Error("db down"); } });
    expect((await propose(service)).saved).toBe(true);
    await settled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  // Fault: with no owner id the touch writes a row under an empty or wrong owner.
  it("skips and logs the touch when the gateway has no owner id", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await agentEditToucher(homeService, null)("docs/basic.docx", new Date().toISOString());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("no owner id"));
    expect((await db.selectFrom("office_home_items").selectAll().execute())).toHaveLength(0);
    warn.mockRestore();
  });
});
