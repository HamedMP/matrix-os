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
  it("retains an uncommitted grant through a revoke outage even when no connection is listed", async () => {
    const { db } = await createTestPlatformDb();
    try {
      const owner = "11111111-1111-4111-8111-111111111111";
      await sql`INSERT INTO users (id,clerk_id,handle,display_name,email,container_id)
        VALUES (${owner},'user_linear','linear','Owner','owner@example.test','linear')`.execute(db.executor);
      await sql`CREATE TABLE IF NOT EXISTS connected_services (
        id UUID PRIMARY KEY,user_id UUID,service TEXT NOT NULL,pipedream_account_id TEXT,status TEXT)`.execute(db.executor);
      // The two production entry points share the same Postgres database and use different schema types.
      const store = createGoogleWorkspaceStore(db.executor as unknown as Parameters<typeof createGoogleWorkspaceStore>[0]);
      await store.migrate();
      const origin = "https://matrix.example.test";
      const fetcher = vi.fn<typeof fetch>();
      const provider = { oauth: createLinearOAuth({ clientId: "fixture-client", clientSecret: "fixture-secret",
        redirectUri: origin + LINEAR_CALLBACK_PATH, fetcher }), action: createLinearAction({ fetcher }) };
      const runtime = createGoogleWorkspaceRuntime({ store, browserOrigin: origin, linearEncryptionKey: Buffer.alloc(32, 25),
        providers: { linear: provider }, isEnabled: async () => true });
      const remove = (configured: boolean) => createAccountDeletionAdapters({ db, clerkSecretKey: "key", r2PrefixRoot: "sync",
        googleWorkspace: configured ? runtime : undefined }).integrations({ clerkUserId: "user_linear", appleTokens: [] });
      const state = new URL(await runtime.start(owner, "linear")).searchParams.get("state")!;
      const { proof } = await runtime.authorize(owner, state, "linear");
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
