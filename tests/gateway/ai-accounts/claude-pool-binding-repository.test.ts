import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountPoolRepository, PoolFull } from "../../../packages/gateway/src/ai-accounts/repository.js";
import { ClaudePoolBindingRepository, claudePoolInstanceId } from "../../../packages/gateway/src/ai-accounts/claude-pool-binding-repository.js";
import { inspectClaudePoolProfile, resolveHarnessAccountEnv } from "../../../packages/gateway/src/ai-accounts/profile-dirs.js";
import { createClaudeNativeAccountMetadataReader } from "../../../packages/gateway/src/ai-providers/claude-native-account-metadata.js";
import { createGatewayClaudeProfileServices } from "../../../packages/gateway/src/server/claude-profile-services.js";
import type { ChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { createAccountTestDatabase } from "./database-fixture.js";

const runtime = { ownerId: "owner_fixture", machineId: "machine_fixture", runtimeSlot: "primary" };
const accounts = [
  { accountRef: "fixture_team_a", label: "Work A", provider: "anthropic", kind: "team_seat", enabled: true },
  { accountRef: "fixture_team_b", label: "Work B", provider: "anthropic", kind: "team_seat", enabled: true },
] as const;
let db: Kysely<unknown>;
let closeDb: (() => Promise<void>) | undefined;
let pool: AccountPoolRepository;
let home: string;
let memberIds: [string, string];

beforeEach(async () => {
  ({ db, close: closeDb } = await createAccountTestDatabase());
  home = await mkdtemp(join(tmpdir(), "ws15-claude-pool-binding-"));
  pool = new AccountPoolRepository(db);
  await pool.bootstrap();
  const { members } = await pool.update({ harness: "claude", baseRevision: 0, onLimit: "ask", autoContinue: false, members: [...accounts] });
  memberIds = [members[0]!.id, members[1]!.id];
  for (const id of memberIds) await resolveHarnessAccountEnv(home, "claude", id);
});
afterEach(async () => {
  await closeDb?.();
  closeDb = undefined;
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
  it("adds a verified native sign-in and its pool member atomically, with a stable receipt for retries", async () => {
    const repository = new ClaudePoolBindingRepository(db, runtime, home);
    const memberId = randomUUID();
    await resolveHarnessAccountEnv(home, "claude", memberId);
    const input = {
      memberId, baseRevision: 1, label: "Isolated Work", metadata: await observe(memberId),
    };
    expect(await repository.addVerifiedProfile({ ...input, baseRevision: 0 })).toEqual({ status: "conflict" });
    expect((await pool.get("claude")).members).toHaveLength(2);
    const added = await repository.addVerifiedProfile(input);
    expect(added).toMatchObject({ status: "bound", binding: {
      memberId, instanceId: claudePoolInstanceId(memberId), kind: "team_seat", generation: 1,
    } });
    expect(await repository.addVerifiedProfile(input)).toEqual(added);
    const saved = await pool.get("claude");
    expect(saved).toMatchObject({ revision: 2, onLimit: "ask" });
    expect(saved.members).toHaveLength(3);
    expect(saved.members[2]).toMatchObject({ id: memberId, label: "Isolated Work", kind: "team_seat", position: 2, enabled: true });

    const duplicate = randomUUID();
    await resolveHarnessAccountEnv(home, "claude", duplicate);
    expect(await repository.addVerifiedProfile({
      memberId: duplicate, baseRevision: 2, label: "Same work account", metadata: await observe(duplicate),
    })).toEqual({ status: "duplicate_identity" });
    expect(await pool.get("claude")).toEqual(saved);
  });

  it("keeps the owner-wide member limit when Claude sign-in races a different harness edit", async () => {
    const repository = new ClaudePoolBindingRepository(db, runtime, home);
    await pool.update({ harness: "claude", baseRevision: 1, onLimit: "ask", autoContinue: false,
      members: Array.from({ length: 7 }, (_, index) => ({ ...accounts[0], accountRef: `claude_${index}` })) });
    await pool.update({ harness: "codex", baseRevision: 0, onLimit: "ask", autoContinue: false,
      members: Array.from({ length: 8 }, (_, index) => ({
        ...accounts[0], provider: "openai", accountRef: `codex_${index}`,
      })) });
    const memberId = randomUUID();
    await resolveHarnessAccountEnv(home, "claude", memberId);
    const metadata = await observe(memberId);
    const [claude, other] = await Promise.allSettled([
      repository.addVerifiedProfile({ memberId, baseRevision: 2, label: "Profile at capacity", metadata }),
      pool.update({ harness: "pi", baseRevision: 0, onLimit: "ask", autoContinue: false,
        members: [{ ...accounts[0], accountRef: "pi_capacity", provider: "anthropic", kind: "api_key" }] }),
    ]);
    expect(claude.status).toBe("fulfilled");
    if (claude.status !== "fulfilled") throw claude.reason;
    if (claude.value.status === "bound") {
      expect(other).toEqual({ status: "rejected", reason: expect.any(PoolFull) });
      expect(await repository.readBinding(claudePoolInstanceId(memberId))).toMatchObject({ generation: 1 });
    } else {
      expect(claude.value).toEqual({ status: "pool_full" });
      expect(other.status).toBe("fulfilled");
      expect(await repository.readBinding(claudePoolInstanceId(memberId))).toBeNull();
    }
    expect(await pool.listMembers()).toHaveLength(16);
  });

  it("appends after the existing members when historical positions have gaps", async () => {
    const repository = new ClaudePoolBindingRepository(db, runtime, home);
    await sql`UPDATE ai_account_pool_members SET position = 7 WHERE id = ${memberIds[1]}`.execute(db);
    const memberId = randomUUID();
    await resolveHarnessAccountEnv(home, "claude", memberId);
    expect(await repository.addVerifiedProfile({
      memberId, baseRevision: 1, label: "Room in the pool", metadata: await observe(memberId),
    })).toMatchObject({ status: "bound" });
    expect((await pool.get("claude")).members.map(member => [member.id, member.position])).toEqual([
      [memberIds[0], 0], [memberIds[1], 1], [memberId, 2],
    ]);
  });

  it("only exposes the verified binding on its configured computer while the platform grant is fresh", async () => {
    const repository = new ClaudePoolBindingRepository(db, runtime, home);
    const [memberId] = memberIds;
    expect(await repository.bind({ memberId, baseGeneration: 0, metadata: await observe(memberId) }))
      .toMatchObject({ status: "bound" });
    const instanceId = claudePoolInstanceId(memberId);
    let enabled = false;
    const options = {
      homePath: home, ownerDb: db, chatDb: db as Kysely<ChatDatabase>,
      ownerId: runtime.ownerId, machineId: runtime.machineId, runtimeSlot: runtime.runtimeSlot, isEnabled: async () => enabled,
    };
    const consumer = createGatewayClaudeProfileServices(options)!;
    expect(await consumer.binding(instanceId)).toBeNull();
    enabled = true;
    expect(await consumer.binding(instanceId)).toMatchObject({ accountRef: accounts[0].accountRef, generation: 1 });
    expect(await createGatewayClaudeProfileServices({ ...options, machineId: "another_machine" })!.binding(instanceId)).toBeNull();
    expect(createGatewayClaudeProfileServices({ ...options, machineId: undefined })).toBeNull();
    enabled = false;
    expect(await consumer.binding(instanceId)).toBeNull();
  });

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

  it("does not revive an admitted profile when the owner disables then re-enables its pool member", async () => {
    const repository = new ClaudePoolBindingRepository(db, runtime, home);
    const [memberId] = memberIds;
    const instanceId = claudePoolInstanceId(memberId);
    expect(await repository.bind({ memberId, baseGeneration: 0, metadata: await observe(memberId) }))
      .toMatchObject({ status: "bound", binding: { generation: 1 } });
    const policy = { harness: "claude" as const, onLimit: "ask" as const, autoContinue: false };
    await pool.update({ ...policy, baseRevision: 1, members: [{ ...accounts[0], enabled: false }, accounts[1]] });
    expect(await repository.readBinding(instanceId)).toBeNull();
    await pool.update({ ...policy, baseRevision: 2, members: [...accounts] });
    expect(await repository.readBinding(instanceId)).toMatchObject({ generation: 2, revoked: true });
    expect(await repository.bind({ memberId, baseGeneration: 2, metadata: await observe(memberId) }))
      .toMatchObject({ status: "bound", binding: { generation: 3, revoked: false } });
  });
});
