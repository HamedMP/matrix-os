import { describe, expect, it } from "vitest";
import { createTeamApi, TeamApiError, teamErrorCopy } from "./api";

// The Team page trusts this boundary: the bearer goes on every call, bad org ids never reach a URL,
// and a broken or hostile response turns into a typed error with safe copy, never raw text.

function fakeFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(url, init);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("team api", () => {
  it("lists organizations with the bearer and a deadline", async () => {
    const { fetch, calls } = fakeFetch(() => json({ complete: true, organizations: [{ organizationId: "org_1", name: "Acme", slug: "acme", role: "org:admin", memberCount: 3, aiSubmission: "x", membershipEpoch: 1 }] }));
    const api = createTeamApi({ fetch, bearer: async () => "tok" });
    const list = await api.organizations();
    expect(list.organizations[0]).toMatchObject({ organizationId: "org_1", name: "Acme", role: "org:admin" });
    expect(calls[0]!.url).toBe("/api/organizations");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("maps HTTP failures to typed codes with safe copy", async () => {
    for (const [status, code] of [[401, "signed_out"], [403, "forbidden"], [404, "not_found"], [422, "invalid"], [429, "rate_limited"], [503, "unavailable"]] as const) {
      const api = createTeamApi({ fetch: fakeFetch(() => json({ error: "Postgres said no at /srv/x" }, status)).fetch, bearer: async () => "tok" });
      const error = await api.organizations().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(TeamApiError);
      expect((error as TeamApiError).code).toBe(code);
      expect(teamErrorCopy(error)).not.toMatch(/Postgres|srv/);
    }
  });

  it("rejects a response that breaks the contract", async () => {
    const api = createTeamApi({ fetch: fakeFetch(() => json({ organization: "nope" })).fetch, bearer: async () => "tok" });
    await expect(api.roster("org_1")).rejects.toMatchObject({ code: "unavailable" });
  });

  it("treats a network failure as unavailable", async () => {
    const api = createTeamApi({ fetch: fakeFetch(() => { throw new TypeError("fetch failed"); }).fetch, bearer: async () => "tok" });
    await expect(api.organizations()).rejects.toMatchObject({ code: "unavailable" });
  });

  it("never puts an unsafe org id into a URL", async () => {
    const { fetch, calls } = fakeFetch(() => json({}));
    const api = createTeamApi({ fetch, bearer: async () => "tok" });
    expect(() => api.roster("../billing")).toThrow(TeamApiError);
    expect(calls).toHaveLength(0);
  });

  it("posts email invites as JSON to the org", async () => {
    const { fetch, calls } = fakeFetch(() => json({ invites: [] }));
    const api = createTeamApi({ fetch, bearer: async () => "tok" });
    await api.inviteByEmail("org_1", { emailAddresses: ["a@b.co"], role: "org:member", groupIds: [], kind: "email" });
    expect(calls[0]!.url).toBe("/api/organizations/org_1/invites");
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ emailAddresses: ["a@b.co"], role: "org:member" });
  });
});
