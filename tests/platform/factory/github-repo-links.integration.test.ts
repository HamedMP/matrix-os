/**
 * Connecting GitHub repos (Control Tower "Connect GitHub repo"): links live in
 * the platform DB instead of MATRIX_FACTORY_GITHUB_SOURCES. Only a
 * factory-enabled owner may list and link, only repos the Matrix Factory app
 * reaches through an operator-allowlisted account, one owner per repo; token
 * minting and webhook routing follow the links.
 */
import { createHmac, generateKeyPairSync } from "node:crypto";
import type { Context } from "hono";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FACTORY_GITHUB_LISTING_LIMITS, FactoryGithubInstallationsResponseSchema, FactoryGithubRepoLinksResponseSchema,
  LinkFactoryGithubRepoResponseSchema, factoryGithubRepoPath,
} from "@matrix-os/contracts/factory/client";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { eraseOwnerPlatformData } from "../../../packages/platform/src/account-deletion/cleanup-data.js";
import { AccountDeletionRepository } from "../../../packages/platform/src/account-deletion/repository.js";
import { registerPlatformFactory, type PlatformFactory } from "../../../packages/platform/src/factory/register.js";
import { createSubstrateRegistry } from "../../../packages/platform/src/substrates/registry.js";
import {
  ADA, MAIN, SECRET, createFactoryPlatformDb, destroyTestPlatformDb, flagAccess, insertMachine, runtimeHeaders, runtimeTokenFor,
} from "./fixtures.js";

const APP_ORIGIN = "https://app.example.com";
const WEBHOOK_SECRET = "w".repeat(32);
const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const ENV = {
  PLATFORM_SECRET: SECRET, MATRIX_APP_ORIGIN: APP_ORIGIN,
  MATRIX_FACTORY_GITHUB_APP_ID: "777", MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY: key, MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
};

const installation = (id: number, login: string, type = "User") => ({ id, account: { login, type, avatar_url: "https://x" } });

