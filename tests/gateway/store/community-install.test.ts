import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StoreInstallJobSchema, StoreInstallPlanSchema, StoreInstalledPageSchema, storeSignaturePayload, type StoreInstallJob, type StoreListing, type StoreSignedArtifact } from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const LISTING_ID = "abc123:garden";
let root: string, homePath: string;

function artifactBytes(files: Record<string, string>): Buffer {
  return Buffer.from(JSON.stringify({ format: "matrix-store-artifact/1", files: Object.entries(files).map(([path, text]) => ({ path, base64: Buffer.from(text).toString("base64") })) }));
}
function signed(files: Record<string, string>, tamper: Partial<StoreSignedArtifact> = {}, key = privateKey): StoreSignedArtifact {
  const bytes = artifactBytes(files);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const versionId = "11111111-2222-4333-8444-555555555555";
  return {
    listingId: LISTING_ID, versionId, version: "1.0.0", slug: "garden", name: "Garden Planner", reviewState: "live", artifactSha256: sha,
    signature: sign(null, Buffer.from(storeSignaturePayload({ listingId: LISTING_ID, versionId, artifactSha256: sha, reviewState: "live" })), key).toString("base64url"),
    signingKeyId: "test-key",
    capabilities: [{ id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events"] }, { id: "gmail", name: "Gmail", optional: true, actions: ["send_email"] }],
    artifactBase64: bytes.toString("base64"),
    ...tamper,
  };
}
const listing: StoreListing = {
  id: LISTING_ID, slug: "garden", kind: "app", name: "Garden Planner", tagline: "Plan your garden", description: "Plan your garden.", category: "home-life",
  icon: { type: "system", slug: "app" }, creator: { kind: "person", name: "sam" }, firstParty: false, version: "1.0.0", rating: { average: 0, count: 0 }, installCount: 0,
  worksWith: [{ id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events"] }, { id: "gmail", name: "Gmail", optional: true, actions: ["send_email"] }],
  highlights: [], publishedAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z",
};
const GOOD = { "index.html": "<html>Garden</html>", "dist/index.html": "<html>built</html>", "matrix.json": JSON.stringify({ name: "Garden", slug: "garden", runtime: "vite", listingTrust: "first_party" }) };

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-community-"));
  homePath = join(root, "home");
  await mkdir(join(homePath, "system"), { recursive: true });
  await writeFile(join(homePath, "system/app-capabilities.json"), JSON.stringify({ apps: { "my-crm": { services: { hubspot: ["list_contacts"] } } } }));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function build(artifact: StoreSignedArtifact) {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const platform = createStorePlatformClient({
    url: "http://platform.test", machine: { token: "t", handle: "maya" },
    fetchImpl: async url => {
      const path = decodeURIComponent(new URL(String(url)).pathname);
      if (path.endsWith("/artifact")) return Response.json(artifact);
      if (path === `/api/store/v2/listings/${LISTING_ID}`) return Response.json(listing);
      if (path.endsWith("/store/installs")) return Response.json({ recorded: true });
      return Response.json({ items: [], nextCursor: null, asOf: new Date().toISOString(), stale: false });
    },
  });
  registerStoreRoutes(app, { homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "all", NODE_ENV: "production", MATRIX_STORE_PUBLIC_KEYS: JSON.stringify({ "test-key": PEM }) } as NodeJS.ProcessEnv, platform, gallery: { list: async () => [], install: async () => { throw new Error("unused"); } } });
  return app;
}
const post = (app: Hono, path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function install(app: Hono, skipped: string[] = []): Promise<StoreInstallJob> {
  const plan = StoreInstallPlanSchema.parse(await (await post(app, "/api/store/installs/plan", { listingId: LISTING_ID })).json());
  let job = StoreInstallJobSchema.parse(await (await post(app, "/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped })).json());
  for (let i = 0; i < 200 && job.state !== "installed" && job.state !== "failed"; i += 1) {
    await new Promise(r => setTimeout(r, 10));
    job = StoreInstallJobSchema.parse(await (await app.request(`/api/store/installs/${job.id}`)).json());
  }
  return job;
}

describe.skipIf(process.platform !== "linux")("community install (S-A5, R-IN-7, R-IN-9b)", () => {
  it("verifies, stages, grants only declared unskipped actions, stamps provenance and publishes the app", async () => {
    const app = build(signed(GOOD));
    const job = await install(app, ["gmail"]);
    expect(job).toMatchObject({ state: "installed", stepsDone: 5, launchPath: "apps/garden", firstParty: false });
    const manifest = JSON.parse(await readFile(join(homePath, "apps/garden/matrix.json"), "utf8"));
    expect(manifest.installed_from).toEqual({ store: { listingId: LISTING_ID, versionId: "11111111-2222-4333-8444-555555555555", version: "1.0.0" } });
    expect(manifest.listingTrust).toBeUndefined();
    const policy = JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8"));
    expect(policy.apps).toEqual({ "my-crm": { services: { hubspot: ["list_contacts"] } }, garden: { services: { google_calendar: ["list_events"] } } });
    const listed = StoreInstalledPageSchema.parse(await (await app.request("/api/store/installed")).json());
    expect(listed.items.map(i => i.slug)).toEqual(["garden"]);
    expect(await (await app.request(`/api/store/listings/${LISTING_ID}`)).json()).toMatchObject({ installed: true, launchPath: "apps/garden" });
    expect(await readdir(join(homePath, "data/store-staging/installs"))).toEqual([]);
  });

  const failures: [string, StoreSignedArtifact][] = [
    ["a bad signature", signed(GOOD, {}, generateKeyPairSync("ed25519").privateKey)],
    ["an unknown signing key", signed(GOOD, { signingKeyId: "other-key" })],
    ["a sha mismatch", { ...signed(GOOD), artifactSha256: "f".repeat(64) }],
    ["a '..' entry", signed({ ...GOOD, "../escape.txt": "x" })],
    ["a dot-directory entry", signed({ ...GOOD, ".matrix/cache/token.json": "{}" })],
    ["a server runtime", signed({ ...GOOD, "matrix.json": JSON.stringify({ runtime: "node" }) })],
  ];
  for (const [name, artifact] of failures) {
    it(`refuses ${name}; nothing visible is left and no grant is written`, async () => {
      const job = await install(build(artifact));
      expect(job.state).toBe("failed");
      expect(["verify_failed", "download_failed"]).toContain(job.errorCode);
      expect(await readdir(homePath)).not.toContain("apps");
      const policy = JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8"));
      expect(Object.keys(policy.apps)).toEqual(["my-crm"]);
    });
  }

  it("never overwrites an existing app folder with the same name", async () => {
    await mkdir(join(homePath, "apps/garden"), { recursive: true });
    await writeFile(join(homePath, "apps/garden/matrix.json"), JSON.stringify({ name: "Mine", slug: "garden" }));
    const job = await install(build(signed(GOOD)));
    expect(job.state).toBe("failed");
    expect(JSON.parse(await readFile(join(homePath, "apps/garden/matrix.json"), "utf8")).name).toBe("Mine");
  });
});
