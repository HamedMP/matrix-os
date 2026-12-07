import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { GET } from "../../shell/src/app/http-cache-reset.txt/route.js";
import { appDomainServiceWorkerResponse } from "../../packages/platform/src/app-domain-service-worker.js";

const ORIGIN = "https://app.matrix-os.com";
const workers = {
  shell: () => readFile("shell/public/service-worker.js", "utf8"),
  platform: () => appDomainServiceWorkerResponse().text(),
};

type Stores = Map<string, Map<string, Response>>;
const RESET = "/http-cache-reset.txt";
const resetAnswer = async () => new Response(null, { status: 204 });

/**
 * Runs a real worker script against in-memory caches and a scripted network. With
 * the `stores` of an earlier start, an activated worker starts again.
 */
async function startWorker(
  kind: keyof typeof workers, stored: Record<string, Record<string, string>> | Stores = {}, reset: (init: RequestInit) => Promise<Response> = resetAnswer,
) {
  const restarted = stored instanceof Map;
  const stores: Stores = restarted ? stored : new Map(Object.entries(stored).map(([name, entries]) =>
    [name, new Map(Object.entries(entries).map(([path, body]) => [ORIGIN + path, new Response(body)]))]));
  const key = (request: string | { url: string }) => new URL(typeof request === "string" ? request : request.url, ORIGIN).href;
  const network = vi.fn(async (_request: unknown): Promise<Response> => { throw new Error("offline"); });
  const resets: RequestInit[] = [];
  const claim = vi.fn();
  const listeners: Record<string, (event: object) => void> = {};
  const dispatch = async (type: string, event: object = {}) => {
    const pending: Array<Promise<unknown>> = [];
    listeners[type]!({ ...event, waitUntil: (work: Promise<unknown>) => pending.push(work) });
    await Promise.all(pending);
  };
  runInNewContext(await workers[kind](), {
    AbortController, Response, URL, clearTimeout, setTimeout,
    AbortSignal: { timeout: () => AbortSignal.timeout(20) },
    fetch: (request: unknown, init: RequestInit = {}) => {
      if (request !== RESET) return network(request);
      resets.push(init);
      expect(claim).not.toHaveBeenCalled();
      return reset(init);
    },
    console: { warn: vi.fn() },
    caches: {
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
      open: async (name: string) => {
        const store = stores.get(name) ?? new Map<string, Response>();
        stores.set(name, store);
        return {
          match: async (request: string | { url: string }) => store.get(key(request))?.clone(),
          put: async (request: string | { url: string }, response: Response) => { store.set(key(request), response); },
        };
      },
    },
    self: {
      clients: { claim }, location: new URL(ORIGIN), skipWaiting: vi.fn(),
      addEventListener: (type: string, listener: (event: object) => void) => { listeners[type] = listener; },
    },
  });
  if (!restarted) for (const type of ["install", "activate"]) await dispatch(type);
  return {
    network, resets, claim, stores,
    /** The worker's answer, or "browser" when it leaves the request alone. */
    open: async (path: string, destination = "image", mode = destination === "image" ? "no-cors" : "navigate") => {
      let answer: Promise<Response> | undefined;
      const request = { method: "GET", url: ORIGIN + path, mode, destination, headers: new Headers() };
      await dispatch("fetch", { request, respondWith: (response: Promise<Response>) => { answer = response; } });
      return answer ? (await answer).text() : "browser";
    },
  };
}
const answerWith = (body: string, cacheControl?: string, etag?: string) => async () => {
  const response = new Response(body, { headers: { ...(cacheControl && { "cache-control": cacheControl }), ...(etag && { etag }) } });
  Object.defineProperty(response, "type", { value: "basic" });
  return response;
};

