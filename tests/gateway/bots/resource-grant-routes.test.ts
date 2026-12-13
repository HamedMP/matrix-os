import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createBotResourceCandidates, resolveBotResourceGitHubReviewAccess } from "../../../packages/gateway/src/bots/resource-grant-candidates.js";
import { createBotRoutes } from "../../../packages/gateway/src/bots/routes.js";
import { markVerifiedRuntimeBearer, MissingRequestPrincipalError } from "../../../packages/gateway/src/request-principal.js";

const ownerId = "user_owner_1";
const agentId = "bot_0123456789abcdef";
const path = `/api/chat-agents/${agentId}/resource-grants`;
const candidateId = "source_0123456789abcdef0123456789abcdef0123456789abcdef";
const grantId = "rgr_0123456789abcdef0123456789abcdef";
const kind = "github_repository";
const label = "matrix-qa/review-fixture";
const grant = { id: grantId, kind, label, revision: 1 } as const;
const revoked = { grantId, revokedAt: "2026-11-26T12:00:00.000Z" };

function harness() {
  const resourceGrants = {
    list: vi.fn(async () => ({ candidates: [{ id: candidateId, kind, label }], grants: [] })),
    grant: vi.fn(async () => ({ grant })),
    revoke: vi.fn(async () => revoked),
  };
  const app = createBotRoutes({ resourceGrants, getPrincipal: () => ({ userId: ownerId, source: "jwt" }) });
  return { app, resourceGrants };
}

const json = (method: "POST" | "DELETE", payload: object) => ({
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
});

describe("owner Agent resource grant HTTP routes", () => {
  it("negotiates the third pilot review assignment only for clients that request it", async () => {
    const { resourceGrants } = harness();
    const pilot = { id: "rgr_7ec000000000" + "0".repeat(20), kind: "slack_channel", label: "#tech · Review pull requests", routeKind: "review", revision: 1 } as const;
    const listWithPilotReview = vi.fn(async () => ({ grants: [pilot], candidates: [] }));
    const app = createBotRoutes({ resourceGrants: { ...resourceGrants, listWithPilotReview }, getPrincipal: () => ({ userId: ownerId, source: "jwt" }) });
    expect((await (await app.request(path)).json()).grants).toEqual([]);
    expect(listWithPilotReview).not.toHaveBeenCalled();
    expect((await (await app.request(path + "?pilotReview=1")).json()).grants).toEqual([pilot]);
    expect(listWithPilotReview).toHaveBeenCalledExactlyOnceWith(ownerId, agentId);
    expect((await app.request(path + "?pilotReview=yes")).status).toBe(400);
  });

  it("lists private candidates and passes the verified owner, exact Agent, and approved candidate to the service", async () => {
    const { app, resourceGrants } = harness();
    const list = await app.request(path, { headers: { "X-Platform-User-Id": "other_user" } });
    expect(list.status).toBe(200);
    expect(list.headers.get("cache-control")).toBe("private, no-store");
    expect(await list.json()).toEqual({ candidates: [{ id: candidateId, kind, label }], grants: [] });
    expect(resourceGrants.list).toHaveBeenCalledWith(ownerId, agentId);

    const saved = await app.request(path, json("POST", { candidateId }));
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ grant });
    expect(resourceGrants.grant).toHaveBeenCalledWith(ownerId, agentId, candidateId);

    const removed = await app.request(`${path}/${grantId}`, json("DELETE", { baseRevision: 1 }));
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual(revoked);
    expect(resourceGrants.revoke).toHaveBeenCalledWith(ownerId, agentId, grantId, 1);
  });

  it("refuses missing principals, malformed IDs, attempts to provide scopes directly, and oversized mutation bodies", async () => {
    const { app, resourceGrants } = harness();
    const signedOut = createBotRoutes({ resourceGrants, getPrincipal: () => { throw new MissingRequestPrincipalError(); } });
    expect((await signedOut.request(path)).status).toBe(401);
    const configuredIdentity = createBotRoutes({ resourceGrants, getPrincipal: () => ({ userId: ownerId, source: "configured-container" }) });
    expect((await configuredIdentity.request(path, json("POST", { candidateId }))).status).toBe(403);
    expect((await app.request("/api/chat-agents/wrong/resource-grants")).status).toBe(400);
    expect((await app.request(path, json("POST", { candidateId, teamId: "T1234", channelId: "C1234567" }))).status).toBe(400);
    expect((await app.request(path, { ...json("POST", { candidateId }), headers: { "Content-Type": "text/plain" } })).status).toBe(400);
    expect((await app.request(`${path}/${grantId}`, json("DELETE", { baseRevision: 0 }))).status).toBe(400);
    expect((await app.request(`${path}/${grantId}`, { ...json("DELETE", { baseRevision: 1 }), headers: { "Content-Type": "text/plain" } })).status).toBe(400);
    expect((await app.request(`${path}/wrong`, json("DELETE", { baseRevision: 1 }))).status).toBe(400);
    expect((await app.request(path, json("POST", { candidateId: "x".repeat(10_000) }))).status).toBe(413);
    expect((await app.request(`${path}/${grantId}`, json("DELETE", { baseRevision: 1, value: "x".repeat(10_000) }))).status).toBe(413);
    expect(resourceGrants.list).not.toHaveBeenCalled();
    expect(resourceGrants.grant).not.toHaveBeenCalled();
    expect(resourceGrants.revoke).not.toHaveBeenCalled();
  });

  it("accepts a signed browser owner and excludes a run-scoped actor with the same user ID", async () => {
    const { resourceGrants } = harness();
    const getPrincipal = () => ({ userId: ownerId, source: "platform-verified" as const });
    const routes = createBotRoutes({ resourceGrants, getPrincipal });
    expect((await routes.request(path, json("POST", { candidateId }))).status).toBe(403);
    expect(resourceGrants.grant).not.toHaveBeenCalled();

    const browser = new Hono();
    browser.use("*", async (context, next) => { markVerifiedRuntimeBearer(context); await next(); });
    browser.route("/", routes);
    expect((await browser.request(path, json("POST", { candidateId }))).status).toBe(200);
    expect(resourceGrants.grant).toHaveBeenCalledExactlyOnceWith(ownerId, agentId, candidateId);
  });
});

