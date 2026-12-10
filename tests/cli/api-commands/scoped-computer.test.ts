import { runCommand, type CommandDef } from "citty";
import { STUDIO_V2_FLAGS } from "@matrix-os/contracts/public-api";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiCommand } from "../../../packages/sync-client/src/cli/commands/api.js";
import { computersCommand } from "../../../packages/sync-client/src/cli/commands/computers.js";
import { themeCommand } from "../../../packages/sync-client/src/cli/commands/theme.js";
import { viewsCommand } from "../../../packages/sync-client/src/cli/commands/views.js";

vi.mock("../../../packages/sync-client/src/cli/profiles.js", () => ({
  resolveCliProfile: async () => ({ platformUrl: "https://app.example", gatewayUrl: "https://app.example" }),
}));

const computer = { handle: "alice", availability: "available", kind: "customer", capabilities: [] };
const build = { ...computer, label: "Additional Computer", runtimeSlot: "build", gatewayPath: "/vm/alice?runtime=build" };
const primary = { ...computer, label: "Main Computer", runtimeSlot: "primary", gatewayPath: "/vm/alice" };
const ok = (result: unknown) => Response.json({ ok: true, result });

function platform(items = [build]) {
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const target = new URL(String(url));
    if (target.pathname === "/api/tokens/exchange") {
      return Response.json({
        accessToken: "test-access-token", scopes: ["computers.read", "system.read"], computers: null, expiresAt: Date.now() + 300_000,
      });
    }
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-access-token");
    if (target.pathname === "/api/v1/computers.list") return ok({ items, nextCursor: null });
    if (target.pathname === "/api/v1/computers.get") return ok(items.find((item) => item.runtimeSlot === JSON.parse(String(init?.body)).computer));
    if (!target.pathname.startsWith("/vm/alice/api/v1/") || target.searchParams.get("runtime") !== "build") {
      return new Response(null, { status: 401 });
    }
    if (target.pathname.endsWith("/openapi.json")) return Response.json({ openapi: "3.1.0" });
    return ok({
      items: [], excluded: [], skipped: 0,
      server: "gateway", apiVersion: 1, version: "7.0.0",
      flags: Object.fromEntries(Object.keys(STUDIO_V2_FLAGS).map((flag) => [flag, false])),
      flagSource: "none", operations: [],
    });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

beforeEach(() => {
  vi.stubEnv("MATRIX_TOKEN", `mtx_live_${"a".repeat(52)}00000000`);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  process.exitCode = undefined;
});

it.each([
  ["system.describe", apiCommand, "describe"],
  ["openapi.json", apiCommand, "openapi"],
  ["themes.list", themeCommand, "ls"],
  ["views.list", viewsCommand, "ls"],
] as const)("routes %s to the sole authorized computer", async (endpoint, command, verb) => {
  const fetcher = platform();
  await runCommand(command as CommandDef, { rawArgs: [verb, "--json"] });
  expect(process.exitCode).toBeUndefined();
  expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
    "https://app.example/api/tokens/exchange",
    "https://app.example/api/v1/computers.list",
    `https://app.example/vm/alice/api/v1/${endpoint}?runtime=build`,
  ]);
});

it("asks for --computer when several computers are authorized and accepts an explicit slot", async () => {
  const fetcher = platform([primary, build]);
  await runCommand(apiCommand, { rawArgs: ["describe", "--json"] });
  expect(process.exitCode).toBe(2);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining("--computer"));
  expect(fetcher).toHaveBeenCalledTimes(2);
  process.exitCode = undefined;
  await runCommand(apiCommand, { rawArgs: ["describe", "--json", "--computer", "build"] });
  expect(process.exitCode).toBeUndefined();
  expect(fetcher.mock.calls.at(-1)?.[0].toString()).toBe("https://app.example/vm/alice/api/v1/system.describe?runtime=build");
});

it.each([
  [["ls", "--json"], "computers.list"],
  [["show", "build", "--json"], "computers.get"],
] as const)("keeps scoped computer calls within their granted inventory operation (%s)", async (rawArgs, endpoint) => {
  const fetcher = platform();
  await runCommand(computersCommand, { rawArgs: [...rawArgs] });
  expect(process.exitCode).toBeUndefined();
  expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining("Additional Computer"));
  expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
    "https://app.example/api/tokens/exchange",
    `https://app.example/api/v1/${endpoint}`,
  ]);
});
