import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFilePreviewService } from "../../../packages/gateway/src/file-preview-service.js";
import { registerFileRoutes } from "../../../packages/gateway/src/server/file-routes.js";
import { installCommunityApp, installRecordPath, writeFirstPartyInstallRecord } from "../../../packages/gateway/src/store/community-installer.js";
import { killListPath } from "../../../packages/gateway/src/store/kill-list.js";
import { OWNER_PAGE_HEADER } from "../../../packages/gateway/src/store/served-content.js";
import { fileCopy } from "../../../packages/gateway/src/file-ops.js";
import { fileDelete } from "../../../packages/gateway/src/trash.js";

/**
 * Outcome: a Matrix Store app's own code never runs with the shell's authority. Its HTML, script
 * and SVG run only behind /apps/<slug>/ (the app document isolation); every other route that can
 * return those bytes returns them inert, and refuses them once the listing is on the kill list.
 * Fault (ENG-764 Codex r6 new P0-1): the installer puts publisher HTML under the owner's apps/
 * tree, and the owner-file routes served it as an active document on the authenticated shell
 * origin, outside the isolation and the quarantine.
 */
const LISTING = "pub1:garden";
const PAGE = "<html><script>fetch('/api/files/tree')</script></html>";
const SCRIPT = "navigator.serviceWorker.register('/files/apps/garden/app.js')";
const SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>";
const SANDBOX = "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'";
const owner = { userId: "owner", source: "jwt" as const };

let root: string, homePath: string, app: Hono;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-served-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  app = new Hono();
  registerFileRoutes(app, {
    homePath,
    getPrincipal: () => owner,
    filePreviewService: createFilePreviewService({ homePath, canAccessHome: () => true, resolveProjectRoot: async () => null }),
  });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** A community Store install, made by the installer itself. */
async function installGarden(): Promise<void> {
  await installCommunityApp({
    homePath, jobId: "job-1", skipped: [], tables: null, manifest: {},
    files: [
      { path: "index.html", bytes: Buffer.from(PAGE) },
      { path: "app.js", bytes: Buffer.from(SCRIPT) },
      { path: "icon.svg", bytes: Buffer.from(SVG) },
      { path: "nested/page.html", bytes: Buffer.from(PAGE) },
      { path: "data.json", bytes: Buffer.from("{\"ok\":true}") },
    ],
    signed: { listingId: LISTING, versionId: "11111111-2222-4333-8444-555555555555", version: "1.0.0", slug: "garden", name: "Garden", capabilities: [] } as never,
  });
}

async function quarantine(listingId: string): Promise<void> {
  await mkdir(join(homePath, "data"), { recursive: true });
  await writeFile(killListPath(homePath), JSON.stringify({ sequence: 1, listingIds: [listingId] }));
}

/** Every owner-file route that returns a file's bytes with a type the browser may act on. */
const routes = (path: string): [string, string][] => [
  ["GET /files/*", `/files/${path}`],
  ["GET /api/files/blob", `/api/files/blob?path=${encodeURIComponent(path)}`],
  ["GET /api/files/media", `/api/files/media?path=${encodeURIComponent(path)}`],
  ["GET /api/file-previews/content", `/api/file-previews/content?kind=home&path=${encodeURIComponent(path)}`],
];

/** A response the browser will not run: no HTML or script type, a download, and a sandbox. */
function expectInert(res: Response, label: string): void {
  const type = res.headers.get("content-type") ?? "";
  // An SVG stays an image (it still shows in an <img>, where it cannot run); the rest is plain text.
  if (!/\.svg$/.test(label) || type !== "image/svg+xml") expect(type, label).toMatch(/^text\/plain/);
  expect(res.headers.get("content-disposition"), label).toMatch(/^attachment/);
  expect(res.headers.get("x-content-type-options"), label).toBe("nosniff");
  expect(res.headers.get("content-security-policy"), label).toBe(SANDBOX);
  expect(res.headers.get("cache-control") ?? "", label).toMatch(/no-store/);
}

/** Markup the browser will not run as a document: unsniffable plain text (or a still SVG) under a scriptless sandbox. */
function expectInertMarkup(res: Response, label: string): void {
  const type = res.headers.get("content-type") ?? "";
  if (type !== "image/svg+xml" || !/\.svg/.test(label)) expect(type, label).toMatch(/^text\/plain/);
  expect(res.headers.get("x-content-type-options"), label).toBe("nosniff");
  expect(res.headers.get("content-security-policy"), label).toBe(SANDBOX);
}

