import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountPoolRepository } from "../../../packages/gateway/src/ai-accounts/repository.js";
import { ClaudePoolBindingRepository, claudePoolInstanceId } from "../../../packages/gateway/src/ai-accounts/claude-pool-binding-repository.js";
import { inspectClaudePoolProfile, resolveHarnessAccountEnv } from "../../../packages/gateway/src/ai-accounts/profile-dirs.js";
import { createClaudeNativeAccountMetadataReader } from "../../../packages/gateway/src/ai-providers/claude-native-account-metadata.js";

const runtime = { ownerId: "owner_fixture", machineId: "machine_fixture", runtimeSlot: "primary" };
const accounts = [
  { accountRef: "fixture_team_a", label: "Work A", provider: "anthropic", kind: "team_seat", enabled: true },
  { accountRef: "fixture_team_b", label: "Work B", provider: "anthropic", kind: "team_seat", enabled: true },
] as const;
let db: Kysely<unknown>;
let pool: AccountPoolRepository;
let home: string;
let memberIds: [string, string];

beforeEach(async () => {
  db = new Kysely({ dialect: (await KyselyPGlite.create()).dialect });
  home = await mkdtemp(join(tmpdir(), "ws15-claude-pool-binding-"));
  pool = new AccountPoolRepository(db);
  await pool.bootstrap();
  const { members } = await pool.update({ harness: "claude", baseRevision: 0, onLimit: "ask", autoContinue: false, members: [...accounts] });
  memberIds = [members[0]!.id, members[1]!.id];
  for (const id of memberIds) await resolveHarnessAccountEnv(home, "claude", id);
});
afterEach(async () => {
  await db.destroy();
  await rm(home, { recursive: true, force: true });
});

async function observe(memberId: string, patch: Record<string, unknown> = {}) {
  const isolatedProfile = await inspectClaudePoolProfile(home, memberId);
  if (!isolatedProfile) throw new Error("Missing test profile");
  return createClaudeNativeAccountMetadataReader({
    cwd: home, environment: { HOME: home }, isolatedProfile, executable: "/test/claude",
    assertProfileAvailable: async () => {},
    runCommand: async () => ({ stdout: JSON.stringify({
      loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", email: "worker@example.test",
      orgId: "org-fixture", subscriptionType: "enterprise", configDirectory: isolatedProfile.directory, ...patch,
    }) }),
  })();
}

describe("durable Claude pool binding", () => {
  it("scopes a persisted binding to the same runtime and current enabled member", async () => {
    const repository = new ClaudePoolBindingRepository(db, runtime, home);
    const [memberId] = memberIds;
    const input = { memberId, baseGeneration: 0, metadata: await observe(memberId) };
    const binding = await repository.bind(input);
    const instanceId = claudePoolInstanceId(memberId);
    expect(binding).toMatchObject({ status: "bound", binding: {
      ...runtime, instanceId, memberId, accountRef: accounts[0].accountRef, kind: "team_seat", generation: 1, revoked: false,
    } });
    expect(await new ClaudePoolBindingRepository(db, runtime, home).readBinding(instanceId)).toEqual(
      binding.status === "bound" ? binding.binding : null);
    for (const scope of [{ ownerId: "different_owner" }, { machineId: "different_machine" }, { runtimeSlot: "other-slot" }]) {
      expect(await new ClaudePoolBindingRepository(db, { ...runtime, ...scope }, home).readBinding(instanceId)).toBeNull();
    }
    expect(await repository.bind(input)).toEqual({ status: "conflict" });
    await pool.update({ harness: "claude", baseRevision: 1, onLimit: "ask", autoContinue: false,
      members: [{ ...accounts[0], enabled: false }, accounts[1]] });
    expect(await repository.readBinding(instanceId)).toBeNull();
  });

  it("rejects a second isolated profile of the same upstream identity under concurrent saves", async () => {
    const repository = new ClaudePoolBindingRepository(db, runtime, home);
    const proof = await Promise.all(memberIds.map((id) => observe(id)));
    const results = await Promise.all(memberIds.map((memberId, i) => repository.bind({ memberId, baseGeneration: 0, metadata: proof[i]! })));
    expect(results.map(({ status }) => status).sort()).toEqual(["bound", "duplicate_identity"]);
    expect((await Promise.all(memberIds.map((id) => repository.readBinding(claudePoolInstanceId(id))))).filter(Boolean)).toHaveLength(1);
  });

  it("requires the member's native proof and verified work seat instead of a label or another home", async () => {
    const repo = new ClaudePoolBindingRepository(db, runtime, home);
    const [memberId, otherId] = memberIds;
    const valid = await observe(memberId);
    expect(await repo.bind({ memberId, baseGeneration: 0, metadata: { ...valid! } })).toEqual({ status: "invalid_proof" });
    expect(await repo.bind({ memberId, baseGeneration: 0, metadata: await observe(otherId) })).toEqual({ status: "invalid_proof" });
    expect(await repo.bind({ memberId, baseGeneration: 0, metadata: await observe(memberId, { subscriptionType: "max" }) }))
      .toEqual({ status: "invalid_proof" });
  });

  it("revokes against the current generation and never rebinds an old account reference to another login", async () => {
    const repo = new ClaudePoolBindingRepository(db, runtime, home);
    const [memberId] = memberIds;
    const instanceId = claudePoolInstanceId(memberId);
    expect(await repo.bind({ memberId, baseGeneration: 0, metadata: await observe(memberId) })).toMatchObject({ status: "bound" });
    expect(await repo.revoke(instanceId, 0)).toBe(false);
    expect(await repo.revoke(instanceId, 1)).toBe(true);
    expect(await repo.readBinding(instanceId)).toMatchObject({ generation: 2, revoked: true });
    expect(await repo.bind({ memberId, baseGeneration: 2, metadata: await observe(memberId, { email: "different@example.test" }) }))
      .toEqual({ status: "identity_changed" });
    expect(await repo.bind({ memberId, baseGeneration: 2, metadata: await observe(memberId) }))
      .toMatchObject({ status: "bound", binding: { generation: 3, revoked: false } });
    await pool.remove(memberId);
    expect(await repo.readBinding(instanceId)).toBeNull();
  });
});