const repository = { repositoryId: "328", fullName: "owner/review" };
const repo = { id: 328, full_name: repository.fullName, private: true, permissions: { pull: true } };
const connectionId = "github-developer:42";
const accountLabel = "owner-dev";
const listRepos = { service: "github", action: "list_repos", read: true, connectionId, label: accountLabel,
  params: { page: 1, per_page: 30 } };

const previewOwner = "user_preview";
const previewHandle = "pv-3612-ab123456";
const previewMachine = "36d147e1-5d19-42e8-850e-dacdbcffbb8e";
const previewIdentity = { ownerId: previewOwner, computerId: previewHandle,
  runtime: { handle: previewHandle, runtimeSlot: previewHandle, machineId: previewMachine } };
const previewProfile = JSON.stringify({ ownerId: previewOwner, handle: previewHandle, machineId: previewMachine, repository });
const previewEnv = { MATRIX_RUNTIME_SLOT: previewHandle, MATRIX_AGENT_GITHUB_REVIEW_PRIVATE_PREVIEW: previewProfile };

function configurePreviewGitHub() {
  const developer = {
    inventory: vi.fn(async () => [{ service: "github", connectionId, label: accountLabel }]),
    call: vi.fn(async (): Promise<{ data: unknown }> => ({ data: [repo] })),
  };
  return { developer, createPreviewClient: vi.fn(() => developer),
    legacyClient: { inventory: vi.fn(async () => []), call: vi.fn(async () => ({ data: [] })) } };
}

