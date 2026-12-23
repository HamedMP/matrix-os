import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { fileStat } from "../../../packages/gateway/src/file-ops";
import { listDirectory } from "../../../packages/gateway/src/files-tree";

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
    /** Answers with this status instead; 0 gives no answer. */
    refuse: null as number | null,
    write(path: string, content: string) {
      const target = join(home, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    },
    remove(path: string) { rmSync(join(home, path), { recursive: true }); },
    exists: (path: string) => existsSync(join(home, path)),
    dispose() { rmSync(root, { recursive: true, force: true }); },
  };

  async function respond(url: URL): Promise<Response> {
    const path = url.searchParams.get("path") ?? "";
    switch (url.pathname.replace("/vm/alice", "")) {
      case "/api/workspace/projects":
        return answer({ projects: computer.projects });
      case "/api/files/list": {
        const entries = await listDirectory(home, path);
        return entries ? answer({ path, entries }) : answer({ error: "Invalid path" }, 400);
      }
      case "/api/files/stat": {
        const stat = await fileStat(home, path);
        return stat ? answer(stat) : answer({ error: "Not found" }, 404);
      }
      case "/api/files/blob":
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
    computer.requests.push(`${init?.method ?? "GET"} ${url.pathname.replace("/vm/alice", "")}${url.search}`);
    if (computer.refuse === 0) throw new TypeError("Network request failed");
    if (computer.refuse) return answer({ error: "unavailable" }, computer.refuse);
    return respond(url);
  });
  return computer;
}
