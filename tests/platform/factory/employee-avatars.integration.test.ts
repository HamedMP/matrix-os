/**
 * Employee avatars for Slack (spec 2730 "Employees"): only the owner's main
 * computer uploads, images are checked by magic bytes and size, each upload
 * rotates the unguessable public token, and the public path serves only known
 * tokens with long cache headers.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FACTORY_AVATAR_MAX_BYTES, FactoryAvatarPutResponseSchema } from "@matrix-os/contracts/factory/client";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { AccountDeletionRepository } from "../../../packages/platform/src/account-deletion/repository.js";
import {
  createFactoryEmployeeAvatarRoutes, factoryAvatarPublicOrigin, isFactoryAvatarUrl,
} from "../../../packages/platform/src/factory/employee-avatars.js";
import {
  ADA, EXTRA, MAIN, OTHER_OWNER_EMP, SECRET, createFactoryPlatformDb, destroyTestPlatformDb, insertMachine, runtimeHeaders, runtimeTokenFor,
  type MachineSpec,
} from "./fixtures.js";

const ORIGIN = "https://api.example.com";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
const BOB_MAIN: MachineSpec = { machineId: "m-bob-main", clerkUserId: "user_bob", handle: "bob", runtimeSlot: "primary", provisioningClass: "customer" };

let db: PlatformDB;
let routes: ReturnType<typeof createFactoryEmployeeAvatarRoutes>;

beforeEach(async () => {
  db = await createFactoryPlatformDb();
  for (const spec of [MAIN, ADA, EXTRA, OTHER_OWNER_EMP, BOB_MAIN]) await insertMachine(db, spec);
  routes = createFactoryEmployeeAvatarRoutes({ db, platformSecret: SECRET, publicOrigin: ORIGIN, log: () => undefined });
});
afterEach(async () => { await destroyTestPlatformDb(db); });

function put(spec: MachineSpec, employeeId: string, body: Uint8Array, method = "PUT") {
  const headers = { ...runtimeHeaders(spec, runtimeTokenFor(spec)), "content-type": "application/octet-stream" };
  return routes.app.request(`/internal/factory/employee-avatars/${employeeId}`, { method, headers, body: method === "PUT" ? body : undefined });
}

async function upload(spec: MachineSpec, employeeId: string, body: Uint8Array): Promise<string> {
  const response = await put(spec, employeeId, body);
  expect(response.status).toBe(200);
  return FactoryAvatarPutResponseSchema.parse(await response.json()).url;
}

describe("employee avatars", () => {
  // Fault detected: Slack could not show the employee's face, or the URL was guessable/listable.
  it("serves an uploaded avatar at an unguessable public URL with long cache headers", async () => {
    const url = await upload(MAIN, "emp_ada000001", PNG);
    expect(url).toMatch(/^https:\/\/api\.example\.com\/factory\/avatars\/[A-Za-z0-9_-]{43}$/);
    expect(isFactoryAvatarUrl(url, ORIGIN)).toBe(true);
    const served = await routes.app.request(new URL(url).pathname);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(served.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);
    const etag = served.headers.get("etag")!;
    expect((await routes.app.request(new URL(url).pathname, { headers: { "if-none-match": etag } })).status).toBe(304);
    expect((await routes.app.request("/factory/avatars/")).status).toBe(404);
    expect((await routes.app.request(`/factory/avatars/${"A".repeat(43)}`)).status).toBe(404);
  });

  // Fault detected: an old URL kept serving a replaced or removed image.
  it("rotates the token on each upload and removes the image on delete", async () => {
    const first = await upload(MAIN, "emp_ada000001", PNG);
    const second = await upload(MAIN, "emp_ada000001", JPEG);
    expect(second).not.toBe(first);
    expect((await routes.app.request(new URL(first).pathname)).status).toBe(404);
    const served = await routes.app.request(new URL(second).pathname);
    expect(served.headers.get("content-type")).toBe("image/jpeg");
    const removed = await put(MAIN, "emp_ada000001", PNG, "DELETE");
    expect(await removed.json()).toEqual({ removed: true });
    expect((await routes.app.request(new URL(second).pathname)).status).toBe(404);
  });

  // Fault detected: a non-image or oversized body was stored and served from the platform origin.
  it("refuses bodies that are not PNG, JPEG or WebP, and oversized images", async () => {
    const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>");
    const bad = await put(MAIN, "emp_ada000001", svg);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: { code: "avatar_invalid" } });
    const big = new Uint8Array(FACTORY_AVATAR_MAX_BYTES + 1);
    big.set(PNG);
    expect((await put(MAIN, "emp_ada000001", big)).status).toBe(400);
    const huge = new Uint8Array(FACTORY_AVATAR_MAX_BYTES + 4096);
    huge.set(PNG);
    expect((await put(MAIN, "emp_ada000001", huge)).status).toBe(413);
    expect((await put(MAIN, "not-an-employee", PNG)).status).toBe(404);
  });

  // Fault detected: an employee computer or another computer could publish images under the owner's name.
  it("accepts only the owner's main computer", async () => {
    expect((await put(ADA, "emp_ada000001", PNG)).status).toBe(403);
    expect((await put(EXTRA, "emp_ada000001", PNG)).status).toBe(403);
    const forged = await routes.app.request("/internal/factory/employee-avatars/emp_ada000001", {
      method: "PUT", headers: runtimeHeaders(MAIN, "x".repeat(64)), body: PNG,
    });
    expect(forged.status).toBe(401);
  });

  // Fault detected: one owner replaced or removed another owner's employee avatar.
  it("keys avatars by owner", async () => {
    const mine = await upload(MAIN, "emp_shared0001", PNG);
    const theirs = await upload(BOB_MAIN, "emp_shared0001", JPEG);
    expect(theirs).not.toBe(mine);
    expect((await routes.app.request(new URL(mine).pathname)).headers.get("content-type")).toBe("image/png");
    await put(BOB_MAIN, "emp_shared0001", PNG, "DELETE");
    expect((await routes.app.request(new URL(mine).pathname)).status).toBe(200);
  });

  // Fault detected: an upload admitted while the owner's account was being erased left a row (and a public image URL)
  // behind after account deletion removed the owner's avatars.
  it("refuses uploads once account deletion has started, and still allows removal", async () => {
    const deletionSecret = "factory-deletion-secret-with-32-bytes-min";
    routes = createFactoryEmployeeAvatarRoutes({
      db, platformSecret: SECRET, publicOrigin: ORIGIN, env: { ACCOUNT_DELETION_SECRET: deletionSecret } as NodeJS.ProcessEnv, log: () => undefined,
    });
    const kept = await upload(MAIN, "emp_ada000001", PNG);
    await new AccountDeletionRepository(db.kysely, { secret: deletionSecret, now: () => new Date() })
      .accept({ clerkUserId: "user_owner", appleTokens: [] }, false);
    const refused = await put(MAIN, "emp_ada000002", PNG);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: { code: "forbidden" } });
    const replaced = await put(MAIN, "emp_ada000001", JPEG);
    expect(replaced.status).toBe(403);
    expect((await routes.app.request(new URL(kept).pathname)).headers.get("content-type")).toBe("image/png");
    expect(await (await put(MAIN, "emp_ada000001", PNG, "DELETE")).json()).toEqual({ removed: true });
    expect((await upload(BOB_MAIN, "emp_ada000002", PNG))).toMatch(/^https:/);
  });

  it("builds URLs on the configured public origin, else the API origin", () => {
    expect(factoryAvatarPublicOrigin({ MATRIX_FACTORY_AVATAR_PUBLIC_ORIGIN: "https://cdn.example.com/x" } as NodeJS.ProcessEnv)).toBe("https://cdn.example.com");
    expect(factoryAvatarPublicOrigin({ MATRIX_API_ORIGIN: "https://api.example.com" } as NodeJS.ProcessEnv)).toBe("https://api.example.com");
    expect(isFactoryAvatarUrl(`https://evil.example.com/factory/avatars/${"a".repeat(43)}`, ORIGIN)).toBe(false);
    expect(isFactoryAvatarUrl(`${ORIGIN}/factory/avatars/${"a".repeat(43)}?x=1`, ORIGIN)).toBe(false);
  });
});