it("discovers the exact private Preview repo using only the matched owner Developer connection", async () => {
  const { createPreviewClient, legacyClient, developer } = configurePreviewGitHub();
  const access = resolveBotResourceGitHubReviewAccess({ env: previewEnv, identity: previewIdentity, createPreviewClient, legacyClient });
  expect(createPreviewClient).toHaveBeenCalledExactlyOnceWith({ ownerId: previewOwner, repository });
  const provider = createBotResourceCandidates({ ...access, runtimeOwnerId: previewOwner });
  const target = { ownerId: previewOwner, agentId: "bot_preview", chatId: "chat_preview" };
  await expect(provider.list({ ...target, ownerId: "user_other" })).resolves.toEqual([]);
  expect(developer.inventory).not.toHaveBeenCalled();
  await expect(provider.list(target)).resolves.toEqual([{ connectionId, label: repository.fullName,
    scope: { kind: "github_repository", ...repository } }]);
  expect(developer.call).toHaveBeenCalledExactlyOnceWith(previewOwner, listRepos, expect.any(AbortSignal));
  for (const result of [{ ...repo, private: false }, { ...repo, private: undefined }, { ...repo, id: 999 }, { ...repo, full_name: "owner/other" }]) {
    developer.call.mockResolvedValueOnce({ data: [result] });
    await expect(provider.list(target)).resolves.toEqual([]);
  }
  expect(legacyClient.inventory).not.toHaveBeenCalled();
  expect(legacyClient.call).not.toHaveBeenCalled();
});

it("fails closed without another transport on mismatched or incomplete Private Preview identity", () => {
  const { createPreviewClient, legacyClient } = configurePreviewGitHub();
  for (const identity of [previewIdentity, { ...previewIdentity, ownerId: "user_wrong" },
    { ...previewIdentity, computerId: "pv-3612-aaaabbbb" },
    { ...previewIdentity, runtime: undefined },
    { ...previewIdentity, runtime: { ...previewIdentity.runtime, runtimeSlot: "dev" } },
    { ...previewIdentity, runtime: { ...previewIdentity.runtime, handle: "pv-3612-aaaabbbb" } },
    { ...previewIdentity, runtime: { ...previewIdentity.runtime, machineId: "36d147e1-5d19-42e8-850e-dacdbcffbb8f" } }]) {
    const env = identity === previewIdentity ? { ...previewEnv, MATRIX_AGENT_GITHUB_REVIEW_PRIVATE_PREVIEW: "{" } : previewEnv;
    expect(resolveBotResourceGitHubReviewAccess({ env, identity, createPreviewClient, legacyClient })).toEqual({});
  }
  for (const profile of [undefined, "x".repeat(1025), JSON.stringify({ ownerId: previewOwner, machineId: "wrong", handle: previewHandle, repository }),
    JSON.stringify({ ownerId: previewOwner, machineId: previewMachine, handle: previewHandle, repository: { repositoryId: "0", fullName: repository.fullName } })]) {
    const env = { ...previewEnv, MATRIX_AGENT_GITHUB_REVIEW_PRIVATE_PREVIEW: profile };
    expect(resolveBotResourceGitHubReviewAccess({ env, identity: previewIdentity, createPreviewClient, legacyClient })).toEqual({});
  }
  expect(createPreviewClient).not.toHaveBeenCalled();
});

it("retains the existing Dev resource grant transport and ignores Preview configuration outside the matching runtime", () => {
  const { createPreviewClient, legacyClient } = configurePreviewGitHub();
  const env = { ...previewEnv, MATRIX_RUNTIME_SLOT: "dev", MATRIX_AGENT_GITHUB_REVIEW_REPOSITORY_ID: repository.repositoryId,
    MATRIX_AGENT_GITHUB_REVIEW_REPOSITORY_FULL_NAME: repository.fullName };
  const identity = { ownerId: previewOwner, computerId: "test-dev",
    runtime: { handle: "test-dev", runtimeSlot: "dev", machineId: previewMachine } };
  expect(resolveBotResourceGitHubReviewAccess({ env, identity, createPreviewClient, legacyClient }))
    .toEqual({ client: legacyClient, githubReview: repository });
  expect(resolveBotResourceGitHubReviewAccess({ env: { ...env, MATRIX_RUNTIME_SLOT: "primary" }, identity, createPreviewClient, legacyClient }))
    .toEqual({ client: legacyClient, githubReview: undefined });
  expect(createPreviewClient).not.toHaveBeenCalled();
});
