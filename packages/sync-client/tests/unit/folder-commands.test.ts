import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { defineCommand, runCommand } from "citty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subCommands } from "../../src/cli/commands-table.js";

const mocks = vi.hoisted(() => ({
  launch: vi.fn(),
  gatewayUrl: "http://127.0.0.1:4000",
}));
vi.mock("../../src/cli/desktop-link.js", () => ({ launchDesktopLink: mocks.launch }));
vi.mock("../../src/cli/profiles.js", () => ({
  resolveCliProfile: async () => ({ name: "local", gatewayUrl: mocks.gatewayUrl }),
}));
vi.mock("../../src/cli/auth-state.js", () => ({
  requireCliAuthToken: async () => "fixture-owner-session",
}));

const cli = defineCommand({ subCommands });
const projectId = "proj_01827be1-4180-41fb-8ba0-74b0265cdaee";
let root: string;
let folder: string;
let previousExit: typeof process.exitCode;

const run = (...rawArgs: string[]) => runCommand(cli, { rawArgs });
const hasGit = () => stat(join(folder, ".git")).then(() => true, (error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
  return false;
});
const registered = (localPath = folder) => Response.json({
  project: { id: projectId, name: "Project & notes", slug: "project-notes", kind: "folder", localPath },
}, { status: 201 });
const board = () => Response.json({
  settings: {
    projectId, taskKey: "PRO", linearConnected: false,
    automation: { startMovesToInProgress: true, prOpenMovesToReview: true, prMergeMovesToDone: true },
  },
});

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "matrix-folder-cli-")));
  folder = join(root, "Project & notes #draft + 2");
  await mkdir(folder);
  previousExit = process.exitCode;
  process.exitCode = 0;
  mocks.gatewayUrl = "http://127.0.0.1:4000";
  mocks.launch.mockReset().mockResolvedValue(true);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  process.exitCode = previousExit;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe("matrix open", () => {
  it("uses the current directory and prints the app URL when the desktop opener fails", async () => {
    mocks.launch.mockResolvedValue(false);
    await run("open");
    const url = new URL(mocks.launch.mock.calls[0]?.[0]);
    expect(url.protocol).toBe("matrixos:");
    expect(url.hostname).toBe("open");
    expect(url.searchParams.get("computer")).toBe("local");
    expect(url.searchParams.get("path")).toBe(await realpath(process.cwd()));
    expect(console.log).toHaveBeenCalledWith(url.href);
    expect(process.exitCode).toBe(0);
  });

  it("opens a relative folder and preserves spaces, ampersands, hashes and plus signs as path data", async () => {
    await run("open", relative(process.cwd(), folder));
    const url = new URL(mocks.launch.mock.calls[0]?.[0]);
    expect(url.searchParams.get("path")).toBe(folder);
    expect([...url.searchParams.keys()]).toEqual(["computer", "path"]);
    expect(url.hash).toBe("");
  });

  it("rejects a file before calling the desktop opener", async () => {
    const file = join(folder, "file.txt");
    await writeFile(file, "");
    await run("open", file);
    expect(mocks.launch).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });
});

describe("matrix project init", () => {
  it("registers the local folder, initializes Git and opens the same project's board", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => {
        expect(await hasGit()).toBe(false);
        return registered();
      })
      .mockImplementationOnce(async () => {
        expect(await hasGit()).toBe(true);
        return board();
      });
    vi.stubGlobal("fetch", fetch);
    await run("project", "init", folder);
    expect(process.exitCode).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [[createUrl, createInit], [boardUrl, boardInit]] = fetch.mock.calls;
    expect(String(createUrl)).toBe("http://127.0.0.1:4000/api/projects");
    expect(createInit?.method).toBe("POST");
    expect(new Headers(createInit?.headers).get("authorization")).toBe("Bearer fixture-owner-session");
    expect(JSON.parse(String(createInit?.body))).toEqual({
      mode: "folder", path: folder, name: "Project & notes #draft + 2", clientRequestId: expect.stringMatching(/^req_/),
    });
    expect(String(boardUrl)).toBe("http://127.0.0.1:4000/api/projects/project-notes/board/settings");
    expect(boardInit?.method).toBe("GET");
    expect(new Headers(boardInit?.headers).get("authorization")).toBe("Bearer fixture-owner-session");
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("project-notes"));
  });

  it("reuses the create request after board failure and preserves the existing repository", async () => {
    execFileSync("git", ["init", "--quiet", "--initial-branch=keep-me", folder]);
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(registered())
      .mockResolvedValueOnce(Response.json({ error: "board_unavailable" }, { status: 503 }))
      .mockResolvedValueOnce(registered())
      .mockResolvedValueOnce(board());
    vi.stubGlobal("fetch", fetch);
    await run("project", "init", folder);
    expect(process.exitCode).not.toBe(0);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("board"));
    process.exitCode = 0;
    await run("project", "init", folder);
    expect(process.exitCode).toBe(0);
    expect(fetch.mock.calls[0]?.[1]?.body).toBe(fetch.mock.calls[2]?.[1]?.body);
    expect(execFileSync("git", ["-C", folder, "symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim()).toBe("keep-me");
  });

  it("leaves Git and the board untouched when registration is denied or refers to another folder", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ error: "denied" }, { status: 403 }))
      .mockResolvedValueOnce(registered(root));
    vi.stubGlobal("fetch", fetch);
    await run("project", "init", folder);
    expect(process.exitCode).not.toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    await run("project", "init", folder);
    expect(process.exitCode).not.toBe(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await hasGit()).toBe(false);
  });

  it("sends a stable slug when the gateway cannot slugify a non-ASCII folder name", async () => {
    folder = join(root, "研究");
    await mkdir(folder);
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(registered())
      .mockResolvedValueOnce(Response.json({ error: "board_unavailable" }, { status: 503 }))
      .mockResolvedValueOnce(registered())
      .mockResolvedValueOnce(board());
    vi.stubGlobal("fetch", fetch);
    await run("project", "init", folder);
    expect(process.exitCode).not.toBe(0);
    process.exitCode = 0;
    await run("project", "init", folder);
    expect(process.exitCode).toBe(0);
    const first = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    const retry = JSON.parse(String(fetch.mock.calls[2]?.[1]?.body));
    expect(first).toMatchObject({ name: "研究", path: folder, slug: expect.stringMatching(/^[a-z0-9][a-z0-9-]{0,62}$/) });
    expect(retry).toEqual(first);
  });

  it("keeps local folder paths off a remote profile", async () => {
    mocks.gatewayUrl = "https://app.matrix-os.com/vm/work";
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await run("project", "init", folder);
    expect(process.exitCode).not.toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(await hasGit()).toBe(false);
  });
});
