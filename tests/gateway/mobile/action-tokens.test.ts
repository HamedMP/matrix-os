import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";
import { MAX_OUTSTANDING_ACTION_TOKENS, createActionTokenStore, createDeviceStore } from "../../../packages/gateway/src/mobile/action-tokens.js";
import { bootstrapMobileDatabase, type MobileDatabase } from "../../../packages/gateway/src/mobile/schema.js";
import { sha256Hex } from "../../../packages/gateway/src/mobile/device-proof.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

const approval = { approvalId: "apr_1", revision: 3, actionDigest: "d".repeat(64), sessionGeneration: "2" };
const DEVICE = "e".repeat(64);

describe("mobile action tokens (spec 2794 §6)", () => {
  let pglite: Awaited<ReturnType<typeof createTestPGlite>>;
  let db: Kysely<MobileDatabase>;
  let clock = 1_000_000;

  beforeEach(async () => {
    pglite = await createTestPGlite();
    db = new Kysely<MobileDatabase>({ dialect: pglite.dialect });
    await bootstrapNotificationDatabase(db as unknown as Kysely<NotificationDatabase>);
    await bootstrapMobileDatabase(db);
    clock = 1_000_000;
  });
  afterEach(async () => {
    await db.destroy();
  });

  const store = () => createActionTokenStore({ db, now: () => clock });
  const mint = (allowed: ("approve" | "deny")[] = ["approve", "deny"], expiresAt = clock + 60_000) =>
    store().mint({ ownerId: "user_1", deviceTokenHash: DEVICE, approval, allowed, expiresAt });

  it("bootstraps idempotently", async () => {
    await expect(bootstrapMobileDatabase(db)).resolves.toEqual({ applied: [] });
  });

  it("stores only the hash of the token", async () => {
    const { token, tokenHash } = await mint();
    const rows = await db.selectFrom("mobile_action_tokens").selectAll().execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).toBe(sha256Hex(token));
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(tokenHash).toBe(sha256Hex(token));
  });

  it("is single use: claim, consume, then every request reads the stored outcome", async () => {
    const { tokenHash } = await mint();
    await expect(store().claim(tokenHash, "approve")).resolves.toMatchObject({ kind: "claimed" });
    await expect(store().consume(tokenHash, { result: "applied" })).resolves.toBe(true);
    await expect(store().claim(tokenHash, "approve")).resolves.toEqual({ kind: "settled", result: { result: "applied" } });
    await expect(store().claim(tokenHash, "deny")).resolves.toEqual({ kind: "settled", result: { result: "already_decided", decision: "approve" } });
    await expect(store().consume(tokenHash, { result: "applied" })).resolves.toBe(false);
  });

  it("a claim that lost to another surface keeps reporting what actually won", async () => {
    const { tokenHash } = await mint();
    await store().claim(tokenHash, "approve");
    await store().consume(tokenHash, { result: "already_decided", decision: "deny" });
    await expect(store().claim(tokenHash, "approve")).resolves.toEqual({ kind: "settled", result: { result: "already_decided", decision: "deny" } });
    await expect(store().claim(tokenHash, "deny")).resolves.toEqual({ kind: "settled", result: { result: "already_decided", decision: "deny" } });
  });

  it("lets only one of Approve and Deny win on one token", async () => {
    const { tokenHash } = await mint();
    const [a, b] = await Promise.all([store().claim(tokenHash, "approve"), store().claim(tokenHash, "deny")]);
    const kinds = [a.kind, b.kind].sort();
    expect(kinds).toEqual(["claimed", "in_flight"]);
    const winner = a.kind === "claimed" ? "approve" : "deny";
    const loser = a.kind === "claimed" ? b : a;
    expect(winner).toMatch(/approve|deny/);
    expect(loser).toEqual({ kind: "in_flight" });
  });

  it("after a crash between claim and consume, only the same decision can retry", async () => {
    const { tokenHash } = await mint();
    await store().claim(tokenHash, "deny");
    // Nothing applied yet: the other decision is told to try again, never that one won.
    await expect(store().claim(tokenHash, "approve")).resolves.toEqual({ kind: "in_flight" });
    await expect(store().claim(tokenHash, "deny")).resolves.toMatchObject({ kind: "claimed" });
  });

  it("expires", async () => {
    const { tokenHash } = await mint(["approve", "deny"], clock + 1_000);
    clock += 1_000;
    await expect(store().claim(tokenHash, "approve")).resolves.toEqual({ kind: "expired" });
  });

  it("refuses a decision the token does not allow and an unknown token", async () => {
    const { tokenHash } = await mint(["deny"]);
    await expect(store().claim(tokenHash, "approve")).resolves.toEqual({ kind: "not_allowed" });
    await expect(store().claim("f".repeat(64), "approve")).resolves.toEqual({ kind: "not_found" });
  });

  it("keeps at most 256 outstanding per owner, dropping expired then the oldest unclaimed", async () => {
    const expired = await mint(["approve"], clock + 10);
    for (let i = 1; i < MAX_OUTSTANDING_ACTION_TOKENS; i += 1) {
      clock += 1;
      await mint();
    }
    clock += 100;
    const claimedEarly = (await db.selectFrom("mobile_action_tokens").select("token_hash").where("token_hash", "!=", expired.tokenHash).orderBy("created_at").limit(1).executeTakeFirstOrThrow()).token_hash;
    await store().claim(claimedEarly, "approve");
    await mint();
    await expect(store().lookup(expired.tokenHash)).resolves.toBeNull();
    await mint();
    const count = await db.selectFrom("mobile_action_tokens").select((eb) => eb.fn.countAll<string>().as("n")).where("consumed_at", "is", null).executeTakeFirstOrThrow();
    expect(Number(count.n)).toBeLessThanOrEqual(MAX_OUTSTANDING_ACTION_TOKENS);
    await expect(store().lookup(claimedEarly)).resolves.not.toBeNull();
  });

  it("refuses a new token when every outstanding one is claimed, and serializes concurrent mints", async () => {
    const hashes: string[] = [];
    for (let i = 0; i < MAX_OUTSTANDING_ACTION_TOKENS; i += 1) {
      clock += 1;
      const minted = await mint();
      hashes.push(minted!.tokenHash);
    }
    for (const hash of hashes) await store().claim(hash, "approve");
    await expect(mint()).resolves.toBeNull();
    await db.deleteFrom("mobile_action_tokens").execute();
    for (let i = 0; i < MAX_OUTSTANDING_ACTION_TOKENS - 1; i += 1) {
      clock += 1;
      await mint();
    }
    // The gateway keeps one store (services.ts); its mints never interleave.
    const shared = store();
    await Promise.all(Array.from({ length: 6 }, () => shared.mint({ ownerId: "user_1", deviceTokenHash: DEVICE, approval, allowed: ["approve", "deny"], expiresAt: clock + 60_000 })));
    const count = await db.selectFrom("mobile_action_tokens").select((eb) => eb.fn.countAll<string>().as("n")).where("consumed_at", "is", null).executeTakeFirstOrThrow();
    expect(Number(count.n)).toBeLessThanOrEqual(MAX_OUTSTANDING_ACTION_TOKENS);
  });

  it("sweeps rows 24 h after use or expiry", async () => {
    const used = await mint();
    await store().claim(used!.tokenHash, "approve");
    await store().consume(used!.tokenHash, { result: "applied" });
    const live = await mint(["approve"], clock + 48 * 3_600_000);
    clock += 25 * 3_600_000;
    await expect(store().sweep()).resolves.toBe(1);
    await expect(store().lookup(live.tokenHash)).resolves.not.toBeNull();
  });

  it("records device capabilities only for the owner's registered push token", async () => {
    await db.insertInto("notification_push_tokens").values({ token: "ExponentPushToken[abc]", owner_id: "user_1", platform: "ios", created_at: new Date(), last_seen_at: new Date() }).execute();
    const devices = createDeviceStore({ db, now: () => clock });
    const secret = Buffer.alloc(32, 7);
    await expect(devices.upsert({ ownerId: "user_2", tokenHash: sha256Hex("ExponentPushToken[abc]"), capabilities: ["actions_v1"], deviceSecret: secret, appBuild: "1" })).resolves.toBe("unknown_token");
    await expect(devices.upsert({ ownerId: "user_1", tokenHash: sha256Hex("ExponentPushToken[abc]"), capabilities: ["actions_v1", "actions_v1"], deviceSecret: secret, appBuild: "1" })).resolves.toBe("saved");
    await expect(devices.get(sha256Hex("ExponentPushToken[abc]"))).resolves.toEqual({ ownerId: "user_1", capabilities: ["actions_v1"], deviceSecret: secret });
    await db.deleteFrom("notification_push_tokens").execute();
    await expect(devices.sweepOrphans()).resolves.toBe(1);
  });

  it("revokes only the unused tokens of a device whose push token is no longer registered (Codex P0-2)", async () => {
    const pushToken = "ExponentPushToken[abc]";
    const device = sha256Hex(pushToken);
    await db.insertInto("notification_push_tokens").values({ token: pushToken, owner_id: "user_1", platform: "ios", created_at: new Date(), last_seen_at: new Date() }).execute();
    const devices = createDeviceStore({ db, now: () => clock });
    const mintFor = (deviceTokenHash: string) => store().mint({ ownerId: "user_1", deviceTokenHash, approval, allowed: ["approve", "deny"], expiresAt: clock + 60_000 });
    const used = await mintFor(device);
    await store().claim(used!.tokenHash, "approve");
    await store().consume(used!.tokenHash, { result: "applied" });
    const unused = await mintFor(device);
    const otherDevice = await mintFor(DEVICE);

    await expect(devices.isRegistered({ ownerId: "user_1", tokenHash: device })).resolves.toBe(true);
    await expect(devices.isRegistered({ ownerId: "user_2", tokenHash: device })).resolves.toBe(false);
    // A registered device loses nothing, whoever asks.
    await expect(store().revokeUnregisteredDevice({ ownerId: "user_1", deviceTokenHash: device })).resolves.toBe(0);

    await db.deleteFrom("notification_push_tokens").execute();
    await expect(devices.isRegistered({ ownerId: "user_1", tokenHash: device })).resolves.toBe(false);
    await expect(store().revokeUnregisteredDevice({ ownerId: "user_1", deviceTokenHash: device })).resolves.toBe(1);
    await expect(store().lookup(unused!.tokenHash)).resolves.toBeNull();
    // The used token keeps its outcome for the 24 h sweep; another device's token is not touched.
    await expect(store().lookup(used!.tokenHash)).resolves.toMatchObject({ consumed: true });
    await expect(store().lookup(otherDevice!.tokenHash)).resolves.not.toBeNull();
  });
});
