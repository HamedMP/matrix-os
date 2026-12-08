import { createAppCapabilityClient, APP_CAPABILITY_ERROR_KEY } from "@matrix-os/contracts";
import { describe, expect, it, vi } from "vitest";
import { listMailAccounts } from "../../../../home/apps/_shared/office-accounts/accounts";
import { createGmailProvider } from "../../../../home/apps/_shared/office-accounts/mail/gmail-provider";
import type { ServiceBridge } from "../../../../home/apps/_shared/office-accounts/mail/bridge";
import { createAppCapabilityRoutes } from "../../../../packages/gateway/src/app-capabilities/routes";
import { createBotIntegrationClient, createPlatformIntegrationTransport } from "../../../../packages/gateway/src/bots/integration-client";
import { createGoogleCollectionAdmission } from "../../../../packages/gateway/src/google-data/runtime/collection-admission";
import { createNativeGmailClient } from "../../../../packages/gateway/src/integrations/native-gmail/client";
import type { PipedreamConnectClient } from "../../../../packages/gateway/src/integrations/pipedream";
import { createIntegrationRoutes } from "../../../../packages/gateway/src/integrations/routes";
import type { PlatformDb } from "../../../../packages/gateway/src/platform-db";

const owner = "mail-fixture-owner";
const machineToken = "synthetic-mail-machine-token";
const uid = "11111111-1111-4111-8111-111111111111";
const connectionId = "22222222-2222-4222-8222-222222222222";

describe("Mail native Gmail admission", () => {
  it("fails closed before provider egress when the real app capability path has no processing claim", async () => {
    const fetchGmail = vi.fn<typeof fetch>();
    const pipedream = createNativeGmailClient({ legacy: {} as PipedreamConnectClient, oauth: { token: async () => "synthetic-google" }, fetcher: fetchGmail });
    const rows = [{ id: connectionId, user_id: uid, service: "gmail", status: "active", account_label: "owner@example.com",
      account_email: "owner@example.com", scopes: [], connected_at: new Date(0), last_used_at: null,
      pipedream_account_id: `gmail_${connectionId}` }];
    const db = { listConnectedServices: async () => rows, getUserById: async () => ({ id: uid, pipedream_external_id: owner }),
      touchServiceUsage: async () => undefined };
    const repository = { snapshot: vi.fn() };
    const admission = createGoogleCollectionAdmission({
      repository, authority: { assertAuthorized: vi.fn(), revalidate: vi.fn() }, ledger: { consume: vi.fn() },
      resolveRuntime: async () => ({ ownerId: owner, machineToken }), ownsGmailAccount: async () => true,
    });
    const admitted = vi.fn(async (context, connection, path) => admission.admit({
      context, ownerId: owner, googleAccountId: connection.id, path, body: await context.req.text(),
    }));
    const platform = createIntegrationRoutes({ db: db as unknown as PlatformDb, pipedream, webhookSecret: "synthetic",
      resolveUserId: async () => uid, googleCollection: { admit: admitted } });
    const transport = createPlatformIntegrationTransport({ baseUrl: "https://platform.invalid", machineToken,
      fetchImpl: (url, init) => Promise.resolve(platform.request(new URL(String(url)).pathname, init)),
    });
    const routes = createAppCapabilityRoutes({ homePath: new URL("../../../../home", import.meta.url).pathname,
      ownerIds: [owner], resolveOwner: () => owner, aiAllowed: async () => false, integrations: createBotIntegrationClient(transport),
    });
    const bridge = createAppCapabilityClient(async input => {
      const response = await routes.request("/", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ app: "mail", input }),
      });
      return response.ok ? response.json() : { [APP_CAPABILITY_ERROR_KEY]: response.status };
    }) as ServiceBridge;
    const [account] = await listMailAccounts(bridge);
    expect(account?.address).toBe("owner@example.com");
    const provider = createGmailProvider({ account, label: account.label, bridge });
    await expect(provider.listThreads({ folderId: "INBOX" })).rejects.toMatchObject({ code: "failed" });
    expect(admitted).toHaveBeenCalledOnce();
    expect(repository.snapshot).not.toHaveBeenCalled();
    expect(fetchGmail).not.toHaveBeenCalled();
  });
});
