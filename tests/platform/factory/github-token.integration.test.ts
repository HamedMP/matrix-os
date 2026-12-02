/**
 * Factory GitHub tokens (spec 2730 D4): one repo linked to the owner, only
 * the purpose's permissions, ≤ 1 hour, 10 s deadline, bounded cache.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { parsePlatformFactoryConfig, type FactoryGithubConfig } from "../../../packages/platform/src/factory/config.js";
import {
  FACTORY_GITHUB_PERMISSIONS, createFactoryGithubTokenMinter, createFactoryGithubTokenRoutes,
} from "../../../packages/platform/src/factory/github-token.js";
import { createFactoryGithubRepoLinkStore, type FactoryGithubRepoLinkStore } from "../../../packages/platform/src/factory/github-repo-links.js";
import {
  ADA, MAIN, OTHER_OWNER_EMP, SECRET, createFactoryPlatformDb, destroyTestPlatformDb, handleToken, insertMachine, runtimeHeaders,
  runtimeTokenFor,
} from "./fixtures.js";

const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const github = parsePlatformFactoryConfig({
  PLATFORM_SECRET: SECRET,
  MATRIX_FACTORY_GITHUB_APP_ID: "777",
  MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY: key,
  MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET: "w".repeat(32),
}).github as FactoryGithubConfig;
const LINKED = [
  { ownerClerkUserId: "user_owner", repo: "HamedMP/matrix-os", installationId: 42 },
  { ownerClerkUserId: "user_bob", repo: "bob/app", installationId: 43 },
];

let db: PlatformDB;
let links: FactoryGithubRepoLinkStore;
beforeEach(async () => {
  db = await createFactoryPlatformDb();
  for (const machine of [MAIN, ADA, OTHER_OWNER_EMP]) await insertMachine(db, machine);
  links = createFactoryGithubRepoLinkStore(db);
  await links.seed(LINKED, new Date());
});
const botLogin = async () => "matrix-factory[bot]";
afterEach(async () => destroyTestPlatformDb(db));

function fakeGithub(expiresAt: string | (() => string) = "2026-11-29T11:00:00Z") {
  const calls: Array<{ url: string; body: unknown; signal: boolean; redirect?: RequestRedirect }> = [];
  let n = 0;
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body)), signal: init?.signal instanceof AbortSignal, redirect: init?.redirect });
    n += 1;
    return new Response(JSON.stringify({ token: `ghs_token_${n}`, expires_at: typeof expiresAt === "function" ? expiresAt() : expiresAt }), { status: 201 });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

describe("GitHub token route", () => {
  const clock = () => new Date("2026-11-29T10:00:00Z");

  // Fault: a token covers more than one repo, gets workflow or admin rights, or outlives an hour.
  it("mints a one-repo token with only the purpose's permissions", async () => {
    const { fetchImpl, calls } = fakeGithub("2026-11-29T15:00:00Z");
    const app = createFactoryGithubTokenRoutes({ db, platformSecret: SECRET, sources: links, botLogin, minter: createFactoryGithubTokenMinter({ config: github, fetchImpl, now: clock }) });
    const response = await app.request("/internal/factory/github-token", {
      method: "POST", headers: runtimeHeaders(ADA, runtimeTokenFor(ADA)), body: JSON.stringify({ repo: "hamedmp/MATRIX-os", purpose: "push" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ token: "ghs_token_1", expiresAt: "2026-11-29T11:00:00.000Z", botLogin: "matrix-factory[bot]" });
    expect(calls).toEqual([{
      url: "https://api.github.com/app/installations/42/access_tokens",
      body: { repositories: ["matrix-os"], permissions: { metadata: "read", contents: "write", pull_requests: "write" } },
      signal: true, redirect: "error",
    }]);
    for (const permissions of Object.values(FACTORY_GITHUB_PERMISSIONS)) {
      expect(Object.keys(permissions)).not.toContain("workflows");
      expect(Object.keys(permissions)).not.toContain("administration");
    }
  });

  // Fault: an owner's computer gets a token for a repo outside its sources, or the coordinator can push.
  it("refuses other owners' repos, unknown repos and purposes outside the computer's role", async () => {
    const { fetchImpl, calls } = fakeGithub();
    const app = createFactoryGithubTokenRoutes({ db, platformSecret: SECRET, sources: links, botLogin, minter: createFactoryGithubTokenMinter({ config: github, fetchImpl, now: clock }) });
    const ask = (from: typeof ADA, token: string, body: unknown) => app.request("/internal/factory/github-token", {
      method: "POST", headers: runtimeHeaders(from, token), body: JSON.stringify(body),
    });
    expect((await ask(ADA, runtimeTokenFor(ADA), { repo: "bob/app", purpose: "read" })).status).toBe(403);
    expect((await ask(ADA, runtimeTokenFor(ADA), { repo: "HamedMP/other", purpose: "read" })).status).toBe(403);
    expect((await ask(MAIN, handleToken(), { repo: "HamedMP/matrix-os", purpose: "push" })).status).toBe(403);
    expect((await ask(ADA, runtimeTokenFor(ADA), { repo: "HamedMP/matrix-os", purpose: "admin" })).status).toBe(400);
    expect((await ask(ADA, handleToken(), { repo: "HamedMP/matrix-os", purpose: "read" })).status).toBe(401);
    expect(calls).toHaveLength(0);
    expect((await ask(MAIN, handleToken(), { repo: "HamedMP/matrix-os", purpose: "read" })).status).toBe(200);
    expect((await ask(OTHER_OWNER_EMP, runtimeTokenFor(OTHER_OWNER_EMP), { repo: "bob/app", purpose: "comment" })).status).toBe(200);
  });

  // Fault: GitHub being down leaks its error, or a hang blocks the runner.
  it("answers github_unavailable when GitHub fails", async () => {
    const failing = vi.fn(async () => new Response("{\"message\":\"Bad credentials\"}", { status: 401 })) as unknown as typeof fetch;
    const app = createFactoryGithubTokenRoutes({ db, platformSecret: SECRET, sources: links, botLogin, minter: createFactoryGithubTokenMinter({ config: github, fetchImpl: failing, now: clock }) });
    const response = await app.request("/internal/factory/github-token", {
      method: "POST", headers: runtimeHeaders(ADA, runtimeTokenFor(ADA)), body: JSON.stringify({ repo: "HamedMP/matrix-os", purpose: "read" }),
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: { code: "github_unavailable" } });
  });

  // Fault: a token request in flight while the owner unlinks the repo returns a fresh token
  // that the unlink's revocation sweep never saw, so the computer keeps repo access for an hour.
  it("revokes and refuses a token minted while the repo was being unlinked", async () => {
    const revoked: string[] = [];
    const minter = createFactoryGithubTokenMinter({
      config: github, now: clock,
      fetchImpl: (async (url: string, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          revoked.push(String((init.headers as Record<string, string>).authorization));
          return new Response(null, { status: 204 });
        }
        // The unlink lands while GitHub is minting: the link is deleted, then the sweep runs on an empty cache.
        await links.unlink("user_owner", "HamedMP/matrix-os");
        await minter.revokeRepo("HamedMP/matrix-os");
        return new Response(JSON.stringify({ token: "ghs_raced", expires_at: "2026-11-29T11:00:00Z" }), { status: 201 });
      }) as unknown as typeof fetch,
    });
    const app = createFactoryGithubTokenRoutes({ db, platformSecret: SECRET, sources: links, botLogin, minter });
    const response = await app.request("/internal/factory/github-token", {
      method: "POST", headers: runtimeHeaders(ADA, runtimeTokenFor(ADA)), body: JSON.stringify({ repo: "HamedMP/matrix-os", purpose: "push" }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: { code: "forbidden" } });
    expect(revoked).toEqual(["Bearer ghs_raced"]);
    expect(minter.cacheSize).toBe(0);
  });
});

describe("token cache", () => {
  // Fault: every stage mints a new token (GitHub rate limit), a near-expiry token is reused, or the cache grows unbounded.
  it("reuses a token with > 10 minutes left, re-mints near expiry, and stays bounded", async () => {
    let now = new Date("2026-11-29T10:00:00Z").getTime();
    const { fetchImpl, calls } = fakeGithub(() => new Date(now + 60 * 60 * 1000).toISOString());
    const minter = createFactoryGithubTokenMinter({ config: github, fetchImpl, now: () => new Date(now), maxCache: 2 });
    const source = (await links.findByRepo("hamedmp/matrix-os"))!;
    expect((await minter.mint(source, "read")).token).toBe("ghs_token_1");
    expect((await minter.mint(source, "read")).token).toBe("ghs_token_1");
    now += 51 * 60 * 1000;
    expect((await minter.mint(source, "read")).token).toBe("ghs_token_2");
    await minter.mint(source, "push");
    await minter.mint(source, "comment");
    expect(minter.cacheSize).toBe(2);
    expect(calls).toHaveLength(4);
  });
});
