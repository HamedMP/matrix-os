import { sql } from "kysely";
import { describe, expect, it, vi } from "vitest";
import { LINEAR_CALLBACK_PATH } from "@matrix-os/contracts";
import { createTestPlatformDb, destroyTestPlatformDb } from "./native-platform-db-test-helper.js";
import { createAccountDeletionAdapters } from "../../packages/platform/src/account-deletion/adapters.js";
import { createGoogleWorkspaceRuntime } from "../../packages/gateway/src/integrations/google-workspace/runtime.js";
import { createGoogleWorkspaceStore } from "../../packages/gateway/src/integrations/google-workspace/store.js";
import { createLinearOAuth } from "../../packages/gateway/src/integrations/linear/oauth.js";
import { createLinearAction } from "../../packages/gateway/src/integrations/linear/transport.js";

describe("Linear grant cleanup before Matrix account deletion", () => {
  async function setup(db: Awaited<ReturnType<typeof createTestPlatformDb>>["db"]) {
    const owner = "11111111-1111-4111-8111-111111111111";
    await sql`INSERT INTO users (id,clerk_id,handle,display_name,email,container_id)
      VALUES (${owner},'user_linear','linear','Owner','owner@example.test','linear')`.execute(db.executor);
    await sql`CREATE TABLE IF NOT EXISTS connected_services (
      id UUID PRIMARY KEY,user_id UUID,service TEXT NOT NULL,pipedream_account_id TEXT,status TEXT,
      account_label TEXT,account_email TEXT,scopes TEXT[],connected_at TIMESTAMPTZ,last_used_at TIMESTAMPTZ)`.execute(db.executor);
    // The two production entry points share the same Postgres database and use different schema types.
    const store = createGoogleWorkspaceStore(db.executor as unknown as Parameters<typeof createGoogleWorkspaceStore>[0]);
    await store.migrate();
    const origin = "https://matrix.example.test";
    const fetcher = vi.fn<typeof fetch>();
    const provider = { oauth: createLinearOAuth({ clientId: "fixture-client", clientSecret: "fixture-secret",
      redirectUri: origin + LINEAR_CALLBACK_PATH, fetcher }), action: createLinearAction({ fetcher }) };
    const makeRuntime = (enabled = true) => createGoogleWorkspaceRuntime({ store, browserOrigin: origin, linearEncryptionKey: Buffer.alloc(32, 25),
      providers: { linear: provider }, isEnabled: async () => enabled });
    const runtime = makeRuntime();
    const remove = (configured: boolean, cleanup = runtime) => createAccountDeletionAdapters({ db, clerkSecretKey: "key", r2PrefixRoot: "sync",
      googleWorkspace: configured ? cleanup : undefined }).integrations({ clerkUserId: "user_linear", appleTokens: [] });
    const state = new URL(await runtime.start(owner, "linear")).searchParams.get("state")!;
    const { proof } = await runtime.authorize(owner, state, "linear");
    return { owner, store, makeRuntime, runtime, fetcher, remove, state, proof };
  }

  it.each(["recoverable", "no read scope", "expired", "legacy"] as const)("deletes an account after a lost rotation (%s) when disabled", async mode => {
    const { db } = await createTestPlatformDb();
    try {
      const { owner, store, makeRuntime, runtime, fetcher, remove, state, proof } = await setup(db);
      const pair = (token: string) => Response.json({ access_token: "access-" + token, refresh_token: token,
        expires_in: 86400, token_type: "Bearer", scope: mode === "no read scope" && token === "replacement" ? "" : "read write" });
      fetcher.mockResolvedValueOnce(pair("original")).mockResolvedValueOnce(Response.json({
        data: { viewer: { id: "viewer", email: "work@example.test" }, organization: { id: "workspace" } },
      }));
      const saved = (await runtime.complete(state, proof, "code", undefined, "linear"))!.connection;
      fetcher.mockRejectedValueOnce(new DOMException("Connection lost", "TimeoutError"))
        .mockResolvedValueOnce(new Response(null, { status: 504 }));
      await expect(runtime.refresh(owner, "linear", saved.id)).rejects.toThrow();
      if (mode === "recoverable") {
        const deadline = async () => (await sql<{ cutoff: string }>`SELECT linear_rotation_until::text AS cutoff
          FROM matrix_google_workspace_credentials WHERE connection_id=${saved.id}`.execute(db.executor)).rows[0]!.cutoff;
        const original = await deadline();
        expect(original).toBeTruthy();
        fetcher.mockResolvedValueOnce(new Response(null, { status: 429 }));
        await expect(makeRuntime().refresh(owner, "linear", saved.id)).rejects.toThrow();
        expect(await deadline()).toBe(original);
      } else if (mode === "legacy") {
        // A prior writer crashed after dispatch. The old lease must not reset the grace period on upgrade.
        await sql`ALTER TABLE matrix_google_workspace_credentials DROP COLUMN linear_rotation_until`.execute(db.executor);
        await sql`UPDATE matrix_google_workspace_credentials SET refresh_lease_until=clock_timestamp()-interval '31 minutes'
          WHERE connection_id=${saved.id}`.execute(db.executor);
      } else if (mode === "expired") {
        await sql`UPDATE matrix_google_workspace_credentials SET linear_rotation_until=clock_timestamp()-interval '1 second'
          WHERE connection_id=${saved.id}`.execute(db.executor);
      }
      await store.migrate();
      const seen: string[] = [];
      fetcher.mockImplementation(async (url, init) => {
        const form = new URLSearchParams(String(init?.body));
        if (String(url).endsWith("/oauth/token")) {
          seen.push("recover " + form.get("refresh_token"));
          return pair("replacement");
        }
        seen.push("revoke " + form.get("token"));
        return new Response(null, { status: 200 });
      });
      await remove(true, makeRuntime(false));
      expect(seen).toEqual(mode === "recoverable" || mode === "no read scope"
        ? ["recover original", "revoke replacement"] : ["revoke original"]);
      expect(await store.getGrant(owner, "linear", saved.id)).toBeNull();
    } finally {
      await destroyTestPlatformDb(db);
    }
  });

  it("retains an uncommitted grant through a revoke outage even when no connection is listed", async () => {
    const { db } = await createTestPlatformDb();
    try {
      const { owner, runtime, fetcher, remove, state, proof } = await setup(db);
      const pending = Promise.withResolvers<Response>();
      const entered = Promise.withResolvers<void>();
      fetcher.mockImplementationOnce(async () => { entered.resolve(); return pending.promise; });
      fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
      fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
      const attempt = runtime.complete(state, proof, "code", undefined, "linear");
      await entered.promise;
      try {
        await expect(remove(true)).rejects.toThrow();
      } finally {
        pending.resolve(Response.json({ access_token: "access", refresh_token: "pending-refresh",
          expires_in: 86400, token_type: "Bearer", scope: "read write" }));
        await expect(attempt).rejects.toThrow();
      }
      await expect(remove(false)).rejects.toThrow();
      const remaining = () => sql`SELECT 1 FROM matrix_linear_exchange_leases WHERE user_id=${owner}`.execute(db.executor);
      expect((await remaining()).rows).toHaveLength(1);
      fetcher.mockResolvedValueOnce(new Response(null, { status: 200 }));
      await remove(true);
      expect(fetcher.mock.lastCall?.[0]).toBe("https://api.linear.app/oauth/revoke");
      expect(new URLSearchParams(String(fetcher.mock.lastCall?.[1]?.body)).get("token")).toBe("pending-refresh");
      expect((await remaining()).rows).toHaveLength(0);
      await remove(false);
    } finally {
      await destroyTestPlatformDb(db);
    }
  });
});