/** A fake GitHub API: HamedMP (allowlisted) installed the app on 42; `stranger` (not allowlisted) on 50. */
function fakeGithub(overrides: { appStatus?: number } = {}) {
  const calls: Array<{ method: string; path: string; auth: string; timed: boolean; redirect?: RequestRedirect }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const { search } = new URL(url);
    // GitHub matches owner and repo names case-insensitively.
    const pathname = new URL(url).pathname.toLowerCase();
    const method = init?.method ?? "GET";
    const headers = init?.headers as Record<string, string>;
    calls.push({ method, path: `${new URL(url).pathname}${search}`, auth: headers.authorization, timed: init?.signal instanceof AbortSignal, redirect: init?.redirect });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (pathname === "/app") return overrides.appStatus ? json({ message: "Bad credentials" }, overrides.appStatus) : json({ slug: "matrix-factory-dev" });
    if (pathname === "/app/installations") return json([installation(42, "HamedMP"), installation(50, "stranger", "Organization")]);
    const mint = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(pathname);
    if (mint && method === "POST") return json({ token: `ghs_installation_${mint[1]}`, expires_at: "2026-11-29T11:00:00Z" }, 201);
    if (pathname === "/installation/token" && method === "DELETE") return new Response(null, { status: 204 });
    if (pathname === "/installation/repositories") {
      return json({ total_count: 3, repositories: [{ full_name: "HamedMP/matrix-os", private: false }, { full_name: "HamedMP/secret", private: true }] });
    }
    if (pathname === "/repos/hamedmp/matrix-os/installation" || pathname === "/repos/hamedmp/secret/installation") return json(installation(42, "HamedMP"));
    if (pathname === "/repos/stranger/app/installation") return json(installation(50, "stranger", "Organization"));
    if (pathname.endsWith("/installation")) return json({ message: "Not Found" }, 404);
    return json({ message: "unexpected" }, 500);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

let db: PlatformDB;
let factory: PlatformFactory;
let app: Hono;
let github: ReturnType<typeof fakeGithub>;
const delivered = vi.fn(async () => new Response(null, { status: 202 }));

async function mount(env: Record<string, string> = {}, githubOverrides: Parameters<typeof fakeGithub>[0] = {}) {
  github = fakeGithub(githubOverrides);
  app = new Hono();
  factory = registerPlatformFactory(app, {
    env: { ...ENV, ...env }, db, platformJwtSecret: "", legacyContainerRoutingEnabled: false, log: () => {},
    access: flagAccess(["user_owner", "user_bob"]),
    authenticate: async (c: Context) => {
      const who = c.req.header("x-test-user");
      return who ? { clerkUserId: who } : null;
    },
    githubFetch: github.fetchImpl,
    fetchUpstream: delivered,
    substrates: createSubstrateRegistry([{
      kind: "vps", startsOnDemand: false, ensureRunning: async () => ({ state: "running" }),
      resolveUpstream: () => ({ url: "https://203.0.113.10:443/api/internal/factory/deliver", hostHeader: "x" }),
    }]),
  });
  await factory.start();
}

beforeEach(async () => {
  db = await createFactoryPlatformDb();
  await insertMachine(db, MAIN);
  await insertMachine(db, ADA);
  delivered.mockClear();
});
afterEach(async () => {
  factory?.shutdown();
  await destroyTestPlatformDb(db);
});

const asUser = (user: string, extra: Record<string, string> = {}) => ({ "x-test-user": user, origin: APP_ORIGIN, "content-type": "application/json", ...extra });
const link = (repo: string, user = "user_owner", extra: Record<string, string> = {}) =>
  app.request("/api/auth/factory/github/repos", { method: "POST", headers: asUser(user, extra), body: JSON.stringify({ repo }) });
const token = (repo: string) => app.request("/internal/factory/github-token", {
  method: "POST", headers: runtimeHeaders(ADA, runtimeTokenFor(ADA)), body: JSON.stringify({ repo, purpose: "read" }),
});
function webhook(repo: string) {
  const body = JSON.stringify({ action: "opened", repository: { full_name: repo }, pull_request: { number: 1, title: "t" } });
  return app.request("/webhooks/factory/github", {
    method: "POST", body,
    headers: {
      "x-github-event": "pull_request", "x-github-delivery": "d-1",
      "x-hub-signature-256": `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex")}`,
    },
  });
}

describe("connecting GitHub repos", () => {
  // Fault: the picker shows installations on accounts the operator never allowed, or loses which repos are linked.
  it("lists only allowlisted installations with their repos and the owner's links", async () => {
    await mount();
    expect((await link("HamedMP/matrix-os")).status).toBe(201);
    const response = await app.request("/api/auth/factory/github/installations", { headers: asUser("user_owner") });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = FactoryGithubInstallationsResponseSchema.parse(await response.json());
    expect(body.installations).toEqual([{
      installationId: 42, account: "HamedMP", accountType: "User", truncated: true,
      repositories: [{ repo: "HamedMP/matrix-os", private: false, linked: true }, { repo: "HamedMP/secret", private: true, linked: false }],
    }]);
    // App JWT for app calls, the installation token only for its own repo listing; every call bounded and redirect-proof.
    expect(github.calls.find((call) => call.path === "/installation/repositories?per_page=100")?.auth).toBe("Bearer ghs_installation_42");
    expect(github.calls.every((call) => call.timed && call.redirect === "error")).toBe(true);
  });

  // Fault: a repo the app cannot reach, or one reached only through a non-allowlisted account, becomes routable.
  it("links a reachable repo once and refuses unreachable or non-allowlisted ones alike", async () => {
    await mount();
    const created = await link("HamedMP/matrix-os");
    expect(created.status).toBe(201);
    const { link: linked, duplicate } = LinkFactoryGithubRepoResponseSchema.parse(await created.json());
    expect({ repo: linked.repo, installationId: linked.installationId, duplicate }).toEqual({ repo: "HamedMP/matrix-os", installationId: 42, duplicate: false });
    const again = await link("hamedmp/MATRIX-OS");
    expect(again.status).toBe(200);
    expect((await again.json()).duplicate).toBe(true);
    for (const repo of ["HamedMP/not-installed", "stranger/app"]) {
      const refused = await link(repo);
      expect(refused.status, repo).toBe(404);
      expect(await refused.json()).toEqual({ error: { code: "github_repo_unavailable" } });
    }
    const listed = FactoryGithubRepoLinksResponseSchema.parse(await (await app.request("/api/auth/factory/github/repos", { headers: asUser("user_owner") })).json());
    expect(listed.repos.map((entry) => entry.repo)).toEqual(["HamedMP/matrix-os"]);
  });

  // Fault: two owners claim one repo, so its webhooks and tokens route to the wrong factory.
  it("keeps each repo with one owner", async () => {
    await mount();
    expect((await link("HamedMP/matrix-os")).status).toBe(201);
    const taken = await link("HamedMP/matrix-os", "user_bob");
    expect(taken.status).toBe(409);
    expect(await taken.json()).toEqual({ error: { code: "github_repo_taken" } });
  });

  // Fault: someone without the software-factory flag, a runtime token, a cross-site page or an oversized body gets through.
  it("refuses callers who may not link and malformed requests", async () => {
    await mount();
    const refused = await link("HamedMP/matrix-os", "user_stranger");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: { code: "factory_not_enabled" } });
    expect((await app.request("/api/auth/factory/github/installations", { headers: asUser("user_stranger") })).status).toBe(403);
    expect((await app.request("/api/auth/factory/github/repos", { method: "POST", headers: { "content-type": "application/json", origin: APP_ORIGIN }, body: "{}" })).status).toBe(401);
    expect((await link("HamedMP/matrix-os", "user_owner", { origin: "https://evil.example" })).status).toBe(403);
    expect((await link("HamedMP/matrix-os", "user_owner", { authorization: `Bearer ${"a".repeat(64)}` })).status).toBe(401);
    expect((await link("../etc")).status).toBe(400);
    const huge = await app.request("/api/auth/factory/github/repos", {
      method: "POST", headers: asUser("user_owner"), body: JSON.stringify({ repo: "HamedMP/matrix-os", pad: "x".repeat(70_000) }),
    });
    expect(huge.status).toBe(413);
    expect(github.calls.filter((call) => call.path.endsWith("/installation"))).toHaveLength(0);
  });

  // Fault: GitHub being down surfaces its message, or a failure links the repo anyway.
  it("answers github_unavailable without linking when GitHub fails", async () => {
    await mount();
    (github.fetchImpl as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => new Response("{\"message\":\"Bad credentials\"}", { status: 401 }));
    const response = await link("HamedMP/matrix-os");
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: { code: "github_unavailable" } });
    expect(await factory.links.findByRepo("HamedMP/matrix-os")).toBeUndefined();
  });

  // Fault: an owner links repos without bound.
  it("caps links per owner", async () => {
    await mount();
    await factory.links.seed(Array.from({ length: FACTORY_GITHUB_LISTING_LIMITS.linkedRepos }, (_, i) => ({
      ownerClerkUserId: "user_owner", repo: `HamedMP/repo-${i}`, installationId: 42,
    })), new Date());
    const response = await link("HamedMP/matrix-os");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: { code: "factory_repo_limit" } });
  });

  // Fault: token minting or webhook routing still reads env, so a link (or an unlink) has no effect.
  it("routes tokens and webhooks by the links, and unlinking stops both", async () => {
    await mount();
    expect((await token("HamedMP/matrix-os")).status).toBe(403);
    expect((await webhook("HamedMP/matrix-os")).status).toBe(202);
    expect(delivered).not.toHaveBeenCalled();
    await link("HamedMP/matrix-os");
    const minted = await token("HamedMP/matrix-os");
    expect(minted.status).toBe(200);
    // The bot login comes from the app slug, not an env var.
    expect((await minted.json()).botLogin).toBe("matrix-factory-dev[bot]");
    expect((await webhook("HamedMP/matrix-os")).status).toBe(202);
    expect(delivered).toHaveBeenCalledTimes(1);
    const removed = await app.request(factoryGithubRepoPath("HamedMP/matrix-os"), { method: "DELETE", headers: asUser("user_owner") });
    expect(await removed.json()).toEqual({ removed: true });
    // Tokens an employee already holds stop working too: the platform revokes the ones it issued for the repo.
    const revoked = github.calls.filter((call) => call.method === "DELETE" && call.path === "/installation/token");
    expect(revoked.map((call) => call.auth)).toEqual(["Bearer ghs_installation_42"]);
    expect(revoked.every((call) => call.timed && call.redirect === "error")).toBe(true);
    expect((await token("HamedMP/matrix-os")).status).toBe(403);
    expect((await app.request(factoryGithubRepoPath("HamedMP/matrix-os"), { method: "DELETE", headers: asUser("user_bob") })).status).toBe(200);
    expect((await app.request("/api/auth/factory/github/repos/x/a..b", { method: "DELETE", headers: asUser("user_owner") })).status).toBe(400);
  });

  // Fault: after the app is reinstalled, reconnecting reports success but tokens still use the removed installation.
  it("moves an existing link to the installation GitHub reports on reconnect", async () => {
    await mount();
    await factory.links.seed([{ ownerClerkUserId: "user_owner", repo: "HamedMP/matrix-os", installationId: 41 }], new Date());
    const again = await link("HamedMP/matrix-os");
    expect(again.status).toBe(200);
    const body = LinkFactoryGithubRepoResponseSchema.parse(await again.json());
    expect({ installationId: body.link.installationId, duplicate: body.duplicate }).toEqual({ installationId: 42, duplicate: true });
    expect((await factory.links.findByRepo("HamedMP/matrix-os"))?.installationId).toBe(42);
  });

  // Fault: a deleted account keeps its repo claims, so nobody can link those repos again.
  it("releases an owner's repos when the account is erased", async () => {
    await mount();
    expect((await link("HamedMP/matrix-os")).status).toBe(201);
    await db.executor.updateTable("user_machines").set({ status: "deleted", deleted_at: new Date().toISOString() })
      .where("clerk_user_id", "=", "user_owner").execute();
    await eraseOwnerPlatformData(db, "user_owner");
    expect(await factory.links.findByRepo("HamedMP/matrix-os")).toBeUndefined();
    expect((await link("HamedMP/matrix-os", "user_bob")).status).toBe(201);
  });

  // Fault: a link admitted while the account is being erased survives cleanup and reserves the repo for a deleted owner.
  it("refuses new links once account deletion has started", async () => {
    const deletionSecret = "factory-deletion-secret-with-32-bytes-min";
    await mount({ ACCOUNT_DELETION_SECRET: deletionSecret });
    await new AccountDeletionRepository(db.kysely, { secret: deletionSecret, now: () => new Date() })
      .accept({ clerkUserId: "user_owner", appleTokens: [] }, false);
    const refused = await link("HamedMP/matrix-os");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: { code: "forbidden" } });
    expect(await factory.links.findByRepo("HamedMP/matrix-os")).toBeUndefined();
    expect((await link("HamedMP/matrix-os", "user_bob")).status).toBe(201);
  });

  // Fault: the env seed is lost on the move to the DB, or it moves a repo an owner already linked elsewhere.
  it("seeds MATRIX_FACTORY_GITHUB_SOURCES links that are not there yet", async () => {
    await mount();
    await link("HamedMP/matrix-os", "user_bob");
    factory.shutdown();
    await mount({
      MATRIX_FACTORY_GITHUB_SOURCES: JSON.stringify({ user_owner: [{ repo: "HamedMP/matrix-os", installationId: 42 }, { repo: "HamedMP/seeded", installationId: 42 }] }),
    });
    expect((await factory.links.findByRepo("HamedMP/matrix-os"))?.ownerClerkUserId).toBe("user_bob");
    expect((await factory.links.findByRepo("hamedmp/seeded"))?.ownerClerkUserId).toBe("user_owner");
  });

  // Fault: a restart seeds an owner past the link cap, so list() hides a repo that tokens and webhooks still use.
  it("does not seed an owner past the link cap", async () => {
    await mount();
    const cap = FACTORY_GITHUB_LISTING_LIMITS.linkedRepos;
    await factory.links.seed(Array.from({ length: cap }, (_, i) => ({
      ownerClerkUserId: "user_owner", repo: `HamedMP/repo-${i}`, installationId: 42,
    })), new Date());
    const written = await factory.links.seed([
      { ownerClerkUserId: "user_owner", repo: "HamedMP/repo-0", installationId: 42 },
      { ownerClerkUserId: "user_owner", repo: "HamedMP/over-cap", installationId: 42 },
      { ownerClerkUserId: "user_bob", repo: "HamedMP/bobs", installationId: 42 },
    ], new Date());
    expect(written).toBe(1);
    expect(await factory.links.findByRepo("HamedMP/over-cap")).toBeUndefined();
    expect((await factory.links.list("user_owner")).length).toBe(cap);
    expect((await factory.links.findByRepo("HamedMP/bobs"))?.ownerClerkUserId).toBe("user_bob");
  });

  // Fault: a restart re-seeds an erased owner's repos from the env, reserving them for a deleted account.
  it("does not seed links for an owner whose account deletion has started", async () => {
    const deletionSecret = "factory-deletion-secret-with-32-bytes-min";
    await new AccountDeletionRepository(db.kysely, { secret: deletionSecret, now: () => new Date() })
      .accept({ clerkUserId: "user_owner", appleTokens: [] }, false);
    await mount({
      ACCOUNT_DELETION_SECRET: deletionSecret,
      MATRIX_FACTORY_GITHUB_SOURCES: JSON.stringify({
        user_owner: [{ repo: "HamedMP/matrix-os", installationId: 42 }], user_bob: [{ repo: "HamedMP/bobs", installationId: 42 }],
      }),
    });
    expect(await factory.links.findByRepo("HamedMP/matrix-os")).toBeUndefined();
    expect((await factory.links.findByRepo("HamedMP/bobs"))?.ownerClerkUserId).toBe("user_bob");
    expect((await link("HamedMP/matrix-os", "user_bob")).status).toBe(201);
  });

  // Fault: an unreachable GitHub at startup blocks the factory or leaves attribution empty.
  it("falls back to the default bot login when the app slug cannot be read", async () => {
    await mount({}, { appStatus: 500 });
    await link("HamedMP/matrix-os");
    expect((await (await token("HamedMP/matrix-os")).json()).botLogin).toBe("matrix-factory[bot]");
  });
});

