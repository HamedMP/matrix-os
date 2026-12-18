import { describe, expect, it, vi } from "vitest";
import { planPostHogRestAction, runPostHogRestAction } from "../../packages/platform/src/posthog-rest.js";

const trends = { kind: "TrendsQuery", dateRange: { date_from: "2026-10-01", date_to: "2026-10-08" }, series: [{ kind: "EventsNode", event: "$pageview" }] };
const insight = { kind: "InsightVizNode", source: trends };
const regional = { region: "eu" as const, projectId: 7 };
const grant = { accessToken: "fixture-access", scopes: ["project:read", "query:read", "insight:write"], projects: [7], organizations: [] };

const operations = [
  ["list_projects", { region: "eu", limit: 3, offset: 2 }, "GET", "/api/projects/?limit=3&offset=2", undefined],
  ["list_insights", regional, "GET", "/api/projects/7/insights/?limit=25&offset=0", undefined],
  ["get_insight", { ...regional, insightId: 44 }, "GET", "/api/projects/7/insights/44/", undefined],
  ["query", { ...regional, query: trends }, "POST", "/api/projects/7/query/", { query: trends, refresh: "blocking" }],
  ["create_insight", { ...regional, name: " Views ", query: insight }, "POST", "/api/projects/7/insights/", { name: " Views ", query: insight }],
  ["update_insight", { ...regional, insightId: 44, description: "Saved" }, "PATCH", "/api/projects/7/insights/44/", { description: "Saved" }],
  ["update_insight", { ...regional, insightId: 44, description: "" }, "PATCH", "/api/projects/7/insights/44/", { description: "" }],
] as const;

