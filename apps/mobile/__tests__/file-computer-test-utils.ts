import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { types } from "node:util";

import { fileRename, fileStat } from "../../../packages/gateway/src/file-ops";
import { fileSearch } from "../../../packages/gateway/src/file-search";
import { listDirectory } from "../../../packages/gateway/src/files-tree";

interface TrashModule {
  fileDelete(home: string, path: string, options: { withUndo: boolean }): Promise<{ ok: boolean; status?: number }>;
  trashList(home: string): Promise<{ entries: { originalPath: string }[] }>;
  trashRestore(home: string, trashPath: string, entryId?: string): Promise<{ ok: boolean; status?: number }>;
}
// Required, not imported: its types need Node's, which the app is not checked with.
const { fileDelete, trashList, trashRestore } = require("../../../packages/gateway/src/trash") as TrashModule;

// Jest gives tests an `Error` of their own, so the gateway would not know a
// missing file by the error that Node throws for it.
Object.defineProperty(Error, Symbol.hasInstance, {
  configurable: true,
  value(this: unknown, value: unknown) {
    return this === Error ? types.isNativeError(value) : Function.prototype[Symbol.hasInstance].call(this as () => void, value);
  },
});

export const GATEWAY = "https://app.matrix-os.com/vm/alice";

/**
 * A computer with real files in a folder of its own, read by the gateway's own
 * code. Requests can be held up, refused or left without an answer.
 */
export function fileComputer() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "matrix-files-")));
  const home = join(root, "home");
  mkdirSync(home);

  const answer = (body: unknown, status = 200) => ({
    ok: status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
    clone: () => ({ text: async () => JSON.stringify(body) }),
  }) as unknown as Response;

  const computer = {
    home,
    projects: [] as { id: string; slug: string; name: string; kind: string; localPath?: string }[],
    /** Files of projects outside the home, by `slug/path`. */
    projectFiles: {} as Record<string, string>,
    /** Every request, as `METHOD /path?query`. */
    requests: [] as string[],
    /** The requests that have been answered. */
    answered: [] as string[],
    /** Answers with this status instead; 0 gives no answer. */
    refuse: null as number | null,
    /** Refuses only changes, with this status. */
    refuseChanges: null as number | null,
    /** Makes the next change, but its answer never arrives. */
    loseNextAnswer: false,
    /** Holds back the answer to these searches until the promise resolves. */
    slowSearches: {} as Record<string, Promise<void>>,
    /** Holds back the content of every file until the promise resolves. */
    slowReads: undefined as Promise<void> | undefined,
    /** Makes changes at once, and holds back their answers until the promise resolves. */
    slowChanges: undefined as Promise<void> | undefined,
    /** Requests that were called off. */
    aborted: [] as string[],
    /** Ends every search before it finds anything, as the gateway can when it takes too long. */
    searchTimesOut: false,
    write(path: string, content: string) {
      const target = join(home, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    },
    move(from: string, to: string) { renameSync(join(home, from), join(home, to)); },
    remove(path: string) { rmSync(join(home, path), { recursive: true }); },
    exists: (path: string) => existsSync(join(home, path)),
    read: (path: string) => readFileSync(join(home, path), "utf8"),
    /** What is in the Trash, by the path it came from. */
    trash: async () => (await trashList(home)).entries.map((entry) => entry.originalPath),
    /** Lets what is running finish first: Jest fails a run in which the gateway warns after the tests. */
    async dispose() {
      disposed = true;
      await Promise.allSettled(running);
      rmSync(root, { recursive: true, force: true });
    },
  };
  let disposed = false;
  const running = new Set<Promise<unknown>>();

  async function onDisk<T>(work: () => Promise<T>): Promise<T> {
    if (disposed) throw new TypeError("Network request failed");
    const current = work();
    running.add(current);
    try {
      return await current;
    } finally {
      running.delete(current);
    }
  }

  async function change(route: string, body: Record<string, string>) {
    if (route === "/api/files/rename") return fileRename(home, body.from!, body.to!);
    if (route === "/api/files/delete") return fileDelete(home, body.path!, { withUndo: Boolean(body.withUndo) });
    return trashRestore(home, body.trashPath!, body.entryId);
  }

  async function respond(url: URL, sent: unknown): Promise<Response> {
    const path = url.searchParams.get("path") ?? "";
    switch (url.pathname.replace(/^\/vm\/\w+/, "")) {
      case "/api/workspace/projects":
        return answer({ projects: computer.projects });
      case "/api/files/list": {
        const entries = await onDisk(() => listDirectory(home, path));
        return entries ? answer({ path, entries }) : answer({ error: "Invalid path" }, 400);
      }
      case "/api/files/stat": {
        const stat = await onDisk(() => fileStat(home, path));
        return stat ? answer(stat) : answer({ error: "Not found" }, 404);
      }
      case "/api/files/rename":
      case "/api/files/delete":
      case "/api/files/trash/restore": {
        if (computer.refuseChanges) return answer({ error: "Use the shared project route" }, computer.refuseChanges);
        const result = await onDisk(() => change(url.pathname.replace(/^\/vm\/\w+/, ""), JSON.parse(String(sent))));
        await computer.slowChanges;
        if (computer.loseNextAnswer) {
          computer.loseNextAnswer = false;
          throw new TypeError("Network request failed");
        }
        return answer(result, result.ok ? 200 : result.status ?? 400);
      }
      case "/api/files/search": {
        const q = url.searchParams.get("q") ?? "";
        const limit = Number(url.searchParams.get("limit"));
        if (!q || q.length > 500 || !(limit >= 1 && limit <= 500)) return answer({ error: "Invalid search" }, 400);
        const found = await onDisk(() => fileSearch(home, { q, limit }));
        await computer.slowSearches[q];
        return answer(computer.searchTimesOut ? { ...found, results: [], truncated: true } : found);
      }
      case "/api/files/blob":
        await computer.slowReads;
        return computer.exists(path) ? answer(readFileSync(join(home, path), "utf8")) : answer({ error: "Not found" }, 404);
      case "/api/file-previews/metadata":
      case "/api/file-previews/content": {
        const key = `${url.searchParams.get("projectId")}/${path}`;
        const content = computer.projectFiles[key];
        if (content === undefined) return answer({ error: "not_found" }, 404);
        if (url.pathname.endsWith("/content")) return answer(content);
        return answer({
          resource: { kind: "project", projectId: url.searchParams.get("projectId"), path },
          name: path.split("/").at(-1), mimeType: "text/markdown", sizeBytes: content.length, kind: "markdown", version: "v1", canDownload: true,
        });
      }
      default:
        return answer({ error: "Not found" }, 404);
    }
  }

  jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const request = `${init?.method ?? "GET"} ${url.pathname.replace(/^\/vm\/\w+/, "")}${url.search}`;
    computer.requests.push(request);
    init?.signal?.addEventListener("abort", () => computer.aborted.push(request));
    if (computer.refuse === 0) throw new TypeError("Network request failed");
    if (computer.refuse) return answer({ error: "unavailable" }, computer.refuse);
    const response = await respond(url, init?.body);
    computer.answered.push(request);
    return response;
  });
  return computer;
}
