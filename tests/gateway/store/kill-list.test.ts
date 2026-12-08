import { generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { storeKillListPayload, type StoreKillList } from "../../../packages/contracts/src/store/index.js";
import { applyKillList, createStoreKillListPoller, isQuarantined, killListPath, storeQuarantineGuard } from "../../../packages/gateway/src/store/kill-list.js";
import { installRecordPath } from "../../../packages/gateway/src/store/community-installer.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const keyring = new Map([["k1", publicKey.export({ type: "spki", format: "pem" }).toString()]]);
let root: string, homePath: string;

function signed(sequence: number, listingIds: string[], key = privateKey): StoreKillList {
  const issuedAt = "2026-12-08T09:00:00.000Z";
  return { format: "matrix-store-kill/1", sequence, issuedAt, listingIds, keyId: "k1", signature: sign(null, Buffer.from(storeKillListPayload({ sequence, issuedAt, listingIds })), key).toString("base64url") };
}
async function installed(slug: string, listingId: string) {
  await mkdir(join(homePath, "data/store-installs"), { recursive: true });
  await writeFile(installRecordPath(homePath, slug), JSON.stringify({ listingId, versionId: "v", version: "1.0.0", capabilities: [], files: {} }));
}

beforeEach(async () => { root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-kill-")); homePath = join(root, "home"); await mkdir(homePath); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("store kill list on the computer (spec 2786, kill-list trust)", () => {
  it("applies a signed list and quarantines the installed app; forged and replayed lists change nothing", async () => {
    await installed("garden", "abc:garden");
    expect(await applyKillList(homePath, signed(5, ["abc:garden"]), keyring)).toBe("applied");
    expect(await isQuarantined(homePath, "garden")).toBe(true);
    expect(await applyKillList(homePath, signed(9, [], other.privateKey), keyring)).toBe("rejected");
    expect(await applyKillList(homePath, { ...signed(9, []), listingIds: ["abc:garden"] }, keyring)).toBe("rejected");
    expect(await applyKillList(homePath, signed(4, []), keyring)).toBe("stale");
    expect(JSON.parse(await readFile(killListPath(homePath), "utf8"))).toEqual({ sequence: 5, listingIds: ["abc:garden"] });
    expect(await applyKillList(homePath, signed(6, []), keyring)).toBe("applied");
    expect(await isQuarantined(homePath, "garden")).toBe(false);
  });

  it("a list at the stored sequence is taken only when it names the same listings (Codex r5 P1-2)", async () => {
    await installed("garden", "abc:garden");
    await installed("notes", "abc:notes");
    expect(await applyKillList(homePath, signed(7, ["abc:garden", "abc:notes"]), keyring)).toBe("applied");
    // The same list again (any order): nothing to do, and not an error.
    expect(await applyKillList(homePath, signed(7, ["abc:notes", "abc:garden"]), keyring)).toBe("applied");
    // A correctly signed list at the same sequence with other contents neither releases nor adds.
    expect(await applyKillList(homePath, signed(7, ["abc:notes"]), keyring)).toBe("rejected");
    expect(await applyKillList(homePath, signed(7, []), keyring)).toBe("rejected");
    expect(await applyKillList(homePath, signed(7, ["abc:garden", "abc:notes", "abc:other"]), keyring)).toBe("rejected");
    expect(JSON.parse(await readFile(killListPath(homePath), "utf8"))).toEqual({ sequence: 7, listingIds: ["abc:garden", "abc:notes"] });
    expect(await isQuarantined(homePath, "garden")).toBe(true);
    expect(await applyKillList(homePath, signed(8, ["abc:notes"]), keyring)).toBe("applied");
    expect(await isQuarantined(homePath, "garden")).toBe(false);
  });

  it("the guard refuses a quarantined app's documents and serves others", async () => {
    await installed("garden", "abc:garden");
    await installed("notes", "abc:notes");
    await applyKillList(homePath, signed(1, ["abc:garden"]), keyring);
    const app = new Hono();
    app.use("/apps/:slug/*", storeQuarantineGuard(homePath));
    app.get("/apps/:slug/*", c => c.text("app"));
    const blocked = await app.request("/apps/garden/index.html");
    expect(blocked.status).toBe(403);
    expect(await blocked.text()).toContain("Removed from the Matrix Store for safety");
    expect((await app.request("/apps/notes/index.html")).status).toBe(200);
  });

  it("the poller applies the list on start and survives a failed fetch", async () => {
    await installed("garden", "abc:garden");
    let calls = 0;
    const poller = createStoreKillListPoller({ homePath, keyring: async () => keyring, intervalMs: 10, fetchList: async () => { calls += 1; if (calls === 1) throw new Error("down"); return signed(2, ["abc:garden"]); } });
    poller.start();
    for (let i = 0; i < 100 && !(await isQuarantined(homePath, "garden")); i += 1) await new Promise(r => setTimeout(r, 10));
    poller.stop();
    expect(await isQuarantined(homePath, "garden")).toBe(true);
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});
