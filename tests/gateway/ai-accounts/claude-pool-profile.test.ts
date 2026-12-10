import { chmod, link, lstat, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  inspectClaudePoolProfile, ProfilePathRefused, resolveHarnessAccountEnv,
} from "../../../packages/gateway/src/ai-accounts/profile-dirs.js";
import {
  claudePoolMemberEvidence, createClaudeNativeAccountMetadataReader,
} from "../../../packages/gateway/src/ai-providers/claude-native-account-metadata.js";
import { verifyNativeAccountMetadata } from "../../../packages/gateway/src/ai-providers/native-account-metadata-binding.js";

const personalId = "11111111-1111-4111-8111-111111111111";
const workId = "22222222-2222-4222-8222-222222222222";
const now = () => new Date("2026-12-10T12:00:00Z");
let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "ws15-claude-profile-proof-")); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

function nativeStatus(configDirectory: string, patch: Record<string, unknown> = {}) {
  return { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", email: "fixture@example.test",
    orgId: "fixture-native-organization", subscriptionType: "max", configDirectory, ...patch };
}

async function profileFixture(id: string) {
  await resolveHarnessAccountEnv(home, "claude", id);
  const profile = await inspectClaudePoolProfile(home, id);
  expect(profile).not.toBeNull();
  const command = vi.fn(async () => ({ stdout: JSON.stringify(nativeStatus(profile!.directory)) }));
  const read = createClaudeNativeAccountMetadataReader({
    cwd: home, executable: "/test/claude", now, isolatedProfile: profile!,
    runCommand: command, assertProfileAvailable: async () => {},
    environment: { HOME: home, MATRIX_HOME: home, PATH: "/test/bin", CLAUDE_CONFIG_DIR: "/other",
      ANTHROPIC_API_KEY: "fixture-ignored-key", CLAUDE_CODE_OAUTH_TOKEN: "fixture-ignored-token" },
  });
  return { profile: profile!, command, read };
}

describe("Claude pool profile observations", () => {
  it("inspects without creating and refuses a redirected, public or replaced directory", async () => {
    expect(await inspectClaudePoolProfile(home, personalId)).toBeNull();
    await expect(lstat(join(home, ".matrix"))).rejects.toMatchObject({ code: "ENOENT" });
    const { profile } = await profileFixture(personalId);
    await chmod(profile.directory, 0o755);
    await expect(inspectClaudePoolProfile(home, personalId)).rejects.toBeInstanceOf(ProfilePathRefused);
    await chmod(profile.directory, 0o700);
    const moved = profile.directory + ".old";
    await rename(profile.directory, moved);
    await symlink(moved, profile.directory);
    await expect(inspectClaudePoolProfile(home, personalId)).rejects.toBeInstanceOf(ProfilePathRefused);
    await rm(profile.directory);
    await resolveHarnessAccountEnv(home, "claude", personalId);
    await expect(profile.assertCurrent()).rejects.toBeInstanceOf(ProfilePathRefused);
  });

  it("isolates HOME and CLI auth between profiles and only proves a native work seat", async () => {
    const personal = await profileFixture(personalId);
    const work = await profileFixture(workId);
    work.command.mockResolvedValue({ stdout: JSON.stringify(nativeStatus(work.profile.directory, {
      email: "work@example.test", subscriptionType: "enterprise",
    })) });
    const first = await verifyNativeAccountMetadata(await personal.read(true));
    const second = await verifyNativeAccountMetadata(await work.read(true));
    for (const { profile, command } of [personal, work]) {
      expect(command).toHaveBeenCalledWith("/test/claude", ["auth", "status", "--json"], expect.objectContaining({
        cwd: profile.directory,
        env: { HOME: profile.directory, CLAUDE_CONFIG_DIR: profile.directory, PATH: "/test/bin" },
      }));
    }
    expect(claudePoolMemberEvidence(first)?.kind).toBe("personal_subscription");
    expect(claudePoolMemberEvidence(second)?.kind).toBe("team_seat");
    expect(claudePoolMemberEvidence(first)?.principalFingerprint).not.toBe(claudePoolMemberEvidence(second)?.principalFingerprint);
    expect(second?.usage).toBeUndefined();
    expect(JSON.stringify(second)).not.toContain(work.profile.directory);
  });

  it("never invokes a profile whose credential or root state points into another login", async () => {
    const personal = await profileFixture(personalId);
    const work = await profileFixture(workId);
    const creds = join(personal.profile.directory, ".credentials.json");
    const workCreds = join(work.profile.directory, ".credentials.json");
    await writeFile(creds, "{}", { mode: 0o600 });
    await symlink(creds, workCreds);
    expect(await work.read()).toBeNull();
    expect(work.command).not.toHaveBeenCalled();
    await rm(workCreds);
    const rootState = join(personal.profile.directory, ".claude.json");
    await writeFile(rootState, "{}", { mode: 0o600 });
    await link(rootState, join(work.profile.directory, ".claude.json"));
    expect(await work.read()).toBeNull();
    expect(work.command).not.toHaveBeenCalled();
  });

  it("detects the same native login across profiles and discards a default or changed proof", async () => {
    const personal = await profileFixture(personalId);
    const work = await profileFixture(workId);
    const first = await personal.read();
    const second = await work.read();
    expect(claudePoolMemberEvidence(first)?.principalFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(claudePoolMemberEvidence(first)?.principalFingerprint).toBe(claudePoolMemberEvidence(second)?.principalFingerprint);
    work.command.mockResolvedValueOnce({ stdout: JSON.stringify(nativeStatus(join(home, ".claude"))) });
    expect(await work.read()).toBeNull();
    work.command.mockResolvedValue({ stdout: JSON.stringify(nativeStatus(work.profile.directory, { subscriptionType: "team", orgId: undefined })) });
    expect(await verifyNativeAccountMetadata(second)).toBeNull();
    expect(claudePoolMemberEvidence(await work.read())?.kind).toBeNull();
  });
});
