import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/platform/client", () => ({ currentBearer: async () => "token", useClient: () => null }));

const { listAssigned, listSources, startBoardTask, tasksErrorMessage, TasksError } = await import("./data");

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, sourceId: "board-kiki", key: `KIKI-${id}`, title: `Task ${id}`, project: "Kiki", state: "Todo", agent: null, ...extra,
});
const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("tasks data (3e.5 on tasks.* operations)", () => {
  it("follows the cursor across pages and posts each operation by name with the bearer", async () => {
    const calls: Array<{ url: string; body: unknown; auth: string | null }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, body, auth: new Headers(init.headers).get("authorization") });
      return body.cursor ? ok({ items: [row("2")], nextCursor: null }) : ok({ items: [row("1", { projectSlug: "kiki" })], nextCursor: "1" });
    });
    const rows = await listAssigned();
    expect(rows.map((entry) => entry.id)).toEqual(["1", "2"]);
    expect(calls.map((call) => call.url)).toEqual(["/api/v1/tasks.assigned.list", "/api/v1/tasks.assigned.list"]);
    expect(calls[1]!.body).toEqual({ cursor: "1" });
    expect(calls[0]!.auth).toBe("Bearer token");
  });

  it("reads issue rows with a url and no board (Open issue, no Start agent)", async () => {
    vi.stubGlobal("fetch", async () => ok({ items: [row("9", { url: "https://linear.app/x/issue/ENG-9" })], nextCursor: null }));
    const [issue] = await listAssigned();
    expect(issue!.url).toBe("https://linear.app/x/issue/ENG-9");
    expect(issue!.projectSlug).toBeUndefined();
  });

  it("a gateway without the operation reads as 'update it', not as no tasks", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ok: false, error: { code: "not_found" } }), { status: 404 }));
    const failure = await listSources().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TasksError);
    expect(tasksErrorMessage(failure)).toMatch(/Update it/);
  });

  it("refuses to start an issue that has no board task", async () => {
    await expect(startBoardTask(row("3") as never)).rejects.toMatchObject({ code: "board_only" });
  });

  it("a retried start reuses its request id so the gateway resumes it", async () => {
    const ids: string[] = [];
    let attempt = 0;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      ids.push(JSON.parse(String(init.body)).clientRequestId);
      attempt += 1;
      if (attempt === 1) return new Response("{}", { status: 503 });
      return new Response("not json", { status: 200 });
    });
    const task = row("4", { projectSlug: "kiki" }) as never;
    await expect(startBoardTask(task)).rejects.toBeInstanceOf(TasksError);
    await expect(startBoardTask(task)).rejects.toBeInstanceOf(TasksError);
    expect(ids[0]).toBe(ids[1]);
  });
});
