import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORE_SCRUB_CHUNK_BYTES, StorePublishDraftSchema, type StorePublishDraft } from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { StoreSubmissionSchema, type StoreSubmission } from "../../../packages/contracts/src/store/index.js";

/** A fake key in the Stripe live-key shape, assembled at runtime so no key-shaped literal is committed. */
const FAKE_STRIPE = ["sk", "live", "51HxyzABCDEFGHIJKLMNOPQRS"].join("_");

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

function failNextDraftSave() {
  const mock = vi.mocked(rename);
  const original = mock.getMockImplementation()!;
  mock.mockImplementation(async (source, target) => {
    if (!String(target).endsWith("/draft.json")) return original(source, target);
    mock.mockImplementation(original);
    throw Object.assign(new Error("draft save failed"), { code: "EIO" });
  });
}

function holdNextDraftSave() {
  const mock = vi.mocked(rename);
  const original = mock.getMockImplementation()!;
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  mock.mockImplementation(async (source, target) => {
    if (String(target).endsWith("/draft.json")) {
      mock.mockImplementation(original);
      entered.resolve();
      await gate.promise;
    }
    return original(source, target);
  });
  return { entered: entered.promise, release: gate.resolve };
}

let root: string, homePath: string;
const appDir = (slug: string) => join(homePath, "apps", slug);
async function makeApp(slug: string, manifest: Record<string, unknown>, files: Record<string, string>) {
  await mkdir(appDir(slug), { recursive: true });
  await writeFile(join(appDir(slug), "matrix.json"), JSON.stringify({ name: slug, slug, runtime: "vite", ...manifest }));
  for (const [path, text] of Object.entries(files)) { await mkdir(join(appDir(slug), path, ".."), { recursive: true }); await writeFile(join(appDir(slug), path), text); }
}
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-drafts-"));
  homePath = join(root, "home");
  await makeApp("garden", { storage: { tables: { plants: {} } } }, {
    "index.html": "<html><body>Garden</body></html>",
    "src/app.ts": "const key = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123';\nMatrixOS.integrations.google_calendar.list_events({});\nconst owner = 'sam@gardens.example.org.uk';",
    "src/photos.ts": "const hero = '/home/sam/photos/rose.jpg';",
    "dist/assets/index.js": `var s='${FAKE_STRIPE}';`,
    "node_modules/x/index.js": "var leaked='sk-ant-api03-zzzzzzzzzzzzzzzzzzzzzzzzzzzz';",
    ".env": "SECRET=1",
  });
});
afterEach(async () => {
  vi.mocked(rename).mockReset();
  await rm(root, { recursive: true, force: true });
});

const submitted: { auth: string | null; body: StoreSubmission }[] = [];
type FakeSubmissionOptions = { loseReplies?: number; rejectFirst?: number; onAccept?: (versionId: string) => void;
  /** The submit attempts (1 = the first) the platform refuses as paused, before it reads them. */
  pausedAttempts?: number[] };
function fakeSubmissionPlatform(options: FakeSubmissionOptions = {}) {
  let lose = options.loseReplies ?? 0;
  let attempt = 0;
  const accepted = new Map<string, { listingId: string; versionId: string; version: string; reviewRequired: boolean }>();
  const client = createStorePlatformClient({
    url: "http://platform.test", machine: { token: "machine-token", handle: "sam" },
    fetchImpl: async (url, init) => {
      // PostHog has installs and publishing on for this owner (the platform's answer).
      if (new URL(String(url)).pathname.endsWith("/store/switches")) return Response.json({ install: true, publish: true });
      if (String(url).includes("/store/submissions")) {
        attempt += 1;
        // Publishing paused for this owner: refused before any of the submission is read (platform routes).
        if (options.pausedAttempts?.includes(attempt)) return Response.json({ error: "paused" }, { status: 503 });
        const body = StoreSubmissionSchema.parse(JSON.parse(String(init?.body)));
        submitted.push({ auth: new Headers(init?.headers).get("authorization"), body });
        // Like the platform: a known requestId returns the version it already accepted.
        const reply = (body.requestId && accepted.get(body.requestId)) || { listingId: "abc:garden", versionId: crypto.randomUUID(), version: "1.0.0", reviewRequired: true };
        if (body.requestId) accepted.set(body.requestId, reply);
        if (lose > 0) { lose -= 1; throw new TypeError("fetch failed"); }
        if ((options.rejectFirst ?? 0) > 0) { options.rejectFirst! -= 1; if (body.requestId) accepted.delete(body.requestId); return Response.json({ error: "conflict" }, { status: 409 }); }
        options.onAccept?.(reply.versionId);
        return Response.json(reply, { status: 201 });
      }
      return Response.json({ items: [], nextCursor: null, asOf: new Date().toISOString(), stale: false });
    },
  });
  return { client, accepted };
}

