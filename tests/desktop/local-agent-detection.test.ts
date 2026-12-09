// This Mac's "+" menu says which coding agents the user's own shell can start
// (Figma 25.1). Fault caught: an agent offered as startable that ends in
// "command not found" (Pi installed under another fnm Node version).
import { describe, expect, it, vi } from "vitest";
import { createLocalAgentDetector } from "@desktop/main/local-terminals/agent-detection";

function detector(stdout: string | Error, now = { t: 0 }) {
  const run = vi.fn(async (_shell: string, _args: string[], _options: { env: Record<string, string>; timeoutMs: number; maxOutputBytes: number }) => {
    if (stdout instanceof Error) throw stdout;
    return stdout;
  });
  const detect = createLocalAgentDetector({
    shell: "/bin/zsh", env: { PATH: "/usr/bin:/bin", HOME: "/Users/me" }, extraPath: "/app/bin", run, now: () => now.t,
  });
  return { detect, run, now };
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
});
