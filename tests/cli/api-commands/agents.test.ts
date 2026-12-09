import { runCommand, type CommandDef } from "citty";
import { afterEach, expect, it, vi } from "vitest";
import { subCommands } from "../../../packages/sync-client/src/cli/commands-table.js";

vi.mock("../../../packages/sync-client/src/cli/profiles.js", () => ({
  resolveCliProfile: async () => ({ platformUrl: "https://app.example", gatewayUrl: "https://unused.example" }),
}));
vi.mock("../../../packages/sync-client/src/cli/auth-state.js", () => ({
  requireCliAuthToken: async () => "fixture-session",
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

it.each(["profile", "token"])("sends a structured request to the selected computer using the %s credential", async (mode) => {
  if (mode === "token") vi.stubEnv("MATRIX_TOKEN", `mtx_live_${"a".repeat(52)}00000000`);
  else vi.stubEnv("MATRIX_TOKEN", undefined);
  const calls: string[] = [];
  const ok = (result: unknown) => Response.json({ ok: true, result });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const target = new URL(url);
    calls.push(target.pathname);
    if (target.pathname === "/api/tokens/exchange") return Response.json({
      accessToken: "fixture-access-token", scopes: ["agents.write", "computers.read"], computers: null, expiresAt: Date.now() + 300_000,
    });
    if (target.pathname === "/api/v1/computers.get") return ok({
      handle: "alice", availability: "available", kind: "customer", capabilities: [],
      label: "Additional Computer", runtimeSlot: "build", gatewayPath: "/vm/alice?runtime=build",
    });
    expect(target.hostname).toBe("app.example");
    expect(target.searchParams.get("runtime")).toBe("build");
    expect(target.pathname).toBe("/vm/alice/api/v1/agents.nodes.send");
    expect(JSON.parse(String(init?.body))).toEqual({ nodeId: "worker", text: "read the test results" });
    return ok({ sent: true });
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const command = (subCommands as Record<string, CommandDef>).agents;
  expect(command).toBeDefined();
  await runCommand(command!, { rawArgs: ["send", "worker", "read the test results", "--computer", "build", "--json"] });
  expect(calls.at(-1)).toBe("/vm/alice/api/v1/agents.nodes.send");
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"sent":true'));
  expect(process.exitCode).toBeUndefined();
});

it("prints the harness manual without authenticating or starting a session", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  await runCommand(subCommands.agents as CommandDef, { rawArgs: ["--skill"] });
  expect(log).toHaveBeenCalledWith(expect.stringContaining("matrix agents wait"));
  expect(fetcher).not.toHaveBeenCalled();
});

it("uploads the local result body to the report operation", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const folder = await mkdtemp(join(tmpdir(), "agents-report-"));
  const file = join(folder, "receipt.md");
  try {
    await writeFile(file, "Local test evidence.");
    vi.stubEnv("MATRIX_TOKEN", undefined);
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).result).toBe("Local test evidence.");
      return Response.json({ ok: true, result: { seq: 1, path: "agents/results/g1/worker-1.md", state: "done" } });
    });
    vi.stubGlobal("fetch", fetcher);
    await runCommand(subCommands.agents as CommandDef, { rawArgs: ["report", "worker", "--goal", "g1", "--state", "done", "--result", file] });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(process.exitCode).toBeUndefined();
  } finally { await rm(folder, { force: true, recursive: true }); }
});
