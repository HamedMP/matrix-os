import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountPoolSchema, MEMBER_LIMIT_PREFERENCE, MID_TASK_SWITCH_PREFERENCE, RUN_POLICY_MEDIA_TYPE } from "@matrix-os/contracts/ai-accounts";
import { AccountPoolRepository } from "../../../packages/gateway/src/ai-accounts/repository.js";
import { createAccountPoolRoutes, poolCandidatesFromAccounts } from "../../../packages/gateway/src/ai-accounts/pool-routes.js";

// Spec 2792 LC-18 (E2), against real SQL (PGlite). User outcome: the owner
// keeps an ordered list of accounts per harness and a policy for limits; two
// devices never silently overwrite each other. Faults caught: a stale write
// accepted, more than 8 members per harness or 16 overall, a personal
// subscription offered as an automatic target, DELETE without a body limit,
// another user editing the pool.
let db: Kysely<any>;
let repository: AccountPoolRepository;

beforeEach(async () => {
  const pglite = await KyselyPGlite.create();
  db = new Kysely<any>({ dialect: pglite.dialect });
  repository = new AccountPoolRepository(db);
  await repository.bootstrap();
});
afterEach(async () => { await db.destroy(); });

function app(owner = "user_owner", interactive = true) {
  const root = new Hono();
  root.route("/", createAccountPoolRoutes({
    repository: async () => repository, runtimeOwnerId: "user_owner", getOwnerId: () => owner, isInteractiveOwner: () => interactive, env: { MATRIX_FLAGS: "all" },
  }));
  return root;
}
const member = (accountRef: string, kind = "api_key", provider = "anthropic") => ({ accountRef, label: accountRef, provider, kind, enabled: true });
const put = (root: Hono, body: unknown) => root.request("/api/ai/accounts/pool", {
  method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

describe("account pool", () => {
  it("preserves each harness's resume and spending choices across older writers and revision conflicts", async () => {
    const root = app();
    const read = async (harness: string) => (await root.request(`/api/ai/accounts/pool?harness=${harness}`, {
      headers: { accept: "application/vnd.matrix.account-pool-policy.v2+json" },
    })).json();
    const defaults = { offerResumeOnAnotherAccount: true, askBeforePayAsYouGo: true };
    expect(await read("codex")).toMatchObject({ ...defaults, onLimit: "ask" });
    const legacy = { harness: "codex", onLimit: "switch", members: [], autoContinue: true };
    const prefs = { offerResumeOnAnotherAccount: false, askBeforePayAsYouGo: false };
    expect((await put(root, { ...legacy, ...prefs, baseRevision: 0 })).status).toBe(200);
    expect((await put(root, { ...legacy, baseRevision: 1 })).status).toBe(200);
    expect((await put(root, { ...legacy, ...defaults, baseRevision: 1 })).status).toBe(409);
    expect(await read("codex")).toMatchObject({ ...prefs, revision: 2 });
    expect(await read("claude")).toMatchObject(defaults);
    expect(await (await root.request("/api/ai/accounts/pool?harness=codex")).json()).not.toHaveProperty("offerResumeOnAnotherAccount");
  });
  it("accepts new mid-task consent only from the interactive owner and negotiates it with modern clients", async () => {
    const update = { harness: "claude", onLimit: "handoff", autoContinue: false, members: [], baseRevision: 0, midTaskAutoSwitch: true };
    expect((await put(app("user_owner", false), update)).status).toBe(403);
    const root = app();
    expect((await put(root, update)).status).toBe(200);
    const url = "/api/ai/accounts/pool?harness=claude";
    const original = await root.request(url, { headers: { accept: RUN_POLICY_MEDIA_TYPE, prefer: MEMBER_LIMIT_PREFERENCE } });
    expect(await original.json()).not.toHaveProperty("midTaskAutoSwitch");
    const modern = await root.request(url, { headers: { accept: RUN_POLICY_MEDIA_TYPE,
      prefer: `${MEMBER_LIMIT_PREFERENCE}, ${MID_TASK_SWITCH_PREFERENCE}` } });
    expect(await modern.json()).toMatchObject({ onLimit: "handoff", midTaskAutoSwitch: true, revision: 1 });
  });

  it("saves an ordered list and policy, and marks a personal subscription manual only", async () => {
    const root = app();
    const res = await put(root, {
      harness: "claude", onLimit: "switch", autoContinue: true, baseRevision: 0,
      members: [member("team-1", "team_seat"), member("max-personal", "personal_subscription"), member("key-1")],
    });
    expect(res.status).toBe(200);
    const pool = AccountPoolSchema.parse(await res.json());
    expect(pool.revision).toBe(1);
    expect(pool.members.map((row) => [row.accountRef, row.position, row.autoSwitchTarget])).toEqual([
      ["team-1", 0, true], ["max-personal", 1, false], ["key-1", 2, true],
    ]);
    const choices = await (await root.request("/api/ai/accounts/pool/choices?harness=claude")).json();
    expect(choices.choices).toHaveLength(3);
  });

  it("refuses a write with a stale revision, including two first writes", async () => {
    const root = app();
    const base = { harness: "codex", onLimit: "ask", autoContinue: false, members: [member("a")] };
    expect((await put(root, { ...base, baseRevision: 0 })).status).toBe(200);
    expect((await put(root, { ...base, baseRevision: 0 })).status).toBe(409);
    expect((await put(root, { ...base, baseRevision: 1, members: [member("b"), member("a")] })).status).toBe(200);
    const stale = await put(root, { ...base, baseRevision: 1 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "revision_conflict" });
    expect((await repository.get("codex")).members.map((row) => row.accountRef)).toEqual(["b", "a"]);
  });

  it("caps 8 members per harness and 16 overall", async () => {
    const root = app();
    const nine = Array.from({ length: 9 }, (_, index) => member(`k${index}`));
    expect((await put(root, { harness: "claude", onLimit: "ask", autoContinue: false, baseRevision: 0, members: nine })).status).toBe(400);
    for (const harness of ["claude", "codex"]) {
      const eight = Array.from({ length: 8 }, (_, index) => member(`${harness}${index}`));
      expect((await put(root, { harness, onLimit: "ask", autoContinue: false, baseRevision: 0, members: eight })).status).toBe(200);
    }
    const full = await put(root, { harness: "pi", onLimit: "ask", autoContinue: false, baseRevision: 0, members: [member("one-more")] });
    expect(full.status).toBe(409);
    expect((await repository.get("pi")).revision).toBe(0);
  });

  it("removes a member, renumbers the rest and bumps the revision; DELETE has a body limit", async () => {
    const root = app();
    const pool = await (await put(root, { harness: "claude", onLimit: "ask", autoContinue: false, baseRevision: 0, members: [member("a"), member("b"), member("c")] })).json();
    const middle = pool.members[1].id as string;
    expect((await root.request(`/api/ai/accounts/pool/${middle}`, { method: "DELETE" })).status).toBe(200);
    const after = await repository.get("claude");
    expect(after.members.map((row) => [row.accountRef, row.position])).toEqual([["a", 0], ["c", 1]]);
    expect(after.revision).toBe(2);
    expect((await root.request(`/api/ai/accounts/pool/${middle}`, { method: "DELETE" })).status).toBe(404);
    const big = await root.request(`/api/ai/accounts/pool/${after.members[0]!.id}`, {
      method: "DELETE", headers: { "content-type": "text/plain", "content-length": "20000" }, body: "x".repeat(20_000),
    });
    expect(big.status).toBe(413);
  });

  it("is owner only and validates input", async () => {
    expect((await app("user_other").request("/api/ai/accounts/pool?harness=claude")).status).toBe(403);
    expect((await app().request("/api/ai/accounts/pool?harness=gpt")).status).toBe(400);
    expect((await app().request("/api/ai/accounts/pool/not-a-uuid", { method: "DELETE" })).status).toBe(400);
  });

  it("offers ready Provider V3 accounts for the harness plus Matrix AI credit", () => {
    const candidates = poolCandidatesFromAccounts([
      { id: "acc_1", vendor: "anthropic", authMethod: "oauth_pkce", accountLabel: "Ava · Max", state: "ready" },
      { id: "acc_2", vendor: "anthropic", authMethod: "api_key", accountLabel: null, state: "ready" },
      { id: "acc_3", vendor: "openai", authMethod: "oauth_pkce", accountLabel: "ChatGPT", state: "ready" },
      { id: "acc_4", vendor: "anthropic", authMethod: null, accountLabel: null, state: "setup_required" },
    ], "claude");
    expect(candidates.map((row) => [row.accountRef, row.kind])).toEqual([
      ["acc_1", "personal_subscription"], ["acc_2", "api_key"], ["matrix-ai-credit", "matrix_credit"],
    ]);
  });
});
