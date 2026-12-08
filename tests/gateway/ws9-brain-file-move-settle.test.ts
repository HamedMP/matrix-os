import { access, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerFileJobRoutes } from "../../packages/gateway/src/file-jobs/routes.js";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { batchRename, moveWithoutReplacing, type BatchRenameFs } from "../../packages/gateway/src/file-jobs/batch-rename.js";
import { recoverInterruptedFileMoves } from "../../packages/gateway/src/files/recover-file-moves.js";
import { FileJobError } from "../../packages/gateway/src/file-jobs/archive.js";

/**
 * D55 (interfaces.md; requests/ws7-to-ws9-brain-derived-file-moves.md). Brain records a tracked move
 * before Files publishes it, so a crash in the publication gap cannot leave a note and its
 * provenance at different paths. Files tells Brain which disk entry moves (bigint lstat identity, so
 * a replaced file is never taken for the original) and settles each entry only with an outcome it
 * confirmed on disk: published, or rolled back to the original name.
 */
type Identity = { dev: string; ino: string; birthtimeNs: string; kind: "file" | "directory" };
type Move = { from: string; to: string; identity?: Identity };
type Settlement = { from: string; to: string; outcome: "published" | "rolled_back" };

function trackedPort(options: { settleFails?: (entry: Settlement) => boolean } = {}) {
  const prepared: Move[][] = [];
  const settled: Settlement[] = [];
  const commit = vi.fn(async () => undefined);
  const recover = vi.fn(async () => ({ pending: 0 }));
  const port = {
    prepare: vi.fn(async (_ownerId: string, moves: readonly Move[]) => {
      prepared.push([...moves]);
      return {
        kind: "tracked" as const,
        commit,
        async settle(entry: Settlement) {
          if (options.settleFails?.(entry)) throw new Error("disk does not prove this outcome");
          settled.push(entry);
        },
      };
    }),
    recover,
  };
  return { port, prepared, settled, commit, recover };
}

async function identityOf(path: string): Promise<Identity> {
  const stat = await lstat(path, { bigint: true });
  return { dev: String(stat.dev), ino: String(stat.ino), birthtimeNs: String(stat.birthtimeNs), kind: stat.isDirectory() ? "directory" : "file" };
}

