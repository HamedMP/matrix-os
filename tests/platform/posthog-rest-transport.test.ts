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
