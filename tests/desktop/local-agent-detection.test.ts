// This Mac's "+" menu says which coding agents the user's own shell can start
// (Figma 25.1). Fault caught: an agent offered as startable that ends in
// "command not found" (Pi installed under another fnm Node version).
import { describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalAgentDetector } from "@desktop/main/local-terminals/agent-detection";

// A fake home: directory listings and executable files under it.
function fakeHome(tree: Record<string, string[]> = {}, executables: string[] = []) {
  return {
    list: vi.fn(async (dir: string) => tree[dir] ?? []),
    isExecutable: vi.fn(async (file: string) => executables.includes(file)),
  };
}

function detector(stdout: string | Error, now = { t: 0 }, home = fakeHome()) {
  const run = vi.fn(async (_shell: string, _args: string[], _options: { env: Record<string, string>; timeoutMs: number; maxOutputBytes: number }) => {
    if (stdout instanceof Error) throw stdout;
    return stdout;
  });
  const detector = createLocalAgentDetector({
    shell: "/bin/zsh", env: { PATH: "/usr/bin:/bin", HOME: "/Users/me" }, home: "/Users/me", extraPath: "/app/bin", run, now: () => now.t, ...home,
  });
  return { detect: async () => (await detector()).agents, detector, run, now, home };
}

describe("This Mac agent detection", () => {
  it("asks the user's interactive login shell, as the agent terminal itself does", async () => {
    const { detect, run } = detector("matrix-agent:opencode\n");
    await detect();
    const [shell, args, options] = run.mock.calls[0]!;
    expect(shell).toBe("/bin/zsh");
    expect(args.slice(0, 3)).toEqual(["-l", "-i", "-c"]);
    expect(args[3]).toContain("command -v");
    expect(options.env.PATH).toBe("/app/bin:/usr/bin:/bin");
    expect(options.timeoutMs).toBeGreaterThan(0);
  });

  it("reports only the agents the shell found, ignoring profile noise", async () => {
    const { detect } = detector("Welcome back!\nmatrix-agent:opencode\nmatrix-agent:claude\nmatrix-agent:rm -rf\nmatrix-agent:pi extra\n");
    await expect(detect()).resolves.toEqual({ claude: true, codex: false, opencode: true, pi: false });
  });

  it("reuses a recent answer and asks again once it is stale", async () => {
    const { detect, run, now } = detector("matrix-agent:pi\n");
    await detect();
    await detect();
    expect(run).toHaveBeenCalledTimes(1);
    now.t += 60_000;
    await detect();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("reads the installed executable immediately after an installer settles", async () => {
    const { detect, detector: freshDetect, run } = detector("");
    expect((await detect()).opencode).toBe(false);
    run.mockResolvedValueOnce("matrix-agent:opencode\n");
    await expect(freshDetect({ fresh: true })).resolves.toMatchObject({ agents: { opencode: true } });
    expect((await detect()).opencode).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("never promotes a probe that started before the installer settled", async () => {
    const { detector: detect, run } = detector("");
    let settleOldProbe!: (stdout: string) => void;
    run.mockImplementationOnce(() => new Promise((resolve) => { settleOldProbe = resolve; }));
    const before = detect();
    run.mockResolvedValueOnce("matrix-agent:opencode\n");
    const after = detect({ fresh: true });
    const another = detect({ fresh: true });
    settleOldProbe("");
    await expect(before).resolves.toMatchObject({ agents: { opencode: false } });
    await expect(Promise.all([after, another])).resolves.toEqual([
      expect.objectContaining({ agents: expect.objectContaining({ opencode: true }) }),
      expect.objectContaining({ agents: expect.objectContaining({ opencode: true }) }),
    ]);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("proves a real executable instead of reporting a login-shell function as installed", async () => {
    const root = mkdtempSync(join(tmpdir(), "matrix-agent-executable-"));
    try {
      writeFileSync(join(root, "opencode"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      const detect = createLocalAgentDetector({
        shell: "/bin/sh", env: { PATH: root }, home: root, extraPath: root,
        run: async (_shell, args, { env }) => execFileSync("/bin/sh", ["-c", `codex() { :; }; ${args[3]}`], { env, encoding: "utf8" }),
      });
      expect((await detect({ fresh: true })).agents).toMatchObject({ codex: false, opencode: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("shares one shell between concurrent callers", async () => {
    const { detect, run } = detector("matrix-agent:pi\n");
    await Promise.all([detect(), detect(), detect()]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("fails without remembering the failure", async () => {
    const { detect, run } = detector(new Error("timed out"));
    await expect(detect()).rejects.toThrow();
    await expect(detect()).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(2);
  });

  // Pi installed under fnm Node 24.13.1 while the default is 24.18.0: the shell can't find it.
  it("finds an agent the shell misses in a version manager's bin folder, newest Node first", async () => {
    const fnm = "/Users/me/.local/share/fnm/node-versions";
    const home = fakeHome(
      { [fnm]: ["v24.9.0", "v24.13.1", "v24.18.0", ".DS_Store"] },
      [`${fnm}/v24.9.0/installation/bin/pi`, `${fnm}/v24.13.1/installation/bin/pi`],
    );
    const { detector: detect } = detector("matrix-agent:opencode\n", { t: 0 }, home);
    await expect(detect()).resolves.toEqual({
      agents: { claude: false, codex: false, opencode: true, pi: true },
      folders: { pi: `${fnm}/v24.13.1/installation/bin` },
    });
  });

  it("looks only in the app bin and allowlisted folders under home", async () => {
    const home = fakeHome({}, []);
    const { detector: detect } = detector("", { t: 0 }, home);
    await detect();
    const looked = [...home.list.mock.calls.map(([dir]) => dir), ...home.isExecutable.mock.calls.map(([file]) => file)];
    expect(looked.length).toBeGreaterThan(0);
    for (const path of looked) expect(path.startsWith("/Users/me/") || path.startsWith("/app/bin/")).toBe(true);
    expect(looked).toContain("/app/bin/opencode");
    expect(looked.some((path) => path.includes(".nvm/versions/node"))).toBe(true);
    expect(looked.some((path) => path.includes(".volta/bin"))).toBe(true);
  });

  it("does not search when the shell already finds every agent", async () => {
    const home = fakeHome();
    const { detector: detect } = detector("matrix-agent:claude\nmatrix-agent:codex\nmatrix-agent:opencode\nmatrix-agent:pi\n", { t: 0 }, home);
    await expect(detect()).resolves.toEqual({ agents: { claude: true, codex: true, opencode: true, pi: true }, folders: {} });
    expect(home.list).not.toHaveBeenCalled();
    expect(home.isExecutable).not.toHaveBeenCalled();
  });
});
