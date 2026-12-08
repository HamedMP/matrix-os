import { describe, expect, it } from "vitest";
import { ClerkOrganizationUpstreamClient } from "../../../packages/platform/src/organizations/clerk-resolver.js";

const org = "org_2clerk000000000000000001";
const actor = "user_newcomer00000000000000";

function client(memberships: string[], status: { create?: number; remove?: number } = {}) {
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (init?.method === "POST") return new Response(JSON.stringify({ errors: [{ code: "x" }] }), { status: status.create ?? 422 });
    if (init?.method === "DELETE") return new Response("{}", { status: status.remove ?? 200 });
    expect(url.searchParams.get("user_id")).toBe(actor);
    return new Response(JSON.stringify({ data: memberships.map((user_id) => ({ public_user_data: { user_id } })) }), { status: 200 });
  };
  return new ClerkOrganizationUpstreamClient({ secretKey: "sk_test_x", fetchImpl });
}

describe("Clerk createMembership (Greptile #4126)", () => {
  it("treats a 422 as success only when Clerk confirms the membership", async () => {
    await expect(client([actor]).createMembership(org, actor, "org:member")).resolves.toEqual({ created: false });
    await expect(client([]).createMembership(org, actor, "org:member")).rejects.toThrow(/422/);
  });

  it("reports a membership it created, so only that one can be undone (#4128 P0-2)", async () => {
    await expect(client([], { create: 200 }).createMembership(org, actor, "org:member")).resolves.toEqual({ created: true });
  });

  it("removing a membership that is already gone is success; any other failure is thrown for a retry (#4128 P0-2)", async () => {
    await expect(client([]).removeMembership(org, actor)).resolves.toBeUndefined();
    await expect(client([], { remove: 404 }).removeMembership(org, actor)).resolves.toBeUndefined();
    await expect(client([], { remove: 503 }).removeMembership(org, actor)).rejects.toThrow(/503/);
  });
});