describe.each(["shell", "platform"] as const)("%s worker and documents", (kind) => {
  it("deletes every cache of an earlier version", async () => {
    const earlier = { "/icons/old.svg": "old" };
    const worker = await startWorker(kind, {
      "matrix-os-static-v3": earlier, "matrix-os-html-v3": earlier, "matrix-os-static-app-v3": earlier,
    });
    for (const name of worker.stores.keys()) expect(name).not.toMatch(/v3$/);
    expect(await worker.open("/icons/old.svg")).toBe("offline");
  });

  it("serves images, fonts and sounds offline but never a document", async () => {
    const worker = await startWorker(kind);
    for (const path of ["/wallpapers/a.svg", "/fonts/a.woff2", "/textures/a.jpg", "/a.mp3"]) {
      worker.network.mockImplementation(answerWith("stored", "public, max-age=60"));
      expect(await worker.open(path)).toBe("stored");
      worker.network.mockRejectedValue(new Error("offline"));
      expect(await worker.open(path), path).toBe("stored");
      for (const destination of ["document", "iframe", "frame", "embed", "object", "fencedframe"]) {
        expect(await worker.open(path, destination), `${path} ${destination}`).toBe("browser");
        expect(await worker.open(path, destination, "no-cors"), `${path} ${destination}`).toBe("browser");
      }
      expect(await worker.open(path, "", "navigate")).toBe("browser");
    }
  });

  it("leaves owner documents to the network", async () => {
    const worker = await startWorker(kind);
    const content = ["/apps/notes/", "/files/a.html", "/files/a.svg", "/icons/a.svg", "/system-icons/a.svg", "/modules/a/", "/api/files/blob"];
    const paths = ["", "/vm/alice", "/vm/alice/~runtime/review"].flatMap((prefix) => content.map((path) => prefix + path));
    for (const path of [...paths, "/%61pps/notes/", "//apps/notes/"]) {
      for (const [destination, mode] of [["document", "navigate"], ["iframe", "navigate"], ["embed", "no-cors"], ["object", "no-cors"], ["", "navigate"]]) {
        expect(await worker.open(path, destination, mode), `${path} ${destination}`).toBe("browser");
      }
    }
  });

  it("empties the browser's HTTP cache once per version before it claims clients", async () => {
    const worker = await startWorker(kind);
    expect(worker.resets).toEqual([expect.objectContaining({ cache: "no-store", redirect: "error", signal: expect.any(AbortSignal) })]);
    // Browsers ignore the header for a request without credentials.
    expect(worker.resets[0]!.credentials ?? "same-origin").toBe("same-origin");
    expect(worker.claim).toHaveBeenCalledOnce();
    const next = await startWorker(kind, worker.stores);
    await next.open("/a", "document");
    expect(next.resets).toEqual([]);
  });

  it.each<[string, (init: RequestInit) => Promise<Response>]>([
    ["offline", async () => { throw new TypeError("offline"); }],
    ["a page instead of the reset", async () => new Response("page")],
    ["no answer", ({ signal }) => new Promise((_resolve, reject) => { signal!.addEventListener("abort", () => reject(signal!.reason)); })],
  ])("activates and tries again at each start after %s", async (_name, failure) => {
    const worker = await startWorker(kind, {}, failure);
    expect(worker.claim).toHaveBeenCalledOnce();
    await worker.open("/a", "document");
    expect(worker.resets).toHaveLength(1);
    expect((await startWorker(kind, worker.stores)).resets).toEqual([]);
    for (const [reset, attempts] of [[failure, 1], [resetAnswer, 1], [resetAnswer, 0]] as const) {
      const next = await startWorker(kind, worker.stores, reset);
      for (let visit = 0; visit < 2; visit += 1) expect(await next.open("/a", "document")).toBe("browser");
      expect(next.resets).toHaveLength(attempts);
    }
  });

  it("keeps version-matched private icons for images only", async () => {
    const icon = "/icons/a.png?v=abc";
    const policy = "private, max-age=31536000, immutable";
    for (const etag of ['"abc"', 'W/"abc"']) {
      const worker = await startWorker(kind);
      worker.network.mockImplementation(answerWith("icon", policy, etag));
      expect(await worker.open(icon)).toBe("icon");
      worker.network.mockRejectedValue(new Error("offline"));
      expect(await worker.open(icon), etag).toBe("icon");
      expect(await worker.open(icon, "document")).toBe("browser");
    }
    for (const [path, cacheControl, etag, destination] of [
      ["/icons/a.png?v=old", policy, '"abc"', "image"], ["/icons/a.png", policy, '"abc"', "image"], [icon, policy, undefined, "image"],
      ["/icons/a.png?v=", policy, '""', "image"], [icon, "private, no-store", '"abc"', "image"], [icon, policy, '"abc"', ""],
    ] as const) {
      const worker = await startWorker(kind);
      worker.network.mockImplementation(answerWith("icon", cacheControl, etag));
      expect(await worker.open(path, destination, "no-cors")).toBe("icon");
      worker.network.mockRejectedValue(new Error("offline"));
      expect(await worker.open(path, destination, "no-cors"), `${path} ${cacheControl} ${etag} ${destination}`).toBe("offline");
    }
  });

  it.each(["no-store", "private, max-age=60", "Private", "max-age=0,no-store", 'private="x-a"'])("does not store an asset marked %s", async (policy) => {
    const worker = await startWorker(kind);
    worker.network.mockImplementation(answerWith("fresh", policy));
    expect(await worker.open("/icons/a.svg")).toBe("fresh");
    worker.network.mockRejectedValue(new Error("offline"));
    expect(await worker.open("/icons/a.svg")).toBe("offline");
  });
});

