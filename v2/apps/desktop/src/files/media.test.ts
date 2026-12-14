import { mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { createHome, type Home } from "./paths.ts";
import { mediaUrlFor, serveMedia } from "./protocol.ts";
import { parseRange } from "./range.ts";
import { createMediaTokens } from "./tokens.ts";

let root: string;
let home: Home;
let clip: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mos-media-"));
  await writeFile(path.join(root, "clip.mp4"), "0123456789");
  await writeFile(path.join(root, "page.html"), "<script>1</script>");
  home = await createHome(root);
  clip = path.join(home.lexical, "clip.mp4");
});

afterAll(() => rm(root, { recursive: true, force: true }));

it("parses single byte ranges and ignores what it cannot serve", () => {
  expect(parseRange(null, 10)).toBeNull();
  expect(parseRange("bytes=0-3", 10)).toEqual({ start: 0, end: 3 });
  expect(parseRange("bytes=4-", 10)).toEqual({ start: 4, end: 9 });
  expect(parseRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
  expect(parseRange("bytes=-30", 10)).toEqual({ start: 0, end: 9 });
  expect(parseRange("bytes=5-500", 10)).toEqual({ start: 5, end: 9 });
  expect(parseRange("bytes=10-", 10)).toBe("unsatisfiable");
  expect(parseRange("bytes=-0", 10)).toBe("unsatisfiable");
  expect(parseRange("bytes=0-1,4-5", 10)).toBeNull();
  expect(parseRange("bytes=5-2", 10)).toBeNull();
  expect(parseRange("items=0-1", 10)).toBeNull();
  expect(parseRange("bytes=99999999999999999999-", 10)).toBeNull();
});

it("expires tokens after the idle window and caps how many exist", () => {
  let now = 0;
  const tokens = createMediaTokens({ now: () => now, ttlMs: 1000, max: 2 });
  const grant = { lexical: clip, real: clip, name: "clip.mp4", mime: "video/mp4" };
  const first = tokens.issue(grant).token;
  now = 900;
  expect(tokens.use(first)).toBeDefined();
  now = 1800;
  expect(tokens.use(first)).toBeDefined();
  now = 2900;
  expect(tokens.use(first)).toBeUndefined();
  const a = tokens.issue(grant).token;
  const b = tokens.issue(grant).token;
  const c = tokens.issue(grant).token;
  expect(tokens.size()).toBe(2);
  expect(tokens.use(a)).toBeUndefined();
  expect(tokens.use(b)).toBeDefined();
  expect(tokens.use(c)).toBeDefined();
  expect(tokens.use("../../etc/passwd")).toBeUndefined();
});

const request = (url: string, headers: Record<string, string> = {}, method = "GET") =>
  new Request(url, { method, headers });

it("streams a granted file with range support", async () => {
  const tokens = createMediaTokens();
  const { token } = tokens.issue({ lexical: clip, real: clip, name: "clip.mp4", mime: "video/mp4" });
  const full = await serveMedia(request(mediaUrlFor(token, "clip.mp4")), tokens, home);
  expect(full.status).toBe(200);
  expect(full.headers.get("content-type")).toBe("video/mp4");
  expect(await full.text()).toBe("0123456789");
  const part = await serveMedia(request(mediaUrlFor(token, "clip.mp4"), { range: "bytes=2-4" }), tokens, home);
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe("bytes 2-4/10");
  expect(await part.text()).toBe("234");
  const beyond = await serveMedia(request(mediaUrlFor(token, "clip.mp4"), { range: "bytes=20-" }), tokens, home);
  expect(beyond.status).toBe(416);
});

it("refuses unknown tokens, other hosts and writes", async () => {
  const tokens = createMediaTokens();
  const { token } = tokens.issue({ lexical: clip, real: clip, name: "clip.mp4", mime: "video/mp4" });
  expect((await serveMedia(request(mediaUrlFor("x".repeat(32), "a")), tokens, home)).status).toBe(404);
  expect((await serveMedia(request(`mos-file://other/${token}/a`), tokens, home)).status).toBe(404);
  expect((await serveMedia(request(mediaUrlFor(token, "a"), {}, "POST"), tokens, home)).status).toBe(405);
});

it("sandboxes HTML responses", async () => {
  const tokens = createMediaTokens();
  const page = path.join(home.lexical, "page.html");
  const { token } = tokens.issue({ lexical: page, real: page, name: "page.html", mime: "text/html" });
  const response = await serveMedia(request(mediaUrlFor(token, "page.html")), tokens, home);
  expect(response.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts;/);
  expect(response.headers.get("content-security-policy")).not.toMatch(/allow-same-origin/);
});

it("stops serving when the granted path is swapped for a link outside home", async () => {
  const tokens = createMediaTokens();
  const swap = path.join(home.lexical, "swap.mp4");
  await writeFile(swap, "abc");
  const { token } = tokens.issue({ lexical: swap, real: swap, name: "swap.mp4", mime: "video/mp4" });
  await unlink(swap);
  await symlink("/etc/hostname", swap);
  expect((await serveMedia(request(mediaUrlFor(token, "swap.mp4")), tokens, home)).status).toBe(404);
});
