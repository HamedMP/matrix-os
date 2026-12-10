import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { defineCommand, runCommand } from "citty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subCommands } from "../../src/cli/commands-table.js";

const launch = vi.hoisted(() => vi.fn());
vi.mock("../../src/cli/desktop-link.js", () => ({ launchDesktopLink: launch }));

const cli = defineCommand({ subCommands });
let root: string;
let folder: string;
let previousExit: typeof process.exitCode;

const run = (...rawArgs: string[]) => runCommand(cli, { rawArgs });
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "matrix-folder-cli-")));
  folder = join(root, "Project & notes #draft + 2");
  await mkdir(folder);
  previousExit = process.exitCode;
  process.exitCode = 0;
  launch.mockReset().mockResolvedValue(true);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  process.exitCode = previousExit;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe("folder commands", () => {
  it("uses folder commands without offering a separate project initialization command", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    expect(subCommands).not.toHaveProperty("project");
    await expect(run("project", "init", folder)).rejects.toThrow("Unknown command project");
    expect(fetch).not.toHaveBeenCalled();

    await run("completion");
    expect(console.log).toHaveBeenLastCalledWith(expect.stringMatching(/^open$/m));
    expect(console.log).not.toHaveBeenLastCalledWith(expect.stringMatching(/^project$/m));
  });

  it("uses the current directory and prints the app URL when the desktop opener fails", async () => {
    launch.mockResolvedValue(false);
    await run("open");
    const url = new URL(launch.mock.calls[0]?.[0]);
    expect(url.protocol).toBe("matrixos:");
    expect(url.hostname).toBe("open");
    expect(url.searchParams.get("computer")).toBe("local");
    expect(url.searchParams.get("path")).toBe(await realpath(process.cwd()));
    expect(console.log).toHaveBeenCalledWith(url.href);
    expect(process.exitCode).toBe(0);
  });

  it("opens a relative folder and preserves spaces, ampersands, hashes and plus signs as path data", async () => {
    await run("open", relative(process.cwd(), folder));
    const url = new URL(launch.mock.calls[0]?.[0]);
    expect(url.searchParams.get("path")).toBe(folder);
    expect([...url.searchParams.keys()]).toEqual(["computer", "path"]);
    expect(url.hash).toBe("");
  });

  it("rejects a file before calling the desktop opener", async () => {
    const file = join(folder, "file.txt");
    await writeFile(file, "");
    await run("open", file);
    expect(launch).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenLastCalledWith("Choose an existing folder on this computer.");
    expect(process.exitCode).toBe(2);
  });
});