describe("shell worker pages", () => {
  // Next marks the dynamic shell page no-store, and it is still the offline page.
  const shellPage = answerWith("shell", "private, no-cache, no-store, max-age=0, must-revalidate");

  it.each(["/", "/vm/alice", "/vm/alice/", "/vm/alice/~runtime/review/", "/vm/alice/shared/chat/abc"])("keeps %s available offline", async (path) => {
    const worker = await startWorker("shell");
    worker.network.mockImplementation(shellPage);
    expect(await worker.open(path, "document")).toBe("shell");
    worker.network.mockRejectedValue(new Error("offline"));
    expect(await worker.open(path, "document")).toBe("shell");
  });

  it("falls back to the precached shell page for a shell page it has not seen", async () => {
    const worker = await startWorker("shell", {});
    worker.network.mockImplementation(shellPage);
    await worker.open("/", "document");
    worker.network.mockRejectedValue(new Error("offline"));
    expect(await worker.open("/vm/alice", "document")).toBe("shell");
  });

  it.each(["", "/~runtime/review"])("never keeps other content under /vm/<handle>%s as a page", async (slot) => {
    const worker = await startWorker("shell");
    for (const path of ["/apps/notes/", "//apps/notes/", "/%61pps/notes/", "/shared/..%2fapps/notes/"]) {
      expect(await worker.open(`/vm/alice${slot}${path}`, "document"), path).toBe("browser");
    }
    expect(await worker.open(`/vm/alice${slot}/gateway/apps/notes/`, "document")).toBe("browser");
  });
});

describe("shell service worker", () => {
  it("has its own HTTP cache reset, for installs without the platform", async () => {
    const response = GET();
    expect(response.status).toBe(204);
    expect(response.headers.get("clear-site-data")).toBe('"cache"');
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("moves clients off the executable-asset cache generation that could strand stale bundles", async () => {
    const source = await readFile("shell/public/service-worker.js", "utf8");

    expect(source).toContain('const VERSION = "v4"');
  });

  it("turns uncached static fetch failures into a response instead of rejecting the FetchEvent", async () => {
    const source = await readFile("shell/public/service-worker.js", "utf8");

    expect(source).toContain("[sw] static fetch failed:");
    expect(source).toContain('new Response("offline",');
    expect(source).toContain("status: 504");
  });

  it("keeps private API and app document routes out of the service worker cache", async () => {
    const source = await readFile("shell/public/service-worker.js", "utf8");

    expect(source).toContain('p.startsWith("/api/")');
    expect(source).toContain('p.startsWith("/v1/")');
    expect(source).toContain('p.startsWith("/files/apps/")');
    expect(source).toContain('p.startsWith("/_next/data/")');
    expect(source).toContain('p.startsWith("/sign-in")');
    expect(source).toContain('p.startsWith("/sign-up")');
  });

  it("limits static caching to safe image, audio, and font files", async () => {
    const source = await readFile("shell/public/service-worker.js", "utf8");

    expect(source).not.toContain('p.startsWith("/_next/static/")');
    expect(source).not.toMatch(/woff2\?\|ttf\|css\|js/);
    expect(source).toContain('p.startsWith("/icons/")');
    expect(source).toContain('p.startsWith("/wallpapers/")');
    expect(source).toContain('p.startsWith("/files/system/wallpapers/")');
  });
});
