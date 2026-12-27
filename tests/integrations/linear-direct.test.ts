import { describe, expect, it, vi } from "vitest";
import { connectedAppInputSchema } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { createLinearAction } from "../../packages/gateway/src/integrations/linear/transport.js";
import { createLinearOAuth } from "../../packages/gateway/src/integrations/linear/oauth.js";
import { getService } from "../../packages/gateway/src/integrations/registry.js";

const callback = "https://matrix.example.test/api/integrations/linear/oauth/callback";
const grant = { accessToken: "fixture-access", scopes: ["read", "write"] };

describe("Direct Linear GraphQL and OAuth", () => {
  it("uses the fixed registry request and response shape for every Linear action", async () => {
    const fixtures = {
      viewer: {}, list_teams: {}, list_projects: {}, list_workflow_states: { teamId: "team" },
      list_issues: { after: "cursor" }, create_issue: { teamId: "team", title: "Issue" },
      update_issue: { issueId: "issue", title: "Updated" }, comment_issue: { issueId: "issue", body: "Comment" },
      create_workflow_state: { teamId: "team", name: "Queued", color: "#123456" },
    };
    expect(Object.keys(getService("linear")!.actions)).toEqual(Object.keys(fixtures));
    const body = { data: { fixture: { success: true } } };
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(body));
    const execute = createLinearAction({ fetcher });
    for (const [actionId, params] of Object.entries(fixtures)) {
      const beforeSend = vi.fn(async () => {});
      await expect(execute(grant, { actionId, params, beforeSend })).resolves.toEqual({ data: body });
      const [url, request] = fetcher.mock.calls.at(-1)!;
      expect(url).toBe("https://api.linear.app/graphql");
      expect(request).toMatchObject({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
      expect(new Headers(request?.headers).get("authorization")).toBe("Bearer fixture-access");
      expect(JSON.parse(String(request?.body))).toEqual(getService("linear")!.actions[actionId]!.directApi!.mapBody!(params));
      expect(beforeSend).toHaveBeenCalledOnce();
    }
  });

  describe.each([
    { actionId: "create_issue", params: { teamId: "team", title: "New" } },
    { actionId: "update_issue", params: { issueId: "issue", title: "Updated" } },
  ])("$actionId priority", ({ actionId, params }) => {
    it.each([-1, 1.5, 5, "2"])("rejects %j before write admission or provider dispatch", async (priority) => {
      const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: { result: { success: true } } }));
      const beforeSend = vi.fn(async () => {});
      const execute = createLinearAction({ fetcher });
      await expect(execute(grant, { actionId, params: { ...params, priority }, beforeSend }))
        .rejects.toMatchObject({ status: 400 });
      expect(beforeSend).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
    });

    it.each([undefined, null, 0, 1, 2, 3, 4])("preserves priority %j without coercion", async (priority) => {
      const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: { result: { success: true } } }));
      const execute = createLinearAction({ fetcher });
      const values = priority === undefined ? params : { ...params, priority };
      await execute(grant, { actionId, params: values });
      const { input } = JSON.parse(String(fetcher.mock.calls[0]![1]?.body)).variables;
      if (priority === undefined) expect(input).not.toHaveProperty("priority");
      else expect(input.priority).toBe(priority);
    });
  });

  it.each(["title", "description", "projectId", "stateId", "assigneeId"])(
    "rejects null %s before an update can write the literal string 'null'", async field => {
      const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: { issueUpdate: { success: true } } }));
      const beforeSend = vi.fn(async () => {});
      const execute = createLinearAction({ fetcher });
      await expect(execute(grant, { actionId: "update_issue", params: { issueId: "issue", priority: 2, [field]: null }, beforeSend }))
        .rejects.toMatchObject({ status: 400 });
      expect(beforeSend).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
    });

  it("advertises optional update strings and sends only the supplied nullable priority", async () => {
    const schema = connectedAppInputSchema(getService("linear")!.actions.update_issue!);
    expect(schema).toMatchObject({ required: ["issueId"], properties: {
      title: { type: "string" }, description: { type: "string" }, projectId: { type: "string" },
      stateId: { type: "string" }, assigneeId: { type: "string" },
      priority: { anyOf: expect.arrayContaining([{ type: "null" }]) },
    } });
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: { issueUpdate: { success: true } } }));
    await createLinearAction({ fetcher })(grant, { actionId: "update_issue", params: { issueId: "issue", priority: null } });
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body)).variables).toEqual({ id: "issue", input: { priority: null } });
  });

  it("blocks ungranted writes and fails a partial GraphQL reply without leaking provider details", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: { viewer: null }, errors: [{ message: "private upstream" }] }));
    const execute = createLinearAction({ fetcher });
    await expect(execute({ ...grant, scopes: ["read"] }, { actionId: "create_issue", params: { teamId: "t", title: "Hello" } })).rejects.toMatchObject({ status: 403 });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(execute(grant, { actionId: "viewer" })).rejects.toThrow("Integration unavailable");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("uses S256 user consent, binds the grant to the returned user and workspace, and revokes the rotated token", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ access_token: "first", refresh_token: "initial-refresh", expires_in: 86_400, token_type: "Bearer", scope: "read write" }))
      .mockResolvedValueOnce(Response.json({ data: { viewer: { id: "viewer", email: "OWNER@example.test" }, organization: { id: "workspace" } } }))
      .mockResolvedValueOnce(Response.json({ access_token: "second", refresh_token: "rotated-refresh", expires_in: 86_400, token_type: "Bearer", scope: "read" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const oauth = createLinearOAuth({ clientId: "fixture-client", clientSecret: "fixture-secret", redirectUri: callback, fetcher, now: () => 1_000 });
    const verifier = "a".repeat(43);
    const target = new URL(oauth.authorize("state", verifier));
    expect(target.origin + target.pathname).toBe("https://linear.app/oauth/authorize");
    expect(Object.fromEntries(target.searchParams)).toMatchObject({ actor: "user", scope: "read,write", redirect_uri: callback,
      prompt: "consent", state: "state", code_challenge_method: "S256", code_challenge: expect.stringMatching(/^[\w-]{43}$/) });
    const exchange = await oauth.exchange("fixture-code", verifier);
    expect(exchange).toEqual({ subject: "workspace:viewer", email: "owner@example.test", credentials: {
      accessToken: "first", refreshToken: "initial-refresh", clientId: "fixture-client", scopes: ["read", "write"], expiresAt: 86_401_000,
    } });
    const updated = await oauth.refresh(exchange.credentials);
    expect(updated).toMatchObject({ accessToken: "second", refreshToken: "rotated-refresh", scopes: ["read"] });
    await oauth.revoke(updated);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "https://api.linear.app/oauth/token", "https://api.linear.app/graphql", "https://api.linear.app/oauth/token", "https://api.linear.app/oauth/revoke",
    ]);
    expect(String(fetcher.mock.calls[0]?.[1]?.body)).toContain(`code_verifier=${verifier}`);
    expect(String(fetcher.mock.calls[3]?.[1]?.body)).toBe("token=rotated-refresh&token_type_hint=refresh_token");
  });
});
