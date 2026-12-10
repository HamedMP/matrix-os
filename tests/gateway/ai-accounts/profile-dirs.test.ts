import { lstat, mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProfilePathRefused, orphanedProfiles, removeHarnessProfile, resolveHarnessAccountEnv } from "../../../packages/gateway/src/ai-accounts/profile-dirs.js";

// Spec 2792 E3. User outcome: two Claude logins coexist on one computer, each
// in its own 0700 directory. Faults caught: a path built from untrusted text,
// a symlink redirecting credentials out of the home, a world-readable profile.
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "ws15-profiles-")); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe("per-account harness profiles", () => {
  it("gives each Claude member its own 0700 CLAUDE_CONFIG_DIR, and Codex a CODEX_HOME", async () => {
    const first = await resolveHarnessAccountEnv(home, "claude", A);
    const second = await resolveHarnessAccountEnv(home, "claude", B);
    expect(first.CLAUDE_CONFIG_DIR).toBe(join(home, ".matrix/ai-accounts", A));
    expect(second.CLAUDE_CONFIG_DIR).not.toBe(first.CLAUDE_CONFIG_DIR);
    expect(((await lstat(first.CLAUDE_CONFIG_DIR!)).mode & 0o777)).toBe(0o700);
    expect(await resolveHarnessAccountEnv(home, "codex", A)).toEqual({ CODEX_HOME: join(home, ".matrix/ai-accounts", A) });
    expect(await resolveHarnessAccountEnv(home, "opencode", A)).toEqual({});
  });

  it("refuses anything that is not a member UUID", async () => {
    for (const bad of ["../../etc", "a/b", "", "11111111-1111-4111-8111-111111111111/.."]) {
      await expect(resolveHarnessAccountEnv(home, "claude", bad)).rejects.toBeInstanceOf(ProfilePathRefused);
    }
  });

  it("refuses a symlink on the path", async () => {
    const outside = await mkdtemp(join(tmpdir(), "ws15-outside-"));
    await mkdir(join(home, ".matrix"), { recursive: true });
    await symlink(outside, join(home, ".matrix/ai-accounts"));
    await expect(resolveHarnessAccountEnv(home, "claude", A)).rejects.toBeInstanceOf(ProfilePathRefused);
    await expect(removeHarnessProfile(home, A)).rejects.toBeInstanceOf(ProfilePathRefused);
    expect(await orphanedProfiles(home, new Set())).toEqual([]);
    await rm(outside, { recursive: true, force: true });
  });

  it("removes a member's profile and finds orphans", async () => {
    const env = await resolveHarnessAccountEnv(home, "claude", A);
    await writeFile(join(env.CLAUDE_CONFIG_DIR!, "credentials.json"), "{}");
    await resolveHarnessAccountEnv(home, "claude", B);
    expect(await orphanedProfiles(home, new Set([A]))).toEqual([B]);
    await removeHarnessProfile(home, A);
    await expect(lstat(env.CLAUDE_CONFIG_DIR!)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
