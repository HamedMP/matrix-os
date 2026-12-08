import { describe, expect, it } from "vitest";
import { ClerkOrganizationUpstreamClient } from "../../../packages/platform/src/organizations/clerk-resolver.js";

const org = "org_2clerk000000000000000001";
const actor = "user_newcomer00000000000000";

function client(memberships: string[]) {
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (init?.method === "POST") return new Response(JSON.stringify({ errors: [{ code: "x" }] }), { status: 422 });
    expect(url.searchParams.get("user_id")).toBe(actor);
    return new Response(JSON.stringify({ data: memberships.map((user_id) => ({ public_user_data: { user_id } })) }), { status: 200 });
  };
  return new ClerkOrganizationUpstreamClient({ secretKey: "sk_test_x", fetchImpl });
}

describe("Clerk createMembership (Greptile #4126)", () => {
  it("treats a 422 as success only when Clerk confirms the membership", async () => {
    await expect(client([actor]).createMembership(org, actor, "org:member")).resolves.toBeUndefined();
    await expect(client([]).createMembership(org, actor, "org:member")).rejects.toThrow(/422/);
  });
});