describe("Files settles each tracked Brain move with a confirmed outcome (D55)", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ws9-d55-"));
    await mkdir(join(home, "brain/People"), { recursive: true });
    await writeFile(join(home, "brain/People/Ada.md"), "Ada");
    await writeFile(join(home, "brain/People/Bo.md"), "Bo");
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  function renameRoute(port: ReturnType<typeof trackedPort>["port"]) {
    const app = new Hono();
    registerFileRoutes(app, { homePath: home, getOwnerId: () => "owner-a", brainFileMoves: () => port });
    return (from: string, to: string) => app.request("/api/files/rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from, to }),
    });
  }

  it("single rename: passes the source's disk identity and settles published after the rename", async () => {
    const tracked = trackedPort();
    const identity = await identityOf(join(home, "brain/People/Ada.md"));
    expect((await renameRoute(tracked.port)("brain/People/Ada.md", "brain/People/Ada Lovelace.md")).status).toBe(200);
    expect(tracked.prepared).toEqual([[{ from: "brain/People/Ada.md", to: "brain/People/Ada Lovelace.md", identity }]]);
    expect(tracked.settled).toEqual([{ from: "brain/People/Ada.md", to: "brain/People/Ada Lovelace.md", outcome: "published" }]);
    expect(tracked.commit).not.toHaveBeenCalled();
    await expect(readFile(join(home, "brain/People/Ada Lovelace.md"), "utf8")).resolves.toBe("Ada");
  });

  it("single rename: hands Brain the two endpoint locks Files holds, for prepare and settle", async () => {
    const lockArgs: unknown[] = [];
    const app = new Hono();
    registerFileRoutes(app, { homePath: home, getOwnerId: () => "owner-a", brainFileMoves: () => ({
      async prepare(_ownerId: string, _moves: readonly Move[], heldLocks?: unknown) {
        lockArgs.push(heldLocks);
        return { kind: "tracked" as const, commit: async () => undefined, async settle(_entry: Settlement, held?: unknown) { lockArgs.push(held); } };
      },
    }) });
    const response = await app.request("/api/files/rename", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: "brain/People/Ada.md", to: "brain/People/Ada2.md" }),
    });
    expect(response.status).toBe(200);
    expect(lockArgs).toHaveLength(2);
    for (const held of lockArgs as Array<Array<{ absolutePath: string; lock: { assertHeld(): Promise<void> } }>>) {
      expect(held.map((entry) => entry.absolutePath).sort()).toEqual([join(home, "brain/People/Ada.md"), join(home, "brain/People/Ada2.md")].sort());
      expect(typeof held[0]!.lock.assertHeld).toBe("function");
    }
  });

  it("single rename: a directory carries kind directory", async () => {
    const tracked = trackedPort();
    expect((await renameRoute(tracked.port)("brain/People", "brain/Contacts")).status).toBe(200);
    expect(tracked.prepared[0]![0]!.identity?.kind).toBe("directory");
    expect(tracked.settled).toEqual([{ from: "brain/People", to: "brain/Contacts", outcome: "published" }]);
  });

  it("single rename: Brain refusing the published outcome puts the file back and settles rolled_back", async () => {
    const tracked = trackedPort({ settleFails: (entry) => entry.outcome === "published" });
    expect((await renameRoute(tracked.port)("brain/People/Ada.md", "brain/People/Ada2.md")).status).toBe(503);
    await expect(readFile(join(home, "brain/People/Ada.md"), "utf8")).resolves.toBe("Ada");
    await expect(access(join(home, "brain/People/Ada2.md"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(tracked.settled).toEqual([{ from: "brain/People/Ada.md", to: "brain/People/Ada2.md", outcome: "rolled_back" }]);
  });

  it("single rename: a taken destination never moves the source and settles rolled_back", async () => {
    const tracked = trackedPort();
    // The destination appears after Files' early existence check, inside the publication window.
    tracked.port.prepare.mockImplementationOnce(async (_ownerId, moves) => {
      await writeFile(join(home, "brain/People/Taken.md"), "someone else's");
      tracked.prepared.push([...moves]);
      return { kind: "tracked", commit: tracked.commit, async settle(entry: Settlement) { tracked.settled.push(entry); } };
    });
    expect((await renameRoute(tracked.port)("brain/People/Ada.md", "brain/People/Taken.md")).status).toBe(409);
    await expect(readFile(join(home, "brain/People/Taken.md"), "utf8")).resolves.toBe("someone else's");
    await expect(readFile(join(home, "brain/People/Ada.md"), "utf8")).resolves.toBe("Ada");
    expect(tracked.settled).toEqual([{ from: "brain/People/Ada.md", to: "brain/People/Taken.md", outcome: "rolled_back" }]);
  });

  it("single rename: a source replaced in the gap is not settled (Brain keeps it pending)", async () => {
    const tracked = trackedPort();
    tracked.port.prepare.mockImplementationOnce(async (_ownerId, moves) => {
      await rm(join(home, "brain/People/Ada.md"));
      await writeFile(join(home, "brain/People/Ada.md"), "a different file");
      tracked.prepared.push([...moves]);
      return { kind: "tracked", commit: tracked.commit, async settle(entry: Settlement) { tracked.settled.push(entry); } };
    });
    expect((await renameRoute(tracked.port)("brain/People/Ada.md", "brain/People/Ada2.md")).status).toBe(409);
    expect(tracked.settled).toEqual([]);
    await expect(readFile(join(home, "brain/People/Ada.md"), "utf8")).resolves.toBe("a different file");
  });

  it("legacy producer without settle: the published rename still commits", async () => {
    const commit = vi.fn(async () => undefined);
    const app = new Hono();
    registerFileRoutes(app, { homePath: home, getOwnerId: () => "owner-a", brainFileMoves: () => ({ prepare: async () => ({ kind: "tracked" as const, commit }) }) });
    const response = await app.request("/api/files/rename", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: "brain/People/Ada.md", to: "brain/People/Ada2.md" }),
    });
    expect(response.status).toBe(200);
    expect(commit).toHaveBeenCalledOnce();
  });

  it("batch rename: passes every entry's identity and settles each one published", async () => {
    const tracked = trackedPort();
    const ada = await identityOf(join(home, "brain/People/Ada.md"));
    const bo = await identityOf(join(home, "brain/People/Bo.md"));
    const app = new Hono();
    registerFileJobRoutes(app, { homePath: home, enabled: () => true, ownerOf: () => "owner-a", brainFileMoves: () => tracked.port });
    const response = await app.request("/api/files/jobs/batch-rename", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ folder: "brain/People", renames: [{ from: "Ada.md", to: "01 Ada.md" }, { from: "Bo.md", to: "02 Bo.md" }] }),
    });
    expect(response.status).toBe(200);
    expect(tracked.prepared).toEqual([[
      { from: "brain/People/Ada.md", to: "brain/People/01 Ada.md", identity: ada },
      { from: "brain/People/Bo.md", to: "brain/People/02 Bo.md", identity: bo },
    ]]);
    expect(tracked.settled).toEqual([
      { from: "brain/People/Ada.md", to: "brain/People/01 Ada.md", outcome: "published" },
      { from: "brain/People/Bo.md", to: "brain/People/02 Bo.md", outcome: "published" },
    ]);
  });

  it("batch rename: a failure mid-publication rolls every entry back and settles each restored one", async () => {
    const tracked = trackedPort();
    let moves = 0;
    const failingFs: BatchRenameFs = {
      async rename(from, to, expected) {
        moves += 1;
        // Fail on the second phase-2 move, after "Ada" is already published.
        if (moves === 4) throw new FileJobError("unavailable");
        await moveWithoutReplacing(from, to, expected);
      },
    };
    const prepare = async (list: readonly Move[]) => tracked.port.prepare("owner-a", list);
    await expect(batchRename(home, "brain/People", [{ from: "Ada.md", to: "01 Ada.md" }, { from: "Bo.md", to: "02 Bo.md" }], failingFs, prepare))
      .rejects.toMatchObject({ code: "unavailable" });
    await expect(readFile(join(home, "brain/People/Ada.md"), "utf8")).resolves.toBe("Ada");
    await expect(readFile(join(home, "brain/People/Bo.md"), "utf8")).resolves.toBe("Bo");
    expect(tracked.settled).toEqual([
      { from: "brain/People/Ada.md", to: "brain/People/01 Ada.md", outcome: "rolled_back" },
      { from: "brain/People/Bo.md", to: "brain/People/02 Bo.md", outcome: "rolled_back" },
    ]);
  });

  it("batch rename: an entry whose original name was taken during rollback is not settled", async () => {
    const tracked = trackedPort();
    let moves = 0;
    const failingFs: BatchRenameFs = {
      async rename(from, to, expected) {
        moves += 1;
        if (moves === 3) {
          // Someone takes Ada's original name while the batch holds it under a temporary name.
          await writeFile(join(home, "brain/People/Ada.md"), "new Ada by someone else");
          throw new FileJobError("unavailable");
        }
        await moveWithoutReplacing(from, to, expected);
      },
    };
    const prepare = async (list: readonly Move[]) => tracked.port.prepare("owner-a", list);
    await expect(batchRename(home, "brain/People", [{ from: "Ada.md", to: "01 Ada.md" }, { from: "Bo.md", to: "02 Bo.md" }], failingFs, prepare))
      .rejects.toMatchObject({ code: "unavailable" });
    await expect(readFile(join(home, "brain/People/Ada (recovered).md"), "utf8")).resolves.toBe("Ada");
    expect(tracked.settled).toEqual([{ from: "brain/People/Bo.md", to: "brain/People/02 Bo.md", outcome: "rolled_back" }]);
  });

  it("restart in the publication gap: startup rolls the batch back, then asks Brain to reconcile under the guard", async () => {
    const tracked = trackedPort();
    // A crash after Ada reached its temporary name: the journal says phase 1, one entry done.
    await mkdir(join(home, "system/file-jobs"), { recursive: true });
    const ada = await lstat(join(home, "brain/People/Ada.md"), { bigint: true });
    const node = `${ada.dev}:${ada.ino}:${ada.birthtimeNs}`;
    await moveWithoutReplacing(join(home, "brain/People/Ada.md"), join(home, "brain/People/.rename-0123456789ab-0"), node);
    await writeFile(join(home, "system/file-jobs/rename-journal.json"), JSON.stringify({
      folder: "brain/People", id: "0123456789ab", phase: 1, done: 1,
      items: [{ from: "Ada.md", to: "01 Ada.md", node }, { from: "Bo.md", to: "02 Bo.md" }],
    }));
    const order: string[] = [];
    tracked.recover.mockImplementation(async () => {
      order.push(await readFile(join(home, "brain/People/Ada.md"), "utf8").then(() => "ada-restored", () => "ada-missing"));
      return { pending: 0 };
    });

    await expect(recoverInterruptedFileMoves(home, "owner-a", () => tracked.port)).resolves.toEqual({ rolledBack: true, brainPending: 0 });
    expect(tracked.recover).toHaveBeenCalledWith("owner-a");
    expect(order).toEqual(["ada-restored"]);
  });

  it("restart after a tracked batch began publishing completes it, so moves Brain already settled stay true", async () => {
    // Brain boots before Files in the composer and settles an entry it sees published. Rolling that
    // entry back afterwards would split the note from its provenance, so a tracked batch past its
    // commit point (phase 2) rolls forward instead.
    const tracked = trackedPort();
    let moves = 0;
    const exitingFs: BatchRenameFs = {
      async rename(from, to, expected) {
        moves += 1;
        if (moves === 4) await new Promise<void>(() => undefined); // exits before publishing Bo
        await moveWithoutReplacing(from, to, expected);
      },
    };
    const prepare = async (list: readonly Move[]) => tracked.port.prepare("owner-a", list);
    void batchRename(home, "brain/People", [{ from: "Ada.md", to: "01 Ada.md" }, { from: "Bo.md", to: "02 Bo.md" }], exitingFs, prepare);
    await vi.waitFor(() => expect(moves).toBe(4));
    await expect(recoverInterruptedFileMoves(home, "owner-a", () => tracked.port)).resolves.toMatchObject({ rolledBack: true });
    await expect(readFile(join(home, "brain/People/01 Ada.md"), "utf8")).resolves.toBe("Ada");
    await expect(readFile(join(home, "brain/People/02 Bo.md"), "utf8")).resolves.toBe("Bo");
    await expect(access(join(home, "system/file-jobs/rename-journal.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(tracked.recover).toHaveBeenCalledWith("owner-a");
  });

  it("restart of a tracked batch still in staging (phase 1) rolls it back", async () => {
    const tracked = trackedPort();
    let moves = 0;
    const exitingFs: BatchRenameFs = {
      async rename(from, to, expected) {
        moves += 1;
        if (moves === 2) await new Promise<void>(() => undefined);
        await moveWithoutReplacing(from, to, expected);
      },
    };
    const prepare = async (list: readonly Move[]) => tracked.port.prepare("owner-a", list);
    void batchRename(home, "brain/People", [{ from: "Ada.md", to: "01 Ada.md" }, { from: "Bo.md", to: "02 Bo.md" }], exitingFs, prepare);
    await vi.waitFor(() => expect(moves).toBe(2));
    await recoverInterruptedFileMoves(home, "owner-a", () => tracked.port);
    await expect(readFile(join(home, "brain/People/Ada.md"), "utf8")).resolves.toBe("Ada");
    await expect(readFile(join(home, "brain/People/Bo.md"), "utf8")).resolves.toBe("Bo");
  });

  it("rolling forward never replaces a target someone took; that entry goes back to its name", async () => {
    const tracked = trackedPort();
    let moves = 0;
    const exitingFs: BatchRenameFs = {
      async rename(from, to, expected) {
        moves += 1;
        if (moves === 4) await new Promise<void>(() => undefined);
        await moveWithoutReplacing(from, to, expected);
      },
    };
    const prepare = async (list: readonly Move[]) => tracked.port.prepare("owner-a", list);
    void batchRename(home, "brain/People", [{ from: "Ada.md", to: "01 Ada.md" }, { from: "Bo.md", to: "02 Bo.md" }], exitingFs, prepare);
    await vi.waitFor(() => expect(moves).toBe(4));
    await writeFile(join(home, "brain/People/02 Bo.md"), "theirs");
    await recoverInterruptedFileMoves(home, "owner-a", () => tracked.port);
    await expect(readFile(join(home, "brain/People/01 Ada.md"), "utf8")).resolves.toBe("Ada");
    await expect(readFile(join(home, "brain/People/02 Bo.md"), "utf8")).resolves.toBe("theirs");
    await expect(readFile(join(home, "brain/People/Bo.md"), "utf8")).resolves.toBe("Bo");
  });

  it("restart with nothing interrupted still reconciles Brain, and tolerates no Brain", async () => {
    const tracked = trackedPort();
    tracked.recover.mockResolvedValueOnce({ pending: 2 });
    await expect(recoverInterruptedFileMoves(home, "owner-a", () => tracked.port)).resolves.toEqual({ rolledBack: false, brainPending: 2 });
    await expect(recoverInterruptedFileMoves(home, "owner-a", () => null)).resolves.toEqual({ rolledBack: false, brainPending: 0 });
  });
});
