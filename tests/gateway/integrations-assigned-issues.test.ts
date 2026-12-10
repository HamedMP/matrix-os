// Outcome: Studio Tasks can read the issues assigned to the connected Linear and GitHub user through typed,
// read-only registry actions (spec 2797), so no raw GraphQL or free-form URL reaches the provider.
// Faults detected: completed/canceled Linear issues or closed GitHub issues listed as assigned work; another
// person's issues (no viewer/assigned filter); unbounded pages; caller-controlled cursors, extra keys or
// sizes reaching the provider; the actions classed as writes or missing from the catalog.
import { describe, expect, it, vi } from "vitest";
import { getAction, getService } from "../../packages/gateway/src/integrations/registry.js";
import { executeIntegrationAction, validateActionParams } from "../../packages/gateway/src/integrations/routes.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";

async function run(serviceId: string, actionId: string, params: Record<string, unknown>) {
  const proxyGet = vi.fn().mockResolvedValue([]);
  const proxyPost = vi.fn().mockResolvedValue({ data: {} });
  const runAction = vi.fn();
  await executeIntegrationAction({
    pipedream: { proxyGet, proxyPost, runAction } as unknown as PipedreamConnectClient,
    externalUserId: "owner", connection: { pipedream_account_id: "apn_account" },
    def: getService(serviceId)!, actionDef: getAction(serviceId, actionId)!, serviceId, actionId, params,
  });
  expect(runAction).not.toHaveBeenCalled();
  return { proxyGet, proxyPost };
}

describe("Linear list_assigned_issues", () => {
  it("is a read action on the viewer's open assigned issues, one bounded page", async () => {
    const action = getAction("linear", "list_assigned_issues")!;
    expect(action.risk).toBe("read");
    expect(validateActionParams(action, {})).toEqual({ valid: true });
    const { proxyPost } = await run("linear", "list_assigned_issues", { first: 20, after: "cursor-1" });
    const request = proxyPost.mock.calls[0]![0];
    expect(request.url).toBe("https://api.linear.app/graphql");
    const query = String(request.body.query).replace(/\s+/g, " ");
    expect(query).toContain("viewer { assignedIssues(");
    expect(query).toContain('filter: { state: { type: { nin: ["completed", "canceled"] } } }');
    expect(query).toContain("nodes { id identifier title url state { name type } team { key name } project { name } }");
    expect(query).toContain("pageInfo { hasNextPage endCursor }");
    expect(request.body.variables).toEqual({ first: 20, after: "cursor-1" });
  });

  it("defaults to 50 rows and no cursor", async () => {
    const { proxyPost } = await run("linear", "list_assigned_issues", {});
    expect(proxyPost.mock.calls[0]![0].body.variables).toEqual({ first: 50, after: null });
  });

  it.each([
    ["first over 50", { first: 51 }], ["first 0", { first: 0 }], ["fractional first", { first: 1.5 }], ["empty cursor", { after: "" }],
    ["cursor with whitespace", { after: "a b" }], ["oversized cursor", { after: "x".repeat(2049) }],
    ["a team filter", { teamId: "team" }], ["raw GraphQL", { query: "{ users { nodes { email } } }" }],
  ] as [string, Record<string, unknown>][])("refuses %s", (_label, params) => {
    expect(validateActionParams(getAction("linear", "list_assigned_issues")!, params).valid).toBe(false);
  });
});

describe("GitHub list_assigned_issues", () => {
  it("is a read action on open issues assigned to the user across repositories, one bounded page", async () => {
    const action = getAction("github", "list_assigned_issues")!;
    expect(action.risk).toBe("read");
    const { proxyGet } = await run("github", "list_assigned_issues", { page: 2, per_page: 25 });
    const request = proxyGet.mock.calls[0]![0];
    expect(request.url).toBe("https://api.github.com/issues");
    expect(request.params).toEqual({ filter: "assigned", state: "open", sort: "updated", per_page: "25", page: "2" });
    expect(request.headers).toMatchObject({ Accept: "application/vnd.github+json" });
  });

  it("defaults to 50 rows on the first page", async () => {
    const { proxyGet } = await run("github", "list_assigned_issues", {});
    expect(proxyGet.mock.calls[0]![0].params).toEqual({ filter: "assigned", state: "open", sort: "updated", per_page: "50", page: "1" });
  });

  it.each([
    [{ per_page: 51 }], [{ per_page: 0 }], [{ page: 101 }], [{ page: "2" }], [{ filter: "all" }], [{ state: "closed" }],
  ] as [Record<string, unknown>][])("refuses %j", (params) => {
    expect(validateActionParams(getAction("github", "list_assigned_issues")!, params).valid).toBe(false);
  });
});