describe("factory access for the main computer", () => {
  // Fault: Control Tower shows the factory to owners the flag turned off, or a factory computer learns its owner's flags.
  it("answers the owner's software-factory flag to the main computer only", async () => {
    await mount();
    const ask = (spec: typeof MAIN, bearer: string) => app.request("/internal/factory/access", { headers: runtimeHeaders(spec, bearer) });
    const main = await ask(MAIN, runtimeTokenFor(MAIN));
    expect(main.status).toBe(200);
    expect(await main.json()).toEqual({ enabled: true });
    expect((await ask(ADA, runtimeTokenFor(ADA))).status).toBe(403);
    expect((await app.request("/internal/factory/access")).status).toBe(400);
    await insertMachine(db, { machineId: "m-carol", clerkUserId: "user_carol", handle: "carol", runtimeSlot: "primary" });
    const carol = await ask({ machineId: "m-carol", handle: "carol", runtimeSlot: "primary" }, runtimeTokenFor({ machineId: "m-carol", handle: "carol", runtimeSlot: "primary" }));
    expect(await carol.json()).toEqual({ enabled: false });
  });

  // Fault: with FACTORY_ENABLED=false (no GitHub app credentials) Control Tower still reports the factory as available.
  it("answers false for a flag-enabled owner when the factory capability is not installed", async () => {
    await mount({ MATRIX_FACTORY_GITHUB_APP_ID: "", MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY: "", MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET: "" });
    const main = await app.request("/internal/factory/access", { headers: runtimeHeaders(MAIN, runtimeTokenFor(MAIN)) });
    expect(main.status).toBe(200);
    expect(await main.json()).toEqual({ enabled: false });
    expect(await factory.access.allowed("user_owner")).toBe(false);
  });
});
