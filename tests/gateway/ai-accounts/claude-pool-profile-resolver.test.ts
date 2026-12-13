import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveHarnessAccountEnv } from "../../../packages/gateway/src/ai-accounts/profile-dirs.js";
import { createClaudePoolProfileResolver, type ClaudePoolBinding } from "../../../packages/gateway/src/ai-accounts/claude-profile-resolver.js";
import { createHash } from "node:crypto";

const memberId = "22222222-2222-4222-8222-222222222222";
const runtime = { ownerId: "owner_fixture", machineId: "machine_fixture", runtimeSlot: "primary" };
const request = { ...runtime, instanceId: "claude_fixture", accountRef: "account_fixture", generation: 1, expectedMemberId: memberId };
const login = { email: "work@example.test", orgId: "org-fixture", subscriptionType: "enterprise" };
const principalFingerprint = createHash("sha256").update(JSON.stringify([login.email, login.orgId])).digest("hex");
let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "ws15-claude-resolver-")); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

async function fixture() {
  const env = await resolveHarnessAccountEnv(home, "claude", memberId);
  const configDirectory = env.CLAUDE_CONFIG_DIR!;
  const binding: ClaudePoolBinding = {
    ...request, memberId, kind: "team_seat", principalFingerprint, revoked: false,
  };
  const readBinding = vi.fn(async () => ({ ...binding }));
  const runCommand = vi.fn(async () => ({ stdout: JSON.stringify({
    loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", configDirectory, ...login,
  }) }));
  const resolver = createClaudePoolProfileResolver({
    runtime, readBinding, cwd: home, environment: { HOME: home }, executable: "/test/claude",
    now: () => new Date("2026-12-10T12:00:00Z"), runCommand, assertProfileAvailable: async () => {},
  });
  return { resolver, binding, configDirectory, readBinding, runCommand };
}

describe("private Claude pool launch binding", () => {
  it("only observes the exact owner, computer, slot, account generation and member", async () => {
    const f = await fixture();
    for (const change of [{ ownerId: "other_owner" }, { machineId: "other_machine" }, { runtimeSlot: "secondary" }]) {
      expect(await f.resolver.resolve({ ...request, ...change })).toEqual({ ok: false, reason: "not_owner" });
    }
    expect(f.readBinding).not.toHaveBeenCalled();
    for (const change of [{ instanceId: "other_instance" }, { accountRef: "other_ref" }, { generation: 2 },
      { expectedMemberId: "11111111-1111-4111-8111-111111111111" }]) {
      expect(await f.resolver.resolve({ ...request, ...change })).toEqual({ ok: false, reason: "stale" });
    }
    expect(f.runCommand).not.toHaveBeenCalled();
  });

  it("rechecks the sealed handle at launch and retires it when the profile moves", async () => {
    const f = await fixture();
    const result = await f.resolver.resolve(request);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected profile handle");
    const { handle } = result;
    expect(JSON.stringify(handle)).not.toContain(f.configDirectory);
    expect(await f.resolver.recheck(handle)).toEqual({ ok: true, environment: {
      HOME: f.configDirectory, CLAUDE_CONFIG_DIR: f.configDirectory,
    } });
    const otherResolver = (await fixture()).resolver;
    expect(await otherResolver.recheck(handle)).toEqual({ ok: false, reason: "not_owner" });
    await rename(f.configDirectory, f.configDirectory + ".archived");
    await resolveHarnessAccountEnv(home, "claude", memberId);
    expect(await f.resolver.recheck(handle)).toEqual({ ok: false, reason: "stale" });
  });

  it("refuses a revoked row, a plan downgrade or a concurrent generation change", async () => {
    const f = await fixture();
    f.binding.revoked = true;
    expect(await f.resolver.resolve(request)).toEqual({ ok: false, reason: "revoked" });
    f.binding.revoked = false;
    f.runCommand.mockResolvedValueOnce({ stdout: JSON.stringify({
      loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty",
      configDirectory: f.configDirectory, ...login, subscriptionType: "max",
    }) });
    expect(await f.resolver.resolve(request)).toEqual({ ok: false, reason: "ambiguous" });
    f.readBinding.mockResolvedValueOnce({ ...f.binding }).mockResolvedValueOnce({ ...f.binding, generation: 2 });
    expect(await f.resolver.resolve(request)).toEqual({ ok: false, reason: "stale" });
  });

  it("pins the observed member for an ordinary launch that supplied no member hint", async () => {
    const f = await fixture();
    const result = await f.resolver.resolve({ ...request, expectedMemberId: undefined });
    if (!result.ok) throw new Error("expected profile handle");
    f.binding.memberId = "11111111-1111-4111-8111-111111111111";
    expect(await f.resolver.recheck(result.handle)).toEqual({ ok: false, reason: "stale" });
  });
});
