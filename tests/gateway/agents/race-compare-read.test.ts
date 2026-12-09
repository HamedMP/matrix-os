import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultRaceGit } from "../../../packages/gateway/src/agents/race/service.js";

vi.mock("node:fs/promises", { spy: true });

describe("race comparison of untracked files", () => {
  let home: string;
  let checkout: string;
  let file: string;
  let base: string;
  beforeEach(async () => {
    home = await fs.mkdtemp(join(tmpdir(), "race-compare-"));
    checkout = join(home, "checkout");
    file = join(checkout, "changing.txt");
    await fs.mkdir(checkout);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, encoding: "utf8" });
    git("init", "-q");
    git("-c", "user.name=Race test", "-c", "user.email=race@example.invalid", "commit", "--allow-empty", "-qm", "base");
    base = git("rev-parse", "HEAD").trim();
    await fs.writeFile(file, "small\n");
    await fs.writeFile(join(checkout, "ordinary.txt"), "show this change\n");
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(home, { recursive: true, force: true });
  });

  it("omits a file swapped for a symlink after discovery", async () => {
    const outside = join(home, "fixture.txt");
    await fs.writeFile(outside, "outside fixture\n");
    const replace = async () => {
      await fs.unlink(file);
      await fs.symlink(outside, file);
    };
    const real = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.lstat).mockImplementation((async (path, options) => {
      const stat = await real.lstat(path, options);
      if (path === file) await replace();
      return stat;
    }) as typeof fs.lstat);
    vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
      if (path === file) await replace();
      return real.open(path, flags, mode);
    });
    const diff = await defaultRaceGit.diff!(checkout, base);
    expect(diff).toContain("+show this change");
    expect(diff).not.toContain("outside fixture");
  });

  it("omits a file that overruns the read cap after its size check", async () => {
    const real = await vi.importActual<typeof fs>("node:fs/promises");
    const grow = () => real.appendFile(file, "x".repeat(1024 * 1024));
    vi.mocked(fs.lstat).mockImplementation((async (path, options) => {
      const stat = await real.lstat(path, options);
      if (path === file) await grow();
      return stat;
    }) as typeof fs.lstat);
    vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
      const handle = await real.open(path, flags, mode);
      if (path === file) {
        const stat = handle.stat.bind(handle);
        vi.spyOn(handle, "stat").mockImplementationOnce((async () => {
          const sizeBeforeGrowth = await stat();
          await grow();
          return sizeBeforeGrowth;
        }) as typeof handle.stat);
      }
      return handle;
    });
    const diff = await defaultRaceGit.diff!(checkout, base);
    expect(diff).toContain("+show this change");
    expect(diff).not.toContain("changing.txt");
  });
});
