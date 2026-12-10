import { describe, expect, it, vi } from "vitest";
import {
  chatShareEligibility,
  publishStandaloneChatShare,
} from "../../packages/ui/src/collaboration/chat-share-eligibility.js";

const runtimeId = "vps:10000000-0000-4000-8000-000000000001";
const scopeId = "20000000-0000-4000-8000-000000000001";
const token = "t".repeat(64);
const preflightPath = `/api/collaboration/runtimes/${encodeURIComponent(runtimeId)}/scopes/preflight`;

function scope(revision = "3") {
  return {
    id: scopeId, ownerId: "user_owner", organizationId: "org_team", kind: "chat", resourceId: "chat_one",
    membershipMode: "direct", lifecycle: "shared", revision, authEpoch: "1", authorityGeneration: "1", role: "owner",
    capabilities: { read: true, discuss: true, manageMembers: true, requestAi: true },
  };
}

function grant(id: string, audience: unknown, preset = "viewer", state = "pending") {
  return {
    id, scopeId, organizationId: "org_team", audience, preset, state, policyVersion: "presets-v1",
    revision: "1", createdAt: "2026-12-10T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z",
  };
}

const base = { organizationId: "org_team", runtimeId, flagEnabled: true };

// ENG-767 spec 2789 §19 100.9: a standalone Chat shares only itself after the owner's preflight; a project Chat
// points to its project's access. Faults: a project Chat or a flag-off client calling the preflight, a share opened
// as ready without an eligible confirmation, a server refusal or transport error shown as ready or leaking its text.
describe("chatShareEligibility", () => {
  it("sends a project Chat to its project's access without a preflight", async () => {
    const post = vi.fn();
    await expect(chatShareEligibility({ ...base, api: { post }, chat: { id: "chat_one", projectId: "proj_matrix" } }))
      .resolves.toEqual({ mode: "project", projectId: "proj_matrix" });
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ["the flag is off for a project Chat", { flagEnabled: false }, "proj_matrix", "disabled"],
    ["the flag is off", { flagEnabled: false }, null, "disabled"],
    ["the flag is still loading", { flagEnabled: null }, null, "disabled"],
    ["no organization is selected", { organizationId: null }, null, "no_organization"],
    ["the runtime is unknown", { runtimeId: null }, null, "no_organization"],
  ] as const)("is unavailable without a network call when %s", async (_case, override, projectId, reason) => {
    const post = vi.fn();
    await expect(chatShareEligibility({ ...base, ...override, api: { post }, chat: { id: "chat_one", projectId } }))
      .resolves.toEqual({ mode: "unavailable", reason });
    expect(post).not.toHaveBeenCalled();
  });

  it("is ready only with an eligible preflight, carrying its revision and confirmation", async () => {
    const post = vi.fn(async () => ({ eligible: true, resourceRevision: "7", confirmationToken: token }));
    await expect(chatShareEligibility({ ...base, api: { post }, chat: { id: "chat_one" } })).resolves.toEqual({
      mode: "standalone", ready: true, preflight: { version: "7", confirmationToken: token },
    });
    expect(post).toHaveBeenCalledWith(preflightPath, { kind: "chat", resourceId: "chat_one", organizationId: "org_team" });
  });

  it.each([
    ["active work", { eligible: false, reason: "active_work", resourceRevision: "7" }, { mode: "standalone", ready: false, reason: "active_work" }],
    ["another organization", { eligible: false, reason: "organization_mismatch", resourceRevision: "7" }, { mode: "standalone", ready: false, reason: "unavailable" }],
    ["a project Chat the client did not know about", { eligible: false, reason: "project_access", resourceRevision: "7" }, { mode: "unavailable", reason: "project_access" }],
    ["an owner without the capability (old bundle or server flag off)", { eligible: false, reason: "unsupported", resourceRevision: "0" }, { mode: "unavailable", reason: "unsupported" }],
    ["a malformed answer", { eligible: true, resourceRevision: "7" }, { mode: "standalone", ready: false, reason: "unavailable" }],
  ])("is not ready for %s", async (_case, answer, expected) => {
    const post = vi.fn(async () => answer);
    await expect(chatShareEligibility({ ...base, api: { post }, chat: { id: "chat_one" } })).resolves.toEqual(expected);
  });

  it("is not ready with a generic reason when the preflight fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const post = vi.fn(async () => { throw new Error("Postgres said: relation chats does not exist"); });
    const result = await chatShareEligibility({ ...base, api: { post }, chat: { id: "chat_one" } });
    expect(result).toEqual({ mode: "standalone", ready: false, reason: "unavailable" });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Postgres");
    warn.mockRestore();
  });
});

