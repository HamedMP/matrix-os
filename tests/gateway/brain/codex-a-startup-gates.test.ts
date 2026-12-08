import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { startBrain, type BrainHandle, type StartBrainOptions } from "../../../packages/gateway/src/startup/brain.js";
import { createBrainDb, flagsOn, OWNER } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

interface Started {
  home: string;
  brain: BrainHandle;
  flags: ReturnType<typeof flagsOn>;
  request(path: string, init?: RequestInit): Promise<Response>;
  indexedPaths(): Promise<string[]>;
  close(): Promise<void>;
}

/** The real Brain startup, with the options the shared harness does not expose. */
async function start(options: Partial<StartBrainOptions> & { flagsOn?: boolean; before?(home: string): Promise<void> } = {}): Promise<Started> {
  const home = await mkdtemp(join(tmpdir(), "brain-gates-"));
  await options.before?.(home);
  const store = await createBrainDb();
  const app = new Hono();
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    setPlatformVerifiedPrincipal(c, OWNER);
    await next();
  });
  const flags = flagsOn(options.flagsOn ?? true);
  const { flagsOn: _flagsOn, before: _before, ...rest } = options;
  const brain = await startBrain({ app, homePath: home, db: store.db, ownerIds: [OWNER], flags, env: { MATRIX_COMPUTER_NAME: "Test Mac" }, vaultPollMs: 100, ...rest });
  return {
    home, brain, flags,
    request: (path, init = {}) => Promise.resolve(app.request(`/api/brain${path}`, { ...init, headers: { "content-type": "application/json" } })),
    indexedPaths: async () => (await store.db.selectFrom("brain_items").select("external_id").where("deleted_at", "is", null).orderBy("external_id").execute()).map((row) => row.external_id),
    async close() {
      await brain.close();
      await store.destroy();
      await rm(home, { recursive: true, force: true });
    },
  };
}

async function until(check: () => Promise<boolean>, ms: number) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (await check()) return true; await new Promise((done) => setTimeout(done, 100)); }
  return check();
}
const settle = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe("Codex P1-5: a vault created after boot is indexed without an API save", () => {
  let h: Started | null = null;
  afterEach(async () => { await h?.close(); h = null; });

  it("indexes the first note added by sync or the terminal, and never creates the vault itself", async () => {
    h = await start();
    await settle(400);
    await expect(import("node:fs/promises").then((fs) => fs.lstat(join(h!.home, "brain")))).rejects.toMatchObject({ code: "ENOENT" });
    await mkdir(join(h.home, "brain/Inbox"), { recursive: true });
    await writeFile(join(h.home, "brain/Inbox/Synced.md"), "arrived by sync");
    expect(await until(async () => (await h!.indexedPaths()).includes("Inbox/Synced.md"), 8_000)).toBe(true);
    // The watcher is live now: a second outside edit is picked up too.
    await writeFile(join(h.home, "brain/Inbox/Second.md"), "second");
    expect(await until(async () => (await h!.indexedPaths()).includes("Inbox/Second.md"), 8_000)).toBe(true);
  });

  it("reports limitReached when an API save would pass the index cap", async () => {
    h = await start({ watchVault: false, maxIndexedNotes: 3 });
    const put = (path: string) => h!.request("/notes", { method: "PUT", body: json({ path, content: path, baseEtag: null }) });
    expect((await put("Inbox/One.md")).status).toBe(200); // two templates + this note = 3
    expect((await (await h.request("/index")).json()).limitReached).toBe(false);
    expect((await put("Inbox/Two.md")).status).toBe(200); // the file is saved; the index is full
    expect(await h.indexedPaths()).toEqual(["Inbox/One.md", "Templates/Daily.md", "Templates/Person.md"]);
    expect((await (await h.request("/index")).json()).limitReached).toBe(true);
  });
});

describe("Codex P1-7: pause and the feature flag stop every indexing path", () => {
  let h: Started | null = null;
  afterEach(async () => { await h?.close(); h = null; });

  it("does not index an API save or a capture while paused, and catches up on resume", async () => {
    h = await start({ watchVault: false });
    await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/Seed.md", content: "seed", baseEtag: null }) });
    const settings = await (await h.request("/settings")).json();
    const paused = await (await h.request("/pause", { method: "POST", body: json({ baseRevision: settings.revision }) })).json();
    expect(paused.paused).toBe(true);

    expect((await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/WhilePaused.md", content: "kept on disk", baseEtag: null }) })).status).toBe(200);
    const capture = await h.request("/captures", { method: "POST", body: json({ clientCaptureId: "123e4567-e89b-42d3-a456-426614174000", text: "captured while paused", localDate: "2026-12-08", localTime: "09:00" }) });
    expect(capture.status).toBeLessThan(300);
    const whilePaused = await h.indexedPaths();
    expect(whilePaused).not.toContain("Inbox/WhilePaused.md");
    expect(whilePaused).not.toContain("Daily/2026-12-08.md");

    await h.request("/resume", { method: "POST", body: json({ baseRevision: paused.revision }) });
    expect(await until(async () => {
      const paths = await h!.indexedPaths();
      return paths.includes("Inbox/WhilePaused.md") && paths.includes("Daily/2026-12-08.md");
    }, 8_000)).toBe(true);
  });

  it("does not start the watcher or index an existing vault while the Brain flag is off", async () => {
    h = await start({
      flagsOn: false,
      before: async (home) => {
        await mkdir(join(home, "brain/Inbox"), { recursive: true });
        await writeFile(join(home, "brain/Inbox/Existing.md"), "existing");
      },
    });
    await writeFile(join(h.home, "brain/Inbox/Later.md"), "later");
    await settle(1_500);
    expect(await h.indexedPaths()).toEqual([]);
    // Turning the flag on starts the watcher; its first scan indexes what is there.
    h.flags.set(true);
    expect(await until(async () => (await h!.indexedPaths()).length === 2, 8_000)).toBe(true);
    // Turning it off again stops learning from outside edits.
    h.flags.set(false);
    await settle(400);
    await writeFile(join(h.home, "brain/Inbox/Off.md"), "off");
    await settle(1_500);
    expect(await h.indexedPaths()).not.toContain("Inbox/Off.md");
    h.flags.set(true);
    expect(await until(async () => (await h!.indexedPaths()).includes("Inbox/Off.md"), 8_000)).toBe(true);
  });
});