function build(flags = "all", platform: boolean | ReturnType<typeof createStorePlatformClient> = false, options: FakeSubmissionOptions = {}) {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const client = typeof platform === "boolean" ? (platform ? fakeSubmissionPlatform(options).client : null) : platform;
  const storeRuntime = registerStoreRoutes(app, { homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: flags } as NodeJS.ProcessEnv, platform: client, gallery: { list: async () => [], install: async () => { throw new Error("unused"); } } });
  return Object.assign(app, { storeRuntime });
}
const send = (app: Hono, method: string, path: string, body: unknown) => app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function waitScrub(app: Hono, id: string): Promise<StorePublishDraft> {
  for (let i = 0; i < 300; i += 1) {
    const draft = StorePublishDraftSchema.parse(await (await app.request(`/api/store/drafts/${id}`)).json());
    if (draft.scrub.status === "done" || draft.scrub.status === "failed") return draft;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error("scrub never finished");
}
const hashTree = async (dir: string): Promise<string> => {
  const h = createHash("sha256");
  const walk = async (d: string) => { for (const e of (await readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) { const p = join(d, e.name); if (e.isDirectory()) await walk(p); else h.update(p).update(await readFile(p)); } };
  await walk(dir); return h.digest("hex");
};

describe.skipIf(process.platform !== "linux")("gateway store publish drafts and privacy check (S-B1..S-B3)", () => {
  it("lists only owner-built apps and refuses server apps (R-PB-1, R-PB-7)", async () => {
    await makeApp("server-app", { runtime: "node" }, { "index.js": "x" });
    await makeApp("from-store", { installed_from: { store: {} } }, { "index.html": "x" });
    await makeApp("built-in-matrix", { listingTrust: "first_party" }, { "index.html": "x" });
    await makeApp("starter", { listingTrust: "first_party", icon: "gallery-starter" }, { "index.html": "x" });
    await makeApp("fork", { forked_from: { slug: "original" } }, { "index.html": "x" });
    const items = (await (await build().request("/api/store/publish/apps")).json()).items as { slug: string; blockedReason: string | null; tables: number }[];
    expect(items.map(i => i.slug)).toEqual(["built-in-matrix", "garden", "server-app"]);
    expect((await send(build(), "POST", "/api/store/drafts", { type: "create", appSlug: "built-in-matrix" })).status).toBe(201);
    expect(items.find(i => i.slug === "server-app")?.blockedReason).toBe("needs_server");
    expect((await send(build(), "POST", "/api/store/drafts", { type: "create", appSlug: "server-app" })).status).toBe(409);
  });

  it("refuses an owner-built app whose folder carries a Matrix app's name (Codex r5 P1-3)", async () => {
    // No computer installs a community app as `agenda` (installCommunityApp), so it is never drafted.
    await makeApp("agenda", { name: "My Agenda" }, { "index.html": "x" });
    const items = (await (await build().request("/api/store/publish/apps")).json()).items as { slug: string; blockedReason: string | null }[];
    expect(items.find(i => i.slug === "agenda")?.blockedReason).toBe("reserved_name");
    expect(items.find(i => i.slug === "garden")?.blockedReason).toBeNull();
    expect((await send(build(), "POST", "/api/store/drafts", { type: "create", appSlug: "agenda" })).status).toBe(409);
  });

  it("a new draft does not promise automatic updates (Codex r5 P2)", async () => {
    // Nothing delivers an update automatically yet; installers update by hand.
    const draft = StorePublishDraftSchema.parse(await (await send(build(), "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    expect(draft.autoUpdate).toBe(false);
  });

  it("returns not_found for an unknown draft even when the draft slots lock is held", async () => {
    const app = build();
    const held = holdNextDraftSave();
    const creating = send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" });
    await held.entered;
    const received = vi.fn();
    const missing = send(app, "POST", `/api/store/drafts/${crypto.randomUUID()}/new-version`, { type: "new_version" })
      .then(response => { received(response.status); return response; });
    try {
      await vi.waitFor(() => expect(received).toHaveBeenCalledWith(404));
      expect(await (await missing).json()).toEqual({ error: "not_found" });
    } finally { held.release(); await Promise.all([creating, missing]); }
  });

  it("returns busy for excess writes to a held draft and admits new work once it drains", async () => {
    const app = build();
    const draft = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    const route = `/api/store/drafts/${draft.id}`;
    const patch = (baseRevision: number) => send(app, "PATCH", route, { type: "seen", group: "secret", baseRevision });
    const held = holdNextDraftSave();
    const writing = patch(draft.revision);
    await held.entered;
    const busy = vi.fn();
    const waiting = Array.from({ length: 9 }, async () => {
      const response = await patch(draft.revision);
      if (response.status === 429) busy(await response.json());
      return response.status;
    });
    try {
      await vi.waitFor(() => expect(busy).toHaveBeenCalledExactlyOnceWith({ error: "busy" }));
    } finally { held.release(); await Promise.all([writing, ...waiting]); }
    const saved = StorePublishDraftSchema.parse(await (await writing).json());
    expect((await Promise.all(waiting)).filter(status => status === 409)).toHaveLength(8);
    expect((await patch(saved.revision)).status).toBe(200);
  });

  it("makes a clean copy without node_modules or dotfiles, finds the code's integrations, and never changes the owner's app", async () => {
    const before = await hashTree(appDir("garden"));
    const app = build();
    const draft = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    expect(draft.listing.integrations).toEqual([{ service: "google_calendar", actions: ["list_events"], required: true, withoutIt: "" }]);
    expect(draft.analysis.filesAnalyzed).toBeGreaterThan(0);
    await send(app, "POST", `/api/store/drafts/${draft.id}/scrub`, { type: "start" });
    const done = await waitScrub(app, draft.id);
    const files = new Set(done.findings.map(f => f.file));
    expect([...files].some(f => f.startsWith("node_modules") || f.startsWith("."))).toBe(false);
    expect(done.scrub.filesChecked).toBeGreaterThan(0);
    expect(await hashTree(appDir("garden"))).toBe(before);
    const byRule = Object.fromEntries(done.findings.map(f => [f.ruleId, f]));
    expect(byRule["secret.anthropic"]).toMatchObject({ file: "src/app.ts", line: 1, state: "removed", maskedBefore: "sk-ant…23" });
    expect(byRule["secret.stripe"]).toMatchObject({ file: "dist/assets/index.js", state: "blocked" });
    expect(byRule["private.home-path"]).toMatchObject({ file: "src/photos.ts", state: "unseen" });
    expect(JSON.stringify(done)).not.toContain("abcdefghijklmnop");
    expect(done.scrub.rows.sample).toEqual({ status: "done", found: 0 });
    expect(done.scrub.ai).toBe("unavailable");
    expect(done.canSubmit).toEqual({ ok: false, reason: "blocked" });
  });

  it("decisions are revision-checked, locked secrets cannot be restored, and leaving the blocked file out unblocks submit", async () => {
    const app = build();
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    let draft = await waitScrub(app, created.id);
    const patch = async (body: Record<string, unknown>) => send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, ...body });
    const secret = draft.findings.find(f => f.ruleId === "secret.anthropic")!;
    expect((await patch({ type: "decide", findingId: secret.id, decision: "kept" })).status).toBe(409);
    const stale = await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { type: "seen", group: "secret", baseRevision: draft.revision - 1 });
    expect(stale.status).toBe(409);
    for (const finding of draft.findings.filter(f => f.state === "unseen")) {
      draft = StorePublishDraftSchema.parse(await (await patch({ type: "decide", findingId: finding.id, decision: "removed" })).json());
    }
    draft = StorePublishDraftSchema.parse(await (await patch({ type: "leave_out", file: "dist/assets/index.js" })).json());
    for (const group of new Set(draft.findings.map(f => f.kind))) draft = StorePublishDraftSchema.parse(await (await patch({ type: "seen", group })).json());
    expect(draft.canSubmit).toEqual({ ok: true, reason: "ok" });
  });

  it("keeps the personal review group reachable after Remove with 1,200 earlier auto-removals", async () => {
    const secrets = Array.from({ length: 400 }, () => `const token = "${FAKE_STRIPE}";`).join("\n");
    await makeApp("many-findings", {}, {
      "index.html": "<p>Many findings</p>",
      "src/a.js": secrets,
      "src/b.js": secrets,
      "src/c.js": secrets,
      "src/last.js": 'const owner = "maya@acme.studio";',
    });
    const app = build();
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "many-findings" })).json());
    const route = `/api/store/drafts/${created.id}`;
    await send(app, "POST", `${route}/scrub`, { type: "start" });
    let draft = await waitScrub(app, created.id);
    expect(draft.scrub.rows.secret).toEqual({ status: "done", found: 1200 });
    const patch = async (body: Record<string, unknown>) => {
      const response = await send(app, "PATCH", route, { baseRevision: draft.revision, ...body });
      expect(response.status).toBe(200);
      draft = StorePublishDraftSchema.parse(await response.json());
    };
    const personal = draft.findings.find(f => f.kind === "personal")!;
    expect(personal).toMatchObject({ file: "src/last.js", state: "unseen" });
    await patch({ type: "seen", group: "secret" });
    await patch({ type: "decide", findingId: personal.id, decision: "removed" });
    expect(draft.canSubmit).toEqual({ ok: false, reason: "unseen_groups" });
    expect(draft.findings).toHaveLength(1000);
    expect(draft.findingsHidden).toBe(201);
    expect(draft.findings.find(f => f.id === personal.id)).toEqual({ ...personal, state: "removed" });
    await patch({ type: "seen", group: "personal" });
    expect(draft.canSubmit).toEqual({ ok: true, reason: "ok" });
  });

  it("Check again after the app changed rescans the changed files and finds a planted email", async () => {
    const app = build();
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    await waitScrub(app, created.id);
    await writeFile(join(appDir("garden"), "index.html"), "<html>Contact maya@acme.studio</html>");
    const refreshed = StorePublishDraftSchema.parse(await (await send(app, "POST", `/api/store/drafts/${created.id}/refresh`, { type: "refresh" })).json());
    expect(refreshed.canSubmit.reason).toBe("scrub_incomplete");
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    const done = await waitScrub(app, created.id);
    expect(done.findings.some(f => f.file === "index.html" && f.kind === "personal")).toBe(true);
  });

  it("declares only included integration actions, and restores them when Check again re-includes a file", async () => {
    const file = "dist/assets/index.js";
    const integrationCalls = "MatrixOS.integrations.gmail.send_email({});\nMatrixOS.integrations.google_calendar.create_event({});";
    await writeFile(join(appDir("garden"), file), `var s='${FAKE_STRIPE}';\n${integrationCalls}`);
    const app = build();
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    const route = `/api/store/drafts/${created.id}`;
    const scrub = async () => {
      expect((await send(app, "POST", `${route}/scrub`, { type: "start" })).status).toBe(202);
      return waitScrub(app, created.id);
    };
    const configured = StorePublishDraftSchema.parse(await (await send(app, "PATCH", route, {
      type: "details", baseRevision: created.revision,
      listing: { ...created.listing, integrations: created.listing.integrations.map(integration => integration.service === "google_calendar"
        ? { ...integration, required: false, withoutIt: "Only local plans are shown" } : integration) },
    })).json());
    expect(configured.listing.integrations).toContainEqual(expect.objectContaining({ service: "gmail", actions: ["send_email"] }));
    const scanned = await scrub();
    expect(scanned.findings).toContainEqual(expect.objectContaining({ file, state: "blocked" }));
    const excluded = StorePublishDraftSchema.parse(await (await send(app, "PATCH", route, { type: "leave_out", file, baseRevision: scanned.revision })).json());
    expect(excluded.excludedFiles).toContain(file);
    const refresh = async () => StorePublishDraftSchema.parse(await (await send(app, "POST", `${route}/refresh`, { type: "refresh" })).json());
    const surviving = [{ service: "google_calendar", actions: ["list_events"], required: false, withoutIt: "Only local plans are shown" }];
    expect(excluded.listing.integrations).toEqual(surviving);
    const unchanged = await refresh();
    expect(unchanged.excludedFiles).toContain(file);
    expect(unchanged.listing.integrations).toEqual(surviving);

    await writeFile(join(appDir("garden"), file), `${integrationCalls}\nconst contact = 'maya@acme.studio';`);
    const updated = await refresh();
    expect(updated.excludedFiles).not.toContain(file);
    expect(updated.listing.integrations).toEqual(expect.arrayContaining([
      { service: "gmail", actions: ["send_email"], required: true, withoutIt: "" },
      { ...surviving[0], actions: expect.arrayContaining(["create_event", "list_events"]) },
    ]));
    expect(updated.canSubmit.reason).toBe("scrub_incomplete");
    expect((await scrub()).findings).toContainEqual(expect.objectContaining({ file, kind: "personal", state: "unseen" }));
  });

  it("repairs stale declarations when submitting a draft with an existing exclusion", async () => {
    submitted.length = 0;
    await makeApp("legacy-integrations", { runtime: "static" }, {
      "index.html": "<p>Public app</p>",
      "mail.js": "MatrixOS.integrations.gmail.send_email({});",
    });
    const app = build("all", true);
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "legacy-integrations" })).json());
    const route = `/api/store/drafts/${created.id}`;
    expect((await send(app, "POST", `${route}/scrub`, { type: "start" })).status).toBe(202);
    const scanned = await waitScrub(app, created.id);
    const excluded = await send(app, "PATCH", route, { type: "leave_out", file: "mail.js", baseRevision: scanned.revision });
    expect(excluded.status).toBe(200);
    const draftPath = join(homePath, "data/store-staging/drafts", created.id, "draft.json");
    const stored = JSON.parse(await readFile(draftPath, "utf8"));
    // An older gateway saved the exclusion while leaving the original declaration on disk.
    await writeFile(draftPath, JSON.stringify({ ...stored, listing: created.listing }));
    const response = await send(build("all", true), "POST", `${route}/submit`, { type: "submit" });
    expect(response.status).toBe(200);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.body.listing.integrations).toEqual([]);
  });

  it("refuses symlinks, caps open drafts at 3, and the publish kill switch pauses mutations", async () => {
    await makeApp("linked", {}, { "index.html": "x" });
    await symlink("/etc/passwd", join(appDir("linked"), "secret.txt"));
    expect((await send(build(), "POST", "/api/store/drafts", { type: "create", appSlug: "linked" })).status).toBe(400);
    const app = build();
    for (const slug of ["a1", "a2", "a3", "a4"]) await makeApp(slug, {}, { "index.html": "x" });
    for (const slug of ["a1", "a2", "a3"]) expect((await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: slug })).status).toBe(201);
    expect((await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "a4" })).status).toBe(429);
    const paused = await send(build("all,-matrix_store_publish"), "POST", "/api/store/drafts", { type: "create", appSlug: "garden" });
    expect(paused.status).toBe(503);
    expect(await paused.json()).toEqual({ error: "paused" });
  });

  it("submit refuses until the guard passes, then sends only the checked bytes minus left-out files with the machine credential", async () => {
    submitted.length = 0;
    const app = build("all", true);
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    expect((await send(app, "POST", `/api/store/drafts/${created.id}/submit`, { type: "submit" })).status).toBe(409);
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    let draft = await waitScrub(app, created.id);
    const patch = async (body: Record<string, unknown>) => { draft = StorePublishDraftSchema.parse(await (await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, ...body })).json()); };
    for (const f of draft.findings.filter(x => x.state === "unseen")) await patch({ type: "decide", findingId: f.id, decision: "removed" });
    await patch({ type: "leave_out", file: "dist/assets/index.js" });
    for (const group of new Set(draft.findings.map(f => f.kind))) await patch({ type: "seen", group });
    const res = await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" });
    expect(res.status).toBe(200);
    expect(StorePublishDraftSchema.parse(await res.json())).toMatchObject({ step: "submitted", submission: { listingId: "abc:garden", version: "1.0.0" } });
    expect(submitted).toHaveLength(1);
    const sent = submitted[0]!;
    expect(sent.auth).toBe("Bearer machine-token");
    const bytes = Buffer.from(sent.body.artifact.base64, "base64");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(sent.body.artifact.sha256);
    const paths = (JSON.parse(bytes.toString("utf8")) as { files: { path: string }[] }).files.map(f => f.path);
    expect(paths).not.toContain("dist/assets/index.js");
    expect(paths.some(p => p.startsWith("node_modules") || p.startsWith("."))).toBe(false);
    expect(JSON.stringify(sent.body.scrubSummary)).not.toContain("@");
    // Greptile #4109: removed values are rewritten out of the uploaded bytes, not just marked.
    const appTs = Buffer.from((JSON.parse(bytes.toString("utf8")) as { files: { path: string; base64: string }[] }).files.find(f => f.path === "src/app.ts")!.base64, "base64").toString("utf8");
    expect(appTs).not.toContain("sam@gardens.example.org.uk");
    expect(appTs).not.toContain("sk-ant-api03");
    expect(appTs).toContain("someone@example.com");
    expect(appTs).toContain("MatrixOS.integrations.google_calendar.list_events");
    expect((await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" })).status).toBe(409);

    // S-B6: a new version keeps decisions for unchanged files and rechecks only what changed.
    await writeFile(join(appDir("garden"), "src/photos.ts"), "const hero = 'assets/rose.jpg';");
    const next = StorePublishDraftSchema.parse(await (await send(app, "POST", `/api/store/drafts/${draft.id}/new-version`, { type: "new_version" })).json());
    expect(next).toMatchObject({ step: "details", submission: null, canSubmit: { ok: false, reason: "scrub_incomplete" } });
    expect(next.findings.some(f => f.file === "src/photos.ts")).toBe(false);
    expect(next.findings.find(f => f.file === "src/app.ts" && f.kind === "personal")?.state).toBe("removed");
    expect(next.scrub.filesTotal - next.scrub.filesChecked).toBe(1);
    await send(app, "POST", `/api/store/drafts/${draft.id}/scrub`, { type: "start" });
    const rescanned = await waitScrub(app, draft.id);
    expect(rescanned.canSubmit).toEqual({ ok: true, reason: "ok" });
    const second = await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" });
    expect(second.status).toBe(200);
    expect(submitted).toHaveLength(2);
  });

  it("without a platform the submit answers unavailable, never a fake success", async () => {
    const app = build();
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    expect((await send(app, "POST", `/api/store/drafts/${created.id}/submit`, { type: "submit" })).status).toBe(503);
    expect(await (await app.request("/api/store/publisher/listings")).json()).toEqual({ items: [], available: false });
  });

  it("concurrent creates respect one draft per app and the open-draft cap; new versions never count deleted files", async () => {
    const app = build();
    for (const slug of ["c1", "c2", "c3", "c4"]) await makeApp(slug, {}, { "index.html": "x" });
    const results = await Promise.all(["garden", "garden", "c1", "c2", "c3", "c4"].map(slug => send(app, "POST", "/api/store/drafts", { type: "create", appSlug: slug })));
    const created = await Promise.all(results.filter(r => r.status === 201).map(r => r.json() as Promise<{ id: string; appSlug: string }>));
    expect(new Set(created.map(d => d.id)).size).toBeLessThanOrEqual(3);
    expect(created.filter(d => d.appSlug === "garden").map(d => d.id).filter((v, i, a) => a.indexOf(v) === i).length).toBeLessThanOrEqual(1);
    expect(results.some(r => r.status === 429)).toBe(true);
    const staging = await readdir(join(homePath, "data/store-staging/drafts"));
    expect(staging.length).toBeLessThanOrEqual(3);
  });

  it("a submit whose reply was lost recovers the same accepted version after a gateway restart (Greptile #4109)", async () => {
    submitted.length = 0;
    const { client, accepted } = fakeSubmissionPlatform({ loseReplies: 1 });
    const app = build("all", client);
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    let draft = await waitScrub(app, created.id);
    const patch = async (body: Record<string, unknown>) => { draft = StorePublishDraftSchema.parse(await (await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, ...body })).json()); };
    for (const f of draft.findings.filter(x => x.state === "unseen")) await patch({ type: "decide", findingId: f.id, decision: "removed" });
    await patch({ type: "leave_out", file: "dist/assets/index.js" });
    for (const group of new Set(draft.findings.map(f => f.kind))) await patch({ type: "seen", group });
    const lost = await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" });
    expect(lost.ok).toBe(false);
    expect(accepted.size).toBe(1);
    const acceptedVersion = [...accepted.values()][0]!.versionId;
    await app.storeRuntime.close();
    const fresh = build("all", client);
    try {
      const retry = await send(fresh, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" });
      expect(retry.status).toBe(200);
      const retried = StorePublishDraftSchema.parse(await retry.json());
      expect(retried.step).toBe("submitted");
      expect(retried.submission?.versionId).toBe(acceptedVersion);
      expect(accepted.size).toBe(1);
    } finally { await fresh.storeRuntime.close(); }
    expect(submitted).toHaveLength(2);
    expect(submitted[0]!.body.requestId).toBeDefined();
    expect(submitted[1]!.body.requestId).toBe(submitted[0]!.body.requestId);
  });

  /** A draft that passed its privacy check and is ready to submit. */
  async function readyDraft(app: Hono): Promise<StorePublishDraft> {
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    let draft = await waitScrub(app, created.id);
    const patch = async (body: Record<string, unknown>) => { draft = StorePublishDraftSchema.parse(await (await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, ...body })).json()); };
    for (const f of draft.findings.filter(x => x.state === "unseen")) await patch({ type: "decide", findingId: f.id, decision: "removed" });
    await patch({ type: "leave_out", file: "dist/assets/index.js" });
    for (const group of new Set(draft.findings.map(f => f.kind))) await patch({ type: "seen", group });
    return draft;
  }

  /**
   * Outcome: a creator whose submission the platform refused because publishing is paused is told
   * so, and can still edit or discard the draft. Fault (ENG-764 Codex r7 new P1-3): the platform's
   * `503 paused` (the gateway still had a cached allow) was read as `unavailable`, an uncertain
   * result, so the draft kept its new request ID and refused every edit and the discard.
   */
  it("a submission the platform refuses as paused answers paused and leaves the draft open to edits and discard", async () => {
    submitted.length = 0;
    const { client, accepted } = fakeSubmissionPlatform({ pausedAttempts: [1] });
    const app = build("all", client);
    try {
      const draft = await readyDraft(app);
      const refused = await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" });
      expect(refused.status).toBe(503);
      expect(await refused.json()).toEqual({ error: "paused" });
      expect(accepted.size).toBe(0);
      // Nothing was accepted, so nothing is pending: the draft can be changed again.
      const edited = await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, type: "visibility", visibility: "link", autoUpdate: false });
      expect(edited.status).toBe(200);
      expect((await send(app, "DELETE", `/api/store/drafts/${draft.id}`, { type: "discard" })).status).toBe(200);
    } finally { await app.storeRuntime.close(); }
  });

  it("a pause that answers a retry keeps the request ID of the earlier attempt whose reply was lost", async () => {
    submitted.length = 0;
    // Attempt 1 is accepted and its reply lost; attempt 2 is refused unread; attempt 3 gets through.
    const { client, accepted } = fakeSubmissionPlatform({ loseReplies: 1, pausedAttempts: [2] });
    const app = build("all", client);
    try {
      const draft = await readyDraft(app);
      expect((await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" })).ok).toBe(false);
      expect(accepted.size).toBe(1);
      const paused = await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" });
      expect(await paused.json()).toEqual({ error: "paused" });
      // The first attempt may have been accepted: the draft still sends exactly that, and takes no edits.
      const edit = await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, type: "visibility", visibility: "link", autoUpdate: false });
      expect(edit.status).toBe(429);
      const retry = await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" });
      expect(retry.status).toBe(200);
      expect(StorePublishDraftSchema.parse(await retry.json()).submission?.versionId).toBe([...accepted.values()][0]!.versionId);
      expect(accepted.size).toBe(1);
      expect(submitted.map(entry => entry.body.requestId)).toEqual([submitted[0]!.body.requestId, submitted[0]!.body.requestId]);
    } finally { await app.storeRuntime.close(); }
  });

  it("checks files by their bytes, so a key in deploy.sh is found (Greptile #4174)", async () => {
    await makeApp("shipper", {}, { "index.html": "<html>x</html>", "deploy.sh": `export TOKEN=${FAKE_STRIPE}\n` });
    const app = build();
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "shipper" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    const draft = await waitScrub(app, created.id);
    expect(draft.findings.some(f => f.file === "deploy.sh")).toBe(true);
  });

  it("a new version declares integrations the new code calls (Greptile #4174)", async () => {
    submitted.length = 0;
    const app = build("all", true);
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    let draft = await waitScrub(app, created.id);
    const patch = async (body: Record<string, unknown>) => { draft = StorePublishDraftSchema.parse(await (await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, ...body })).json()); };
    for (const f of draft.findings.filter(x => x.state === "unseen")) await patch({ type: "decide", findingId: f.id, decision: "removed" });
    await patch({ type: "leave_out", file: "dist/assets/index.js" });
    for (const group of new Set(draft.findings.map(f => f.kind))) await patch({ type: "seen", group });
    expect((await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" })).status).toBe(200);
    await writeFile(join(appDir("garden"), "src/mail.ts"), "window.MatrixOS.service('gmail', 'send_email', {});");
    const next = StorePublishDraftSchema.parse(await (await send(app, "POST", `/api/store/drafts/${draft.id}/new-version`, { type: "new_version" })).json());
    expect(next.listing.integrations.map(i => i.service).sort()).toEqual(["gmail", "google_calendar"]);
  });

  it.each([
    { endpoint: "refresh", type: "refresh" },
    { endpoint: "new-version", type: "new_version" },
  ])("$endpoint drops removed services and actions while keeping wording for surviving services", async ({ endpoint, type }) => {
    await makeApp("clock", {}, { "app.js": [
      "MatrixOS.integrations.google_calendar.list_events({});",
      "MatrixOS.integrations.google_calendar.create_event({});",
      "MatrixOS.integrations.gmail.send_email({});",
    ].join("\n") });
    const app = build("all", true);
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "clock" })).json());
    const path = `/api/store/drafts/${created.id}`;
    const integrations = created.listing.integrations.map(integration => ({
      ...integration, required: false, withoutIt: `Works without ${integration.service}.`,
    }));
    expect(integrations).toHaveLength(2);
    expect((await send(app, "PATCH", path, { type: "details", baseRevision: created.revision, listing: { ...created.listing, integrations } })).status).toBe(200);
    if (endpoint === "new-version") {
      await send(app, "POST", `${path}/scrub`, { type: "start" });
      await waitScrub(app, created.id);
      expect((await send(app, "POST", `${path}/submit`, { type: "submit" })).status).toBe(200);
    }

    await writeFile(join(appDir("clock"), "app.js"), "MatrixOS.integrations.google_calendar.list_events({});");
    const rebuilt = StorePublishDraftSchema.parse(await (await send(app, "POST", `${path}/${endpoint}`, { type })).json());
    expect(rebuilt.listing.integrations).toEqual([
      { service: "google_calendar", actions: ["list_events"], required: false, withoutIt: "Works without google_calendar." },
    ]);
  });

  it("while a submit is unconfirmed, edits wait; the retry sends the same content (Greptile #4174)", async () => {
    submitted.length = 0;
    const app = build("all", true, { loseReplies: 1 });
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    let draft = await waitScrub(app, created.id);
    const patch = async (body: Record<string, unknown>) => { draft = StorePublishDraftSchema.parse(await (await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, ...body })).json()); };
    for (const f of draft.findings.filter(x => x.state === "unseen")) await patch({ type: "decide", findingId: f.id, decision: "removed" });
    await patch({ type: "leave_out", file: "dist/assets/index.js" });
    for (const group of new Set(draft.findings.map(f => f.kind))) await patch({ type: "seen", group });
    expect((await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" })).ok).toBe(false);
    const edit = await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, type: "visibility", visibility: "public", autoUpdate: true });
    expect(edit.status).toBe(429);
    expect((await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" })).status).toBe(200);
    expect(submitted[1]!.body.artifact.sha256).toBe(submitted[0]!.body.artifact.sha256);
    expect(submitted[1]!.body.visibility).toBe(submitted[0]!.body.visibility);
  });

  it("a submit the platform rejected releases the draft for edits (Greptile #4174)", async () => {
    submitted.length = 0;
    const app = build("all", true, { rejectFirst: 1 });
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    let draft = await waitScrub(app, created.id);
    const patch = async (body: Record<string, unknown>) => { draft = StorePublishDraftSchema.parse(await (await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, ...body })).json()); };
    for (const f of draft.findings.filter(x => x.state === "unseen")) await patch({ type: "decide", findingId: f.id, decision: "removed" });
    await patch({ type: "leave_out", file: "dist/assets/index.js" });
    for (const group of new Set(draft.findings.map(f => f.kind))) await patch({ type: "seen", group });
    expect((await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" })).status).toBe(409);
    draft = StorePublishDraftSchema.parse(await (await app.request(`/api/store/drafts/${draft.id}`)).json());
    expect((await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, type: "visibility", visibility: "link", autoUpdate: true })).status).toBe(200);
  });

  it("retries in place with the same request ID when saving an accepted receipt fails", async () => {
    submitted.length = 0;
    await makeApp("clock", {}, { "index.html": "<p>Clock</p>" });
    let acceptedVersion: string | undefined;
    const app = build("all", true, { onAccept(versionId) {
      if (acceptedVersion !== undefined) return;
      acceptedVersion = versionId;
      failNextDraftSave();
    } });
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "clock" })).json());
    const path = `/api/store/drafts/${created.id}`;
    await send(app, "POST", `${path}/scrub`, { type: "start" });
    const checked = await waitScrub(app, created.id);

    expect((await send(app, "POST", `${path}/submit`, { type: "submit" })).ok).toBe(false);
    expect(acceptedVersion).toBeDefined();
    expect((await send(app, "PATCH", path, { type: "visibility", baseRevision: checked.revision, visibility: "link", autoUpdate: true })).status).toBe(429);
    const retry = await send(app, "POST", `${path}/submit`, { type: "submit" });
    expect(retry.status).toBe(200);
    expect(StorePublishDraftSchema.parse(await retry.json()).submission?.versionId).toBe(acceptedVersion);
    expect(submitted).toHaveLength(2);
    expect(submitted[0]!.body.requestId).toBeDefined();
    expect(submitted[1]!.body).toEqual(submitted[0]!.body);
  });

  it("completed submissions free editing slots and only the newest receipts survive restart", async () => {
    const app = build("all", true);
    const receipts: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      const appSlug = `clock-${i}`;
      await makeApp(appSlug, {}, { "index.html": "<p>Clock</p>" });
      const response = await send(app, "POST", "/api/store/drafts", { type: "create", appSlug });
      expect(response.status, `create after ${i} completed submissions`).toBe(201);
      const draft = StorePublishDraftSchema.parse(await response.json());
      const path = `/api/store/drafts/${draft.id}`;
      await send(app, "POST", `${path}/scrub`, { type: "start" });
      expect((await waitScrub(app, draft.id)).canSubmit.ok).toBe(true);
      expect((await send(app, "POST", `${path}/submit`, { type: "submit" })).status).toBe(200);
      receipts.push(path);
    }

    const restarted = build();
    expect((await restarted.request(receipts[0]!)).status).toBe(404);
    for (const path of receipts.slice(1)) {
      const retained = StorePublishDraftSchema.parse(await (await restarted.request(path)).json());
      expect(retained.submission?.versionId).toBeDefined();
    }
    expect(await readdir(join(homePath, "data/store-staging/drafts"))).toHaveLength(10);
  });

  it("starting a new version uses an editing slot and respects the cap", async () => {
    const app = build("all", true);
    await makeApp("clock", {}, { "index.html": "<p>Clock</p>" });
    const clock = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "clock" })).json());
    const path = `/api/store/drafts/${clock.id}`;
    await send(app, "POST", `${path}/scrub`, { type: "start" });
    await waitScrub(app, clock.id);
    expect((await send(app, "POST", `${path}/submit`, { type: "submit" })).status).toBe(200);

    for (const appSlug of ["one", "two", "three"]) {
      await makeApp(appSlug, {}, { "index.html": "<p>Draft</p>" });
    }
    const editable = await Promise.all(["one", "two", "three"].map(appSlug => send(app, "POST", "/api/store/drafts", { type: "create", appSlug })));
    expect(editable.map(response => response.status)).toEqual([201, 201, 201]);
    expect((await send(app, "POST", `${path}/new-version`, { type: "new_version" })).status).toBe(429);
    const first = StorePublishDraftSchema.parse(await editable[0]!.json());
    expect((await send(app, "DELETE", `/api/store/drafts/${first.id}`, { type: "discard" })).status).toBe(200);
    expect((await send(app, "POST", `${path}/new-version`, { type: "new_version" })).status).toBe(200);
  });

  /**
   * Outcome: a creator who presses "New version" on a listing's analytics lands in a new draft for
   * the next version, with the listing details and earlier checks kept. Fault (Codex r7 P2-3): the
   * only entry point by app was `create`, which answers with the retained submitted draft, so the
   * creator was put back on the Submitted timeline of the version they had already sent.
   */
  it("create with newVersion starts the next version from the submitted draft, once, and keeps its details and checks", async () => {
    const app = build("all", true);
    await makeApp("clock", {}, { "index.html": "<p>Clock</p>", "about.html": "<p>About</p>" });
    const create = (body: Record<string, unknown>) => send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "clock", ...body });
    const clock = StorePublishDraftSchema.parse(await (await create({})).json());
    const path = `/api/store/drafts/${clock.id}`;
    const detailed = StorePublishDraftSchema.parse(await (await send(app, "PATCH", path, { type: "details", baseRevision: clock.revision, listing: { ...clock.listing, about: "Tells the time." } })).json());
    expect(detailed.listing.about).toBe("Tells the time.");
    await send(app, "POST", `${path}/scrub`, { type: "start" });
    await waitScrub(app, clock.id);
    expect((await send(app, "POST", `${path}/submit`, { type: "submit" })).status).toBe(200);

    // The app picker's plain create still reopens what was submitted (the timeline).
    const reopened = StorePublishDraftSchema.parse(await (await create({})).json());
    expect(reopened).toMatchObject({ id: clock.id, step: "submitted" });
    expect(reopened.submission).not.toBeNull();

    // One file changed since the submitted version.
    await writeFile(join(appDir("clock"), "index.html"), "<p>Clock, with seconds</p>");
    const started = await create({ newVersion: true });
    expect(started.status).toBe(201);
    const next = StorePublishDraftSchema.parse(await started.json());
    // The same draft, now open for the next version: details kept, only the changed file to check.
    expect(next).toMatchObject({ id: clock.id, step: "details", submission: null, canSubmit: { ok: false, reason: "scrub_incomplete" } });
    expect(next.listing.about).toBe("Tells the time.");
    expect(next.scrub.filesTotal - next.scrub.filesChecked).toBe(1);

    // Asked again (a double click, a retry after a lost reply): the same open draft, not rebuilt.
    const again = StorePublishDraftSchema.parse(await (await create({ newVersion: true })).json());
    expect(again).toMatchObject({ id: clock.id, step: "details", revision: next.revision, submission: null });
    expect(StorePublishDraftSchema.parse(await (await create({})).json())).toMatchObject({ id: clock.id, step: "details", revision: next.revision });
    expect(await readdir(join(homePath, "data/store-staging/drafts"))).toEqual([clock.id]);

    // The next version goes through the same check and submit.
    await send(app, "POST", `${path}/scrub`, { type: "start" });
    expect((await waitScrub(app, clock.id)).canSubmit).toEqual({ ok: true, reason: "ok" });
    expect((await send(app, "POST", `${path}/submit`, { type: "submit" })).status).toBe(200);

    // A new version takes an editing slot like any open draft (one active draft per slot).
    for (const appSlug of ["one", "two", "three"]) {
      await makeApp(appSlug, {}, { "index.html": "<p>Draft</p>" });
      expect((await send(app, "POST", "/api/store/drafts", { type: "create", appSlug })).status).toBe(201);
    }
    const full = await create({ newVersion: true });
    expect(full.status).toBe(429);
    expect(StorePublishDraftSchema.parse(await (await app.request(path)).json()).step).toBe("submitted");
    // An app with no retained draft just starts one; anything but a boolean is refused.
    expect((await create({ newVersion: "yes" })).status).toBe(400);
  });

  it("a failed refresh keeps the checked copy the draft describes (Greptile #4174)", async () => {
    const app = build();
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    await waitScrub(app, created.id);
    const dir = join(homePath, "data/store-staging/drafts", created.id);
    const { cleanGeneration } = JSON.parse(await readFile(join(dir, "draft.json"), "utf8")) as { cleanGeneration: string };
    const clean = join(dir, cleanGeneration);
    const before = await hashTree(clean);
    await symlink("/etc/hostname", join(appDir("garden"), "linked.txt"));
    expect((await send(app, "POST", `/api/store/drafts/${created.id}/refresh`, { type: "refresh" })).ok).toBe(false);
    expect(await hashTree(clean)).toBe(before);
    expect((await readdir(dir)).sort()).toEqual([cleanGeneration, "draft.json"]);
  });

  it("after a refresh save fails, a restarted gateway submits the previous checked bytes", async () => {
    await makeApp("clock", {}, { "index.html": "<p>Checked version</p>" });
    const app = build();
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "clock" })).json());
    const path = `/api/store/drafts/${created.id}`;
    await send(app, "POST", `${path}/scrub`, { type: "start" });
    expect((await waitScrub(app, created.id)).canSubmit.ok).toBe(true);

    await writeFile(join(appDir("clock"), "index.html"), "<p>Changed version</p>");
    failNextDraftSave();
    expect((await send(app, "POST", `${path}/refresh`, { type: "refresh" })).ok).toBe(false);
    const dir = join(homePath, "data/store-staging/drafts", created.id);
    const abandoned = `clean.${crypto.randomUUID()}`;
    await mkdir(join(dir, abandoned));

    submitted.length = 0;
    const restarted = build("all", true);
    const response = await send(restarted, "POST", `${path}/submit`, { type: "submit" });
    expect(response.status).toBe(200);
    expect(submitted).toHaveLength(1);
    const artifact = JSON.parse(Buffer.from(submitted[0]!.body.artifact.base64, "base64").toString("utf8")) as { files: { path: string; base64: string }[] };
    expect(Buffer.from(artifact.files.find(f => f.path === "index.html")!.base64, "base64").toString("utf8")).toBe("<p>Checked version</p>");
    expect(await readdir(dir)).not.toContain(abandoned);

    const pointer = async () => (JSON.parse(await readFile(join(dir, "draft.json"), "utf8")) as { cleanGeneration: string }).cleanGeneration;
    const previous = await pointer();
    expect((await send(restarted, "POST", `${path}/new-version`, { type: "new_version" })).status).toBe(200);
    const current = await pointer();
    expect(current).not.toBe(previous);
    expect((await readdir(dir)).sort()).toEqual([current, "draft.json"]);
    expect(await readFile(join(dir, current, "index.html"), "utf8")).toBe("<p>Changed version</p>");
  });

  it("finds an assignment split across what used to be a scan chunk edge (Greptile #4174)", async () => {
    const before = '{"pad":"';
    const key = '","api_key":';
    const filler = "x".repeat(STORE_SCRUB_CHUNK_BYTES - Buffer.byteLength(before + key));
    const config = `${before}${filler}${key}\n  "abcdefghijklmnopqrstuvwx"}`;
    await makeApp("bigjson", {}, { "index.html": "<html>x</html>", "config.json": config });
    const app = build();
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "bigjson" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    const draft = await waitScrub(app, created.id);
    expect(draft.findings).toContainEqual(expect.objectContaining({ file: "config.json", ruleId: "secret.assignment", line: 1 }));
  });

  it("uploads files with nothing removed byte for byte, even when they are not UTF-8 (Greptile #4174)", async () => {
    submitted.length = 0;
    await writeFile(join(appDir("garden"), "latin1.html"), Buffer.from([0x3c, 0x70, 0x3e, 0x63, 0x61, 0x66, 0xe9, 0x3c, 0x2f, 0x70, 0x3e]));
    const app = build("all", true);
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    let draft = await waitScrub(app, created.id);
    const patch = async (body: Record<string, unknown>) => { draft = StorePublishDraftSchema.parse(await (await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, ...body })).json()); };
    for (const f of draft.findings.filter(x => x.state === "unseen")) await patch({ type: "decide", findingId: f.id, decision: "removed" });
    await patch({ type: "leave_out", file: "dist/assets/index.js" });
    for (const group of new Set(draft.findings.map(f => f.kind))) await patch({ type: "seen", group });
    expect((await send(app, "POST", `/api/store/drafts/${draft.id}/submit`, { type: "submit" })).status).toBe(200);
    const files = (JSON.parse(Buffer.from(submitted[0]!.body.artifact.base64, "base64").toString("utf8")) as { files: { path: string; base64: string }[] }).files;
    expect(Buffer.from(files.find(f => f.path === "latin1.html")!.base64, "base64")).toEqual(Buffer.from([0x3c, 0x70, 0x3e, 0x63, 0x61, 0x66, 0xe9, 0x3c, 0x2f, 0x70, 0x3e]));
  });

  it("finds integration calls in a large text file (Greptile #4174)", async () => {
    await makeApp("bigpage", {}, { "index.html": `<html>${"x".repeat(600 * 1024)}<script>window.MatrixOS.service('gmail', 'send_email', {})</script></html>` });
    const app = build();
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "bigpage" })).json());
    expect(created.listing.integrations.map(i => i.service)).toEqual(["gmail"]);
  });

  /** A sqlite-shaped binary: a NUL in the header, personal rows after it. */
  const SQLITE = Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.from("maya@acme.studio, +46 70 123 4567")]);
  async function reviewedExceptBinary(app: Hono) {
    const created = StorePublishDraftSchema.parse(await (await send(app, "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    await send(app, "POST", `/api/store/drafts/${created.id}/scrub`, { type: "start" });
    let draft = await waitScrub(app, created.id);
    const patch = async (body: Record<string, unknown>) => {
      const res = await send(app, "PATCH", `/api/store/drafts/${draft.id}`, { baseRevision: draft.revision, ...body });
      if (res.ok) draft = StorePublishDraftSchema.parse(await res.json());
      return res.status;
    };
    for (const f of draft.findings.filter(x => x.state === "unseen" && x.ruleId !== "binary.unchecked")) await patch({ type: "decide", findingId: f.id, decision: "removed" });
    await patch({ type: "leave_out", file: "dist/assets/index.js" });
    for (const group of new Set(draft.findings.map(f => f.kind))) await patch({ type: "seen", group });
    return { patch, current: () => draft };
  }
  const sentFiles = () => (JSON.parse(Buffer.from(submitted[0]!.body.artifact.base64, "base64").toString("utf8")) as { files: { path: string; base64: string }[] }).files;

  it("a binary file never passes the privacy check silently: the owner keeps it knowingly, and Remove is refused (Codex P0)", async () => {
    submitted.length = 0;
    await writeFile(join(appDir("garden"), "data.sqlite"), SQLITE);
    const app = build("all", true);
    const { patch, current } = await reviewedExceptBinary(app);
    const binary = current().findings.find(f => f.file === "data.sqlite");
    expect(binary).toMatchObject({
      kind: "private_file", ruleId: "binary.unchecked", confidence: "medium", state: "unseen",
      why: "Not checked: binary file. Keep it only if it holds nothing personal, or leave it out.",
    });
    expect(current().scrub.rows.private_file).toMatchObject({ status: "done" });
    // Everything else is decided and seen, and the binary still holds the submit back.
    expect(current().canSubmit).toEqual({ ok: false, reason: "unresolved" });
    expect((await send(app, "POST", `/api/store/drafts/${current().id}/submit`, { type: "submit" })).status).toBe(409);
    // Remove cannot rewrite binary bytes, so it is not a way to resolve the finding.
    expect(await patch({ type: "decide", findingId: binary!.id, decision: "removed" })).toBe(409);
    expect(current().findings.find(f => f.id === binary!.id)?.state).toBe("unseen");
    expect(await patch({ type: "decide", findingId: binary!.id, decision: "kept" })).toBe(200);
    expect(current().canSubmit).toEqual({ ok: true, reason: "ok" });
    expect((await send(app, "POST", `/api/store/drafts/${current().id}/submit`, { type: "submit" })).status).toBe(200);
    expect(Buffer.from(sentFiles().find(f => f.path === "data.sqlite")!.base64, "base64")).toEqual(SQLITE);
  });

  it("leaving a binary file out resolves it, and its bytes are not uploaded (Codex P0)", async () => {
    submitted.length = 0;
    await writeFile(join(appDir("garden"), "data.sqlite"), SQLITE);
    const app = build("all", true);
    const { patch, current } = await reviewedExceptBinary(app);
    expect(current().canSubmit.ok).toBe(false);
    expect(await patch({ type: "leave_out", file: "data.sqlite" })).toBe(200);
    expect(current().canSubmit).toEqual({ ok: true, reason: "ok" });
    expect((await send(app, "POST", `/api/store/drafts/${current().id}/submit`, { type: "submit" })).status).toBe(200);
    expect(sentFiles().map(f => f.path)).not.toContain("data.sqlite");
  });

  it("recovers a legacy half-swapped clean copy and sweeps temporary files on load", async () => {
    const created = StorePublishDraftSchema.parse(await (await send(build(), "POST", "/api/store/drafts", { type: "create", appSlug: "garden" })).json());
    const dir = join(homePath, "data/store-staging/drafts", created.id);
    await writeFile(join(dir, `draft.json.${crypto.randomUUID()}.tmp`), "{");
    const stored = JSON.parse(await readFile(join(dir, "draft.json"), "utf8")) as Record<string, unknown> & { cleanGeneration?: string };
    const original = await readFile(join(appDir("garden"), "index.html"));
    await rename(join(dir, stored.cleanGeneration!), join(dir, "clean.old"));
    delete stored.cleanGeneration;
    await writeFile(join(dir, "draft.json"), JSON.stringify(stored));
    await mkdir(join(dir, "clean"));
    await writeFile(join(dir, "clean/index.html"), "<p>Uncommitted replacement</p>");
    await mkdir(join(dir, "clean.next"));
    const fresh = build();
    expect((await fresh.request(`/api/store/drafts/${created.id}`)).status).toBe(200);
    expect((await readdir(dir)).sort()).toEqual(["clean", "draft.json"]);
    expect(await readFile(join(dir, "clean/index.html"))).toEqual(original);
  });
});
