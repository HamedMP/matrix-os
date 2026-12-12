import { describe, expect, it } from "vitest";
import { ClerkOrganizationUpstreamClient } from "../../../packages/platform/src/organizations/clerk-resolver.js";

const org = "org_2clerk000000000000000001";
const actor = "user_newcomer00000000000000";

function client(memberships: string[], status: { create?: number; remove?: number; revoke?: number } = {}, createdAt?: number) {
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (init?.method === "POST" && url.pathname.endsWith("/revoke")) return new Response("{}", { status: status.revoke ?? 200 });
    if (init?.method === "POST") return new Response(JSON.stringify(status.create === 200 ? { id: "orgmem_new" } : { errors: [{ code: "x" }] }), { status: status.create ?? 422 });
    if (init?.method === "DELETE") return new Response("{}", { status: status.remove ?? 200 });
    expect(url.searchParams.get("user_id")).toBe(actor);
    return new Response(JSON.stringify({ data: memberships.map((user_id) => ({ id: "orgmem_old", public_user_data: { user_id }, ...(createdAt === undefined ? {} : { created_at: createdAt }) })) }), { status: 200 });
  };
  return new ClerkOrganizationUpstreamClient({ secretKey: "sk_test_x", fetchImpl });
}

describe("Clerk createMembership (Greptile #4126)", () => {
  it("treats a 422 as success only when Clerk confirms the membership", async () => {
    await expect(client([actor]).createMembership(org, actor, "org:member")).resolves.toEqual({ created: false, membershipId: "orgmem_old" });
    await expect(client([]).createMembership(org, actor, "org:member")).rejects.toThrow(/422/);
  });

  it("reports a membership it created and Clerk's id for it, so only that one can be undone (#4128 P0-2, r2 P0-3)", async () => {
    await expect(client([], { create: 200 }).createMembership(org, actor, "org:member")).resolves.toEqual({ created: true, membershipId: "orgmem_new" });
  });

  it("removing a membership that is already gone is success; any other failure is thrown for a retry (#4128 P0-2)", async () => {
    await expect(client([]).removeMembership(org, actor)).resolves.toBeUndefined();
    await expect(client([], { remove: 404 }).removeMembership(org, actor)).resolves.toBeUndefined();
    await expect(client([], { remove: 503 }).removeMembership(org, actor)).rejects.toThrow(/503/);
  });

  it("reads one membership with the time Clerk created it (#4128 P0-2)", async () => {
    await expect(client([actor], {}, 1_796_000_000_000).getMembership(org, actor)).resolves.toEqual({ membershipId: "orgmem_old", createdAt: new Date(1_796_000_000_000) });
    // No creation time from Clerk: the caller cannot date the membership, so it must leave it alone.
    await expect(client([actor]).getMembership(org, actor)).resolves.toEqual({ membershipId: "orgmem_old", createdAt: null });
    await expect(client([]).getMembership(org, actor)).resolves.toBeNull();
  });

  it("a refused invitation revoke carries Clerk's status, so the caller can tell a final refusal from an outage (#4128)", async () => {
    await expect(client([], { revoke: 404 }).revokeInvitation(org, "orginv_1")).rejects.toMatchObject({ status: 404 });
    await expect(client([], { revoke: 503 }).revokeInvitation(org, "orginv_1")).rejects.toMatchObject({ status: 503 });
  });
});