describe("PostHog regional REST adapter", () => {
  it.each(operations)("sends the original %s REST contract", (action, params, method, path, body) => {
    const plan = planPostHogRestAction(action, params);
    expect(plan).toMatchObject({ method, url: new URL(path, "https://eu.posthog.com"), region: "eu" });
    expect(plan.body === undefined ? undefined : JSON.parse(plan.body)).toEqual(body);
  });

  it("preserves a REST response exactly and denies an ungranted project before I/O", async () => {
    const envelope = { count: 6, next: null, previous: null, results: [{ id: 21, name: "Saved insight" }] };
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(envelope));
    await expect(runPostHogRestAction(planPostHogRestAction("list_insights", regional), grant, fetcher)).resolves.toEqual(envelope);
    await expect(runPostHogRestAction(planPostHogRestAction("query", { ...regional, projectId: 8, query: trends }), grant, fetcher))
      .rejects.toMatchObject({ code: "forbidden" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("matches the exact PostHog UUIDT organization in project lists and preflight checks", async () => {
    const organization = "019a9013-be20-0001-f334-13fa01b43d90";
    const restricted = { ...grant, organizations: [organization] };
    const project = { id: 7, organization };
    const page = { results: [project] };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json(project))
      .mockResolvedValueOnce(Response.json({ results: [] }))
      .mockResolvedValueOnce(Response.json({ ...project, organization: "019a9013-be20-0001-f334-13fa01b43d91" }));
    const list = planPostHogRestAction("list_projects", { region: "eu" });
    await expect(runPostHogRestAction(list, { ...restricted, projects: [] }, fetcher)).resolves.toEqual(page);
    const plan = planPostHogRestAction("query", { ...regional, query: trends });
    await expect(runPostHogRestAction(plan, restricted, fetcher)).resolves.toEqual({ results: [] });
    await expect(runPostHogRestAction(plan, restricted, fetcher)).rejects.toMatchObject({ code: "forbidden" });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("verifies organization membership before dispatching a project write", async () => {
    const allowedOrg = "c0000000-0000-4000-8000-000000000001";
    const unauthorizedOrg = "c0000000-0000-4000-8000-000000000002";
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ id: 7, organization: unauthorizedOrg }));
    await expect(runPostHogRestAction(planPostHogRestAction("update_insight", { ...regional, insightId: 44, name: "Exact" }),
      { ...grant, organizations: [allowedOrg] }, fetcher)).rejects.toMatchObject({ code: "forbidden" });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(new URL("https://eu.posthog.com/api/projects/7/"), expect.objectContaining({ method: "GET", redirect: "error" }));
  });

  it("rejects unsafe ids, unknown fields, and oversized descriptions before provider I/O", () => {
    expect(() => planPostHogRestAction("get_insight", { ...regional, insightId: 0 })).toThrow();
    expect(() => planPostHogRestAction("update_insight", { ...regional, insightId: 44, name: "Exact", query: insight })).toThrow();
    expect(() => planPostHogRestAction("create_insight", { ...regional, name: "Exact", query: insight, description: "a".repeat(401) })).toThrow();
  });
});

describe("PostHog project-scoped OAuth lists", () => {
  const organization = "019a9013-be20-0001-f334-13fa01b43d90";
  const other = "019a9013-be20-0001-f334-13fa01b43d91";
  const restricted = { ...grant, organizations: [organization] };
  const list = (params: Record<string, unknown> = {}) => planPostHogRestAction("list_projects", { region: "eu", ...params });
  const project = { id: 7, name: "Sandbox", organization };
  const privateProject = { ...project, api_token: "private", live_events_token: "private", config: { hidden: true } };

  it.each(["us", "eu"])("uses only the selected %s project detail when the collection denies scoped tokens", async region => {
    const fetcher = vi.fn<typeof fetch>(async url => new URL(String(url)).pathname === "/api/projects/"
      ? new Response(null, { status: 403 }) : Response.json(privateProject));
    await expect(runPostHogRestAction(list({ region }), grant, fetcher))
      .resolves.toEqual({ count: 1, next: null, previous: null, results: [project] });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(new URL("https://" + region + ".posthog.com/api/projects/7/"),
      expect.objectContaining({ method: "GET", redirect: "error", signal: expect.any(AbortSignal),
        headers: expect.objectContaining({ Authorization: "Bearer fixture-access" }) }));
  });

  it("deduplicates and orders IDs before slicing and only reads the selected page", async () => {
    const projects = [9, 5, 11, 7, 5, 3];
    const fetcher = vi.fn<typeof fetch>(async url => {
      const id = Number(new URL(String(url)).pathname.split("/")[3]);
      return Response.json({ id, organization });
    });
    await expect(runPostHogRestAction(list({ offset: 2, limit: 2 }), { ...restricted, projects }, fetcher)).resolves.toEqual({
      count: 5, previous: "https://eu.posthog.com/api/projects/?limit=2&offset=0",
      next: "https://eu.posthog.com/api/projects/?limit=2&offset=4",
      results: [{ id: 7, organization }, { id: 9, organization }],
    });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://eu.posthog.com/api/projects/7/", "https://eu.posthog.com/api/projects/9/",
    ]);
    expect(projects).toEqual([9, 5, 11, 7, 5, 3]);
  });

  it("returns an empty out-of-range page without provider I/O and checks the revision", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const confirm = vi.fn(async () => {});
    await expect(runPostHogRestAction(list({ offset: 25 }), grant, fetcher, undefined, confirm)).resolves.toEqual({
      count: 1, previous: "https://eu.posthog.com/api/projects/?limit=25&offset=0", next: null, results: [],
    });
    expect(confirm).toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("preserves legitimate collection pagination and strips provider secrets from every level", async () => {
    const page = { count: 30, previous: null, next: "https://eu.posthog.com/api/projects/?limit=25&offset=25" };
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ...page, internal: "private", results: [privateProject] }));
    await expect(runPostHogRestAction(list(), { ...restricted, projects: [] }, fetcher))
      .resolves.toEqual({ ...page, results: [project] });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(new URL("https://eu.posthog.com/api/projects/?limit=25&offset=0"),
      expect.objectContaining({ method: "GET" }));
  });

  it("does not echo credential-bearing or foreign pagination URLs", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ next: "https://eu.posthog.com/api/projects/?token=private",
      previous: "https://us.posthog.com/api/projects/?limit=1", results: [project] }));
    await expect(runPostHogRestAction(list(), { ...grant, projects: [] }, fetcher))
      .resolves.toEqual({ next: null, previous: null, results: [project] });
  });

  it.each([{ ...project, id: 8 }, { ...project, organization: other }, { id: 7 }, { ...project, organization: "invalid" }])(
    "rejects an unverified detail even if its ID exists elsewhere on the grant", async invalid => {
      const fetcher = vi.fn<typeof fetch>(async () => Response.json(invalid));
      await expect(runPostHogRestAction(list({ limit: 1 }), { ...restricted, projects: [7, 8] }, fetcher))
        .rejects.toMatchObject({ code: "forbidden" });
      expect(String(fetcher.mock.calls[0][0])).toBe("https://eu.posthog.com/api/projects/7/");
    });

  it("rejects out-of-scope collection results for organization-only grants", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ results: [project, { ...project, organization: other }] }));
    await expect(runPostHogRestAction(list(), { ...restricted, projects: [] }, fetcher)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("withholds a collection page when the organization grant changes during the read", async () => {
    let removed = false;
    const fetcher = vi.fn<typeof fetch>(async () => {
      removed = true;
      return Response.json({ results: [privateProject] });
    });
    const confirm = async () => {
      if (removed) throw new Error("revision changed");
    };
    await expect(runPostHogRestAction(list(), { ...restricted, projects: [] }, fetcher, undefined, confirm))
      .rejects.toThrow("revision changed");
  });

  it.each([[403, "forbidden"], [404, "forbidden"], [401, "expired"]] as const)(
    "fails the entire page on HTTP %s without a fallback, partial results or more batches", async (status, code) => {
      const fetcher = vi.fn<typeof fetch>(async url => {
        const id = Number(new URL(String(url)).pathname.split("/")[3]);
        return id === 2 ? new Response(null, { status }) : Response.json({ id, organization });
      });
      await expect(runPostHogRestAction(list(), { ...grant, projects: [1, 2, 3, 4, 5] }, fetcher)).rejects.toMatchObject({ code });
      const paths = fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname);
      expect(paths).toContain("/api/projects/2/");
      expect(paths).not.toContain("/api/projects/");
      expect(fetcher.mock.calls.length).toBeLessThan(5);
    });

  it("checks the connection revision before releasing a page and before reading more projects", async () => {
    let removed = false;
    const confirm = vi.fn(async () => {
      if (removed) throw new Error("revision changed");
    });
    const fetcher = vi.fn<typeof fetch>(async url => {
      removed = true;
      return Response.json({ id: Number(new URL(String(url)).pathname.split("/")[3]), organization });
    });
    for (const projects of [[7], [1, 2, 3, 4, 5]]) {
      removed = false;
      fetcher.mockClear();
      await expect(runPostHogRestAction(list(), { ...grant, projects }, fetcher, undefined, confirm)).rejects.toThrow("revision changed");
      expect(fetcher.mock.calls.length).toBeLessThan(5);
    }
  });

  it("forbids missing scope and invalid grant IDs before any outbound read", async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const invalid of [{ ...grant, scopes: ["query:read"] }, { ...grant, projects: [7, 0] }]) {
      await expect(runPostHogRestAction(list(), invalid, fetcher)).rejects.toMatchObject({ code: "forbidden" });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("caps parallel detail reads and applies one deadline across batches", async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    try {
      const fetcher = vi.fn<typeof fetch>(async url => {
        await new Promise(resolve => setTimeout(resolve, 6_000));
        return Response.json({ id: Number(new URL(String(url)).pathname.split("/")[3]), organization });
      });
      const pending = runPostHogRestAction(list(), { ...grant, projects: [1, 2, 3, 4, 5] }, fetcher);
      const settled = Promise.allSettled([pending]);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher.mock.calls.length).toBeGreaterThan(0);
      expect(fetcher.mock.calls.length).toBeLessThanOrEqual(4);
      await vi.advanceTimersByTimeAsync(10_001);
      expect(await settled).toMatchObject([{ status: "rejected", reason: { code: "provider" } }]);
      expect(fetcher.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(true);
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  });

  it("cancels remaining reads on denial even when one fetcher ignores cancellation", async () => {
    const fetcher = vi.fn<typeof fetch>(async url => {
      if (new URL(String(url)).pathname === "/api/projects/7/") return new Promise<Response>(() => {});
      return new Response(null, { status: 403 });
    });
    await expect(runPostHogRestAction(list(), { ...grant, projects: [7, 8] }, fetcher)).rejects.toMatchObject({ code: "forbidden" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it("does not start the next batch after caller cancellation", async () => {
    const caller = new AbortController();
    const fetcher = vi.fn<typeof fetch>(async url => {
      caller.abort();
      return Response.json({ id: Number(new URL(String(url)).pathname.split("/")[3]), organization });
    });
    await expect(runPostHogRestAction(list(), { ...grant, projects: [1, 2, 3, 4, 5] }, fetcher, caller.signal))
      .rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});