describe("Store app code served by the owner-file routes (ENG-764)", () => {
  it.each(["apps/garden/index.html", "apps/garden/nested/page.html", "apps/garden/app.js", "apps/garden/icon.svg"])("%s is served inert on every route", async path => {
    await installGarden();
    for (const [label, url] of routes(path)) {
      const res = await app.request(url);
      expect(res.status, label).toBe(200);
      expectInert(res, `${label} ${path}`);
      // The owner can still read the source (Files, the editor): the bytes are unchanged.
      expect(await res.text(), label).toBe(path.endsWith(".js") ? SCRIPT : path.endsWith(".svg") ? SVG : PAGE);
    }
    const head = await app.request(`/api/files/media?path=${encodeURIComponent(path)}`, { method: "HEAD" });
    expectInert(head, `HEAD /api/files/media ${path}`);
    // The explicit download was always a plain attachment of bytes, and stays one.
    const download = await app.request(`/api/files/media?download=true&path=${encodeURIComponent(path)}`);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("application/octet-stream");
    expect(download.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    await download.arrayBuffer();
  });

  it("the app's data files and manifest are served as before", async () => {
    await installGarden();
    const manifest = await app.request("/files/apps/garden/matrix.json");
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("content-type")).toBe("application/json");
    expect(manifest.headers.get("content-security-policy")).toBeNull();
    expect((await (await app.request("/api/files/blob?path=apps%2Fgarden%2Fdata.json")).json())).toEqual({ ok: true });
  });

  /** The owner's own pages: an app they wrote, a project page, a Made by Matrix app. */
  async function writeOwnerPages(): Promise<string[]> {
    await mkdir(join(homePath, "apps/mine"), { recursive: true });
    await writeFile(join(homePath, "apps/mine/index.html"), "<html>mine</html>");
    await writeFile(join(homePath, "apps/mine/matrix.json"), JSON.stringify({ name: "Mine", slug: "mine" }));
    await mkdir(join(homePath, "projects/site"), { recursive: true });
    await writeFile(join(homePath, "projects/site/index.html"), "<html>site</html>");
    await writeFile(join(homePath, "projects/site/logo.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
    await mkdir(join(homePath, "apps/notes"), { recursive: true });
    await writeFile(join(homePath, "apps/notes/index.html"), "<html>notes</html>");
    await writeFile(join(homePath, "apps/notes/matrix.json"), JSON.stringify({ name: "Notes", slug: "notes", listingTrust: "first_party" }));
    await writeFirstPartyInstallRecord(homePath, "notes", { id: "matrix:notes", version: "1.0.0", worksWith: [] }, []);
    return ["apps/mine/index.html", "projects/site/index.html", "apps/notes/index.html"];
  }

  /**
   * Outcome: a page runs only where the shell puts it (its sandboxed srcdoc app frame); no
   * request to a file route gets a runnable page, whatever asked for it.
   * Fault (ENG-764 Codex r8 P1-1): GET /files/<page>.html answered a frame load with text/html.
   * `Sec-Fetch-Dest: iframe` says a frame asked, not that the shell did, so any frame that could
   * reach an owner file URL ran a provenance-less copy outside the shell's app frame.
   * The shell now reads the page's text and runs it itself. The route only says, in a header,
   * that the page is the owner's own (never Store code), on /files/ alone.
   */
  it("a frame load of the owner's own page is as inert as any other read; only /files/ marks it as an owner page for the shell", async () => {
    await installGarden();
    for (const path of await writeOwnerPages()) {
      for (const dest of ["iframe", "frame", "document", "empty", undefined]) {
        const res = await app.request(`/files/${path}`, { headers: dest ? { "sec-fetch-dest": dest } : {} });
        expectInertMarkup(res, `${path} ${dest}`);
        expect(res.headers.get(OWNER_PAGE_HEADER), `${path} ${dest}`).toBe("1");
        // The shell reads the page's text from this answer.
        expect(await res.text(), path).toContain("<html>");
      }
      for (const [label, url] of routes(path).slice(1)) expect((await app.request(url)).headers.get(OWNER_PAGE_HEADER), label).toBeNull();
    }
    // Store code is never the owner's page: it runs only behind /apps/<slug>/.
    for (const path of ["apps/garden/index.html", "apps/garden/nested/page.html"]) {
      const store = await app.request(`/files/${path}`, { headers: { "sec-fetch-dest": "iframe" } });
      expectInert(store, "Store code in a frame");
      expect(store.headers.get(OWNER_PAGE_HEADER), path).toBeNull();
    }
    // Only pages are marked: an SVG or XML document is not something the shell runs.
    expect((await app.request("/files/projects/site/logo.svg")).headers.get(OWNER_PAGE_HEADER)).toBeNull();
    await writeFile(join(homePath, "projects/site/app.js"), "let a = 1;");
    await writeFile(join(homePath, "projects/site/style.css"), "a{}");
    for (const [path, type] of [["projects/site/app.js", "application/javascript"], ["projects/site/style.css", "text/css"]]) {
      const res = await app.request(`/files/${path}`);
      expect(res.headers.get("content-type"), path).toBe(type);
      expect(res.headers.get("content-disposition"), path).toBeNull();
    }
  });

  /**
   * Outcome: opening a file URL never runs markup on the owner's signed-in origin, whoever wrote
   * the bytes. Fault (ENG-764 Codex r7 new P0-1): provenance comes from the destination path, so
   * one HTML file copied out of a Store app (no manifest, no install record) was served as an
   * active document by the generic file routes, quarantined or not.
   */
  it("a single file copied out of a Store app is inert on every route, with or without a kill list", async () => {
    await installGarden();
    expect((await fileCopy(homePath, "apps/garden/index.html", "projects/inspect/page.html")).ok).toBe(true);
    expect((await fileCopy(homePath, "apps/garden/icon.svg", "projects/inspect/icon.svg")).ok).toBe(true);
    for (const round of ["listed", "quarantined"]) {
      for (const [path, bytes] of [["projects/inspect/page.html", PAGE], ["projects/inspect/icon.svg", SVG]]) {
        for (const [label, url] of routes(path!)) {
          for (const dest of ["document", "empty", undefined]) {
            const res = await app.request(url, { headers: dest ? { "sec-fetch-dest": dest, accept: "text/html" } : {} });
            expect(res.status, `${round} ${label} ${path}`).toBe(200);
            expectInertMarkup(res, `${round} ${label} ${path} ${dest}`);
            // The owner can still read what they copied.
            expect(await res.text(), label).toBe(bytes);
          }
        }
      }
      await quarantine(LISTING);
    }
  });

  it("the owner's own markup is inert on every route: HTML, SVG and XML documents", async () => {
    const pages = await writeOwnerPages();
    await writeFile(join(homePath, "projects/site/feed.xml"), "<?xml version=\"1.0\"?><?xml-stylesheet href=\"x.xsl\"?><a/>");
    await writeFile(join(homePath, "projects/site/page.xhtml"), "<html xmlns=\"http://www.w3.org/1999/xhtml\"><script>1</script></html>");
    for (const path of [...pages, "projects/site/logo.svg", "projects/site/feed.xml", "projects/site/page.xhtml"]) {
      for (const [label, url] of routes(path)) expectInertMarkup(await app.request(url), `${label} ${path}`);
    }
    // An image tag still shows the owner's SVG, and it keeps its cache lifetime.
    const svg = await app.request("/files/projects/site/logo.svg", { headers: { "sec-fetch-dest": "image" } });
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");
    expect(svg.headers.get("cache-control")).toContain("max-age=86400");
    expectInertMarkup(svg, "owner .svg");
    // What asked makes no difference: a frame load is inert on every route, for every kind of markup.
    for (const [label, url] of routes("projects/site/index.html")) expectInertMarkup(await app.request(url, { headers: { "sec-fetch-dest": "iframe" } }), `framed ${label}`);
    for (const path of ["projects/site/logo.svg", "projects/site/feed.xml"]) {
      expectInertMarkup(await app.request(`/files/${path}`, { headers: { "sec-fetch-dest": "iframe" } }), `framed ${path}`);
    }
  });

  it("a quarantined listing's code is refused on every route, and its data files are kept readable", async () => {
    await installGarden();
    await quarantine(LISTING);
    for (const path of ["apps/garden/index.html", "apps/garden/app.js", "apps/garden/icon.svg"]) {
      for (const [label, url] of routes(path)) {
        const res = await app.request(url);
        expect(res.status, `${label} ${path}`).toBe(403);
        expect(await res.text(), label).not.toContain("fetch(");
        expect(res.headers.get("content-type") ?? "", label).not.toMatch(/html|javascript|svg/);
      }
      expect((await app.request(`/files/${path}`, { method: "HEAD" })).status, path).toBe(403);
      expect((await app.request(`/api/files/media?path=${encodeURIComponent(path)}`, { method: "HEAD" })).status, path).toBe(403);
      // An explicit download is refused too.
      expect((await app.request(`/api/files/media?download=true&path=${encodeURIComponent(path)}`)).status, path).toBe(403);
      expect((await app.request(`/api/file-previews/content?kind=home&download=true&path=${encodeURIComponent(path)}`)).status, path).toBe(403);
    }
    expect((await app.request("/files/apps/garden/data.json")).status).toBe(200);
    expect((await app.request("/files/apps/garden/matrix.json")).status).toBe(200);
  });

  it("another listing on the kill list does not refuse this app", async () => {
    await installGarden();
    await quarantine("pub2:other");
    const res = await app.request("/files/apps/garden/index.html");
    expect(res.status).toBe(200);
    expectInert(res, "not quarantined");
  });

  it("the decision comes from the gateway's records, not from the request", async () => {
    await installGarden();
    for (const url of [
      "/files/apps/garden/index.html?store=false&download=false&trust=first_party",
      "/files/apps/./garden/../garden/index.html",
      "/api/files/blob?path=apps%2Fgarden%2Findex.html&filename=x.txt&secret=true",
      "/api/files/media?path=.%2Fapps%2Fgarden%2F%2Findex.html&download=false",
    ]) {
      const res = await app.request(url, { headers: { accept: "text/html", "sec-fetch-dest": "document", "x-matrix-store": "no" } });
      expect(res.status, url).toBe(200);
      expectInert(res, url);
    }
  });

  it("an install record that cannot be read does not release the app's code", async () => {
    await installGarden();
    await writeFile(installRecordPath(homePath, "garden"), "{");
    expectInert(await app.request("/files/apps/garden/index.html"), "unreadable record");
    // The manifest alone still names the Store.
    await rm(installRecordPath(homePath, "garden"));
    expectInert(await app.request("/files/apps/garden/index.html"), "missing record");
    // The record alone does too (the owner replaced the manifest).
    await rm(join(homePath, "apps/garden"), { recursive: true });
    await installGarden();
    await writeFile(join(homePath, "apps/garden/matrix.json"), JSON.stringify({ name: "Garden", slug: "garden" }));
    expectInert(await app.request("/files/apps/garden/index.html"), "manifest without provenance");
  });

  it("with the kill list in force, an app whose record cannot be read is refused: nothing says it is not listed", async () => {
    await installGarden();
    await writeFile(join(homePath, "apps/garden/matrix.json"), JSON.stringify({ name: "Garden", slug: "garden" }));
    await writeFile(installRecordPath(homePath, "garden"), "{");
    await quarantine("pub2:other");
    for (const [label, url] of routes("apps/garden/index.html")) expect((await app.request(url)).status, label).toBe(403);
  });

  it("the same code elsewhere in the home is inert too: Trash, install staging, a copy", async () => {
    await installGarden();
    await cp(join(homePath, "apps/garden"), join(homePath, "projects/copy-of-garden"), { recursive: true });
    await mkdir(join(homePath, "data/store-staging/installs/job-9"), { recursive: true });
    await writeFile(join(homePath, "data/store-staging/installs/job-9/index.html"), PAGE);
    const nested = await fileDelete(homePath, "apps/garden/nested");
    const moved = await fileDelete(homePath, "apps/garden");
    expect(moved.ok && nested.ok).toBe(true);

    for (const path of [`${moved.trashPath}/index.html`, `${nested.trashPath}/page.html`, "projects/copy-of-garden/index.html", "data/store-staging/installs/job-9/index.html"]) {
      for (const [label, url] of routes(path)) {
        const res = await app.request(url);
        expect(res.status, `${label} ${path}`).toBe(200);
        expectInert(res, `${label} ${path}`);
      }
    }
  });

  it("a quarantined app in Trash stays refused", async () => {
    await installGarden();
    const moved = await fileDelete(homePath, "apps/garden");
    await quarantine(LISTING);
    expect((await app.request(`/files/${moved.trashPath}/index.html`)).status).toBe(403);
  });
});
