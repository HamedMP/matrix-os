// Outcome: Web Studio's New project (L5.1/L5.2) opens a terminal in the new project's own workspace, in its folder.
// Faults detected: the terminal landing in the unscoped `main` workspace, a slug resolved to the wrong project,
// the terminal starting in the home folder (t14m: cwd "" resolves to home), a tab created after a failed step,
// a malformed gateway answer treated as a terminal, an absolute or escaping folder used as the cwd.
import { describe, expect, it, vi } from "vitest";
import { createProjectTerminal } from "../../shell/src/lib/web-project-terminal";

const WS = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;

function gateway(overrides: Partial<Record<"projects" | "location" | "ensure" | "tabs", Response>> = {}) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith("/api/workspace/projects")) return overrides.projects ?? Response.json({ projects: [{ id: "proj_other", slug: "kiki", name: "kiki" }, { id: "proj_new", slug: "site", name: "site" }] });
    // A managed project's code lives in projects/<slug>/repo; the gateway names it relative to home.
    if (url.endsWith("/api/projects/site/files-location?projectId=proj_new")) return overrides.location ?? Response.json({ path: "projects/site/repo" });
    if (url.endsWith("/api/terminal/workspaces/ensure")) return overrides.ensure ?? Response.json({ workspace: { id: WS } });
    if (url.endsWith(`/api/terminal/workspaces/${WS}/tabs`)) return overrides.tabs ?? Response.json({ tab: { id: TAB } });
    return new Response(null, { status: 404 });
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

describe("createProjectTerminal", () => {
  it("resolves the slug and the project's folder, ensures its workspace and starts the tab in that folder", async () => {
    const { calls, fetchImpl } = gateway();
    expect(await createProjectTerminal({ slug: "site" }, { gatewayUrl: "http://gw", fetchImpl })).toBe(`${WS}:${TAB}`);
    expect(calls.map((call) => `${call.method} ${call.url.replace("http://gw", "")}`)).toEqual([
      "GET /api/workspace/projects",
      "GET /api/projects/site/files-location?projectId=proj_new",
      "POST /api/terminal/workspaces/ensure",
      `POST /api/terminal/workspaces/${WS}/tabs`,
    ]);
    expect(calls[2]!.body).toEqual({ projectId: "proj_new" });
    // Named after the project folder (the checkout's parent), not "repo" or a random handle.
    expect(calls[3]!.body).toMatchObject({ name: "site", cwd: "projects/site/repo" });
  });

  it("numbers the project name past the terminals its workspace already has", async () => {
    const { calls, fetchImpl } = gateway({ ensure: Response.json({ workspace: { id: WS, tabs: [{ id: TAB, name: "Site" }] } }) });
    expect(await createProjectTerminal({ slug: "site", id: "proj_new" }, { gatewayUrl: "http://gw", fetchImpl })).toBe(`${WS}:${TAB}`);
    expect(calls.at(-1)!.body).toMatchObject({ name: "site-2" });
  });

  it("uses a known project id without listing projects", async () => {
    const { calls, fetchImpl } = gateway();
    await createProjectTerminal({ slug: "site", id: "proj_new" }, { gatewayUrl: "http://gw", fetchImpl });
    expect(calls[0]!.url).toBe("http://gw/api/projects/site/files-location?projectId=proj_new");
    expect(calls.at(-1)!.body).toMatchObject({ cwd: "projects/site/repo" });
  });

  it("an unknown slug, an unknown folder, an unsafe folder, a failed workspace or a malformed tab gives null; never home", async () => {
    expect(await createProjectTerminal({ slug: "missing" }, { gatewayUrl: "http://gw", fetchImpl: gateway().fetchImpl })).toBeNull();
    for (const location of [new Response(null, { status: 404 }), Response.json({ path: "/home/matrix/projects/site" }), Response.json({ path: "../etc" }), Response.json({ path: "projects/../.." }), Response.json({ path: "" })]) {
      const unsafe = gateway({ location });
      expect(await createProjectTerminal({ slug: "site" }, { gatewayUrl: "http://gw", fetchImpl: unsafe.fetchImpl })).toBeNull();
      expect(unsafe.calls.some((call) => call.url.includes("/api/terminal/"))).toBe(false);
    }
    const failed = gateway({ ensure: new Response(null, { status: 500 }) });
    expect(await createProjectTerminal({ slug: "site" }, { gatewayUrl: "http://gw", fetchImpl: failed.fetchImpl })).toBeNull();
    expect(failed.calls.some((call) => call.url.includes("/tabs"))).toBe(false);
    const malformed = gateway({ tabs: Response.json({ tab: { id: "nope" } }) });
    expect(await createProjectTerminal({ slug: "site" }, { gatewayUrl: "http://gw", fetchImpl: malformed.fetchImpl })).toBeNull();
  });
});