// The confirm path: create the org-bound Chat scope at the confirmed revision, then one preset grant per audience.
// Faults: create without the picker's version or the preflight token, Editor mapped to the wrong preset, people
// collapsed into one grant, a stale scope revision on later grants, a retry duplicating committed grants, and a
// grant written onto a scope that is not this Chat's org-bound scope.
describe("publishStandaloneChatShare", () => {
  function api(existingGrants: unknown[] = []) {
    let revision = 3;
    const post = vi.fn(async (path: string, _body: unknown) => {
      if (path.endsWith("/scopes")) return scope(String(revision));
      revision += 1;
      return grant(`3000000${revision}-0000-4000-8000-000000000001`, { kind: "organization" });
    });
    const get = vi.fn(async (path: string) => path.endsWith("/grants") ? existingGrants : scope(String(revision)));
    return { post, get };
  }
  const selection = (role: "viewer" | "editor", audience: { kind: "organization" } | { kind: "people"; actorIds: string[] }) => ({
    organizationId: "org_team", role, audience,
    resource: { kind: "chat" as const, id: "chat_one", runtimeId, version: "7" },
  });

  it("creates the Chat scope with the confirmed version and token, then a contributor grant for Editor", async () => {
    const transport = api();
    await expect(publishStandaloneChatShare({ api: transport, confirmationToken: token, selection: selection("editor", { kind: "organization" }) }))
      .resolves.toEqual({ scopeId });
    expect(transport.post.mock.calls[0]).toEqual([`/api/collaboration/runtimes/${encodeURIComponent(runtimeId)}/scopes`, {
      kind: "chat", resourceId: "chat_one", organizationId: "org_team", clientRequestId: expect.any(String),
      expectedRevision: "7", confirmationToken: token,
    }]);
    expect(transport.post.mock.calls[1]).toEqual([`/api/collaboration/scopes/${scopeId}/grants`, {
      clientRequestId: expect.any(String), expectedRevision: "3", audience: { kind: "organization" }, preset: "contributor",
    }]);
    expect(transport.post).toHaveBeenCalledTimes(2);
  });

  it("writes one viewer grant per person, each at the scope's current revision", async () => {
    const transport = api();
    await publishStandaloneChatShare({ api: transport, confirmationToken: token, selection: selection("viewer", { kind: "people", actorIds: ["user_ana", "user_bo"] }) });
    const grants = transport.post.mock.calls.slice(1).map(([, body]) => body);
    expect(grants).toEqual([
      { clientRequestId: expect.any(String), expectedRevision: "3", audience: { kind: "member", actorId: "user_ana" }, preset: "viewer" },
      { clientRequestId: expect.any(String), expectedRevision: "4", audience: { kind: "member", actorId: "user_bo" }, preset: "viewer" },
    ]);
  });

  it("skips an audience that already holds a live grant, so a retry after a partial failure adds only the rest", async () => {
    const transport = api([grant("30000000-0000-4000-8000-000000000009", { kind: "member", actorId: "user_ana" })]);
    await publishStandaloneChatShare({ api: transport, confirmationToken: token, selection: selection("viewer", { kind: "people", actorIds: ["user_ana", "user_bo"] }) });
    const audiences = transport.post.mock.calls.slice(1).map(([, body]) => (body as { audience: unknown }).audience);
    expect(audiences).toEqual([{ kind: "member", actorId: "user_bo" }]);
  });

  it("refuses to grant on a scope that is not this Chat's org-bound scope", async () => {
    const transport = api();
    transport.post.mockImplementationOnce(async () => ({ ...scope(), resourceId: "chat_other" }));
    await expect(publishStandaloneChatShare({ api: transport, confirmationToken: token, selection: selection("viewer", { kind: "organization" }) }))
      .rejects.toThrow();
    expect(transport.post).toHaveBeenCalledTimes(1);
  });

  it("stops at the create refusal and writes no grant", async () => {
    const transport = api();
    transport.post.mockImplementationOnce(async () => { throw new Error("CollaborationUnavailable"); });
    await expect(publishStandaloneChatShare({ api: transport, confirmationToken: token, selection: selection("viewer", { kind: "organization" }) }))
      .rejects.toThrow();
    expect(transport.post).toHaveBeenCalledTimes(1);
  });
});
