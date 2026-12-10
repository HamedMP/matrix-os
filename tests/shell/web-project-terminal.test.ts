// Outcome: Web Studio's New project (L5.1/L5.2) opens a terminal in the new project's own workspace.
// Faults detected: the terminal landing in the unscoped `main` workspace, a slug resolved to the wrong project,
// a tab created after the workspace failed, a malformed gateway answer treated as a terminal.
import { describe, expect, it, vi } from "vitest";
import { createProjectTerminal } from "../../shell/src/lib/web-project-terminal";

const WS = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;

function gateway(overrides: Partial<Record<"projects" | "ensure" | "tabs", Response>> = {}) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith("/api/workspace/projects")) return overrides.projects ?? Response.json({ projects: [{ id: "proj_other", slug: "kiki", name: "kiki" }, { id: "proj_new", slug: "site", name: "site" }] });
    if (url.endsWith("/api/terminal/workspaces/ensure")) return overrides.ensure ?? Response.json({ workspace: { id: WS } });
    if (url.endsWith(`/api/terminal/workspaces/${WS}/tabs`)) return overrides.tabs ?? Response.json({ tab: { id: TAB } });
    return new Response(null, { status: 404 });
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

describe("createProjectTerminal", () => {
  it("resolves the slug, ensures that project's workspace and creates a tab in it", async () => {
    const { calls, fetchImpl } = gateway();
    expect(await createProjectTerminal({ slug: "site" }, { gatewayUrl: "http://gw", fetchImpl })).toBe(`${WS}:${TAB}`);
    expect(calls.map((call) => `${call.method} ${call.url.replace("http://gw", "")}`)).toEqual([
      "GET /api/workspace/projects",
      "POST /api/terminal/workspaces/ensure",
      `POST /api/terminal/workspaces/${WS}/tabs`,
    ]);
    expect(calls[1]!.body).toEqual({ projectId: "proj_new" });
  });

  it("uses a known project id without looking it up", async () => {
    const { calls, fetchImpl } = gateway();
    await createProjectTerminal({ slug: "site", id: "proj_new" }, { gatewayUrl: "http://gw", fetchImpl });
    expect(calls[0]!.url).toBe("http://gw/api/terminal/workspaces/ensure");
  });

  it("an unknown slug, a failed workspace or a malformed tab gives null and creates nothing more", async () => {
    expect(await createProjectTerminal({ slug: "missing" }, { gatewayUrl: "http://gw", fetchImpl: gateway().fetchImpl })).toBeNull();
    const failed = gateway({ ensure: new Response(null, { status: 500 }) });
    expect(await createProjectTerminal({ slug: "site" }, { gatewayUrl: "http://gw", fetchImpl: failed.fetchImpl })).toBeNull();
    expect(failed.calls.some((call) => call.url.includes("/tabs"))).toBe(false);
    const malformed = gateway({ tabs: Response.json({ tab: { id: "nope" } }) });
    expect(await createProjectTerminal({ slug: "site" }, { gatewayUrl: "http://gw", fetchImpl: malformed.fetchImpl })).toBeNull();
  });
});
