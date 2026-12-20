import { describe, it, expect, vi, beforeEach } from "vitest";

// vi.mock is hoisted above all imports by vitest's transformer, so any
// `const` declared at module scope won't exist when the factory runs and
// the mock silently falls through to the real @pipedream/sdk (which then
// 401s against the real API using test credentials). vi.hoisted() is the
// canonical way to create shared fn references that survive hoisting.
const {
  mockTokensCreate,
  mockAccountsDelete,
  mockProxyPost,
  mockProxyGet,
  mockRunAction,
  mockPipedreamConstructors,
  mockRawAccessToken,
} = vi.hoisted(() => ({
  mockTokensCreate: vi.fn(),
  mockAccountsDelete: vi.fn(),
  mockProxyPost: vi.fn(),
  mockProxyGet: vi.fn(),
  mockRunAction: vi.fn(),
  mockPipedreamConstructors: vi.fn(),
  mockRawAccessToken: vi.fn().mockResolvedValue("access-token"),
}));

vi.mock("@pipedream/sdk", () => {
  return {
    PipedreamClient: class MockPipedreamClient {
      constructor(options: unknown) {
        mockPipedreamConstructors(options);
      }

      get rawAccessToken() { return mockRawAccessToken(); }
      tokens = { create: mockTokensCreate };
      accounts = { delete: mockAccountsDelete };
      proxy = { get: mockProxyGet, post: mockProxyPost, put: mockProxyPost, patch: mockProxyPost, delete: mockProxyPost };
      actions = { run: mockRunAction };
    },
  };
});

import {
  createPipedreamClient,
  type PipedreamConfig,
} from "../../packages/gateway/src/integrations/pipedream.js";

const TEST_CONFIG: PipedreamConfig = {
  clientId: "test-client-id",
  clientSecret: "test-client-secret",
  projectId: "test-project-id",
};

describe("Pipedream Connect SDK Wrapper", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(["proxyGet", "proxyPost", "proxyPut", "proxyPatch", "proxyDelete", "callAction"] as const)("disables hidden billable retries and bounds %s", async (method) => {
    mockProxyGet.mockResolvedValue({ ok: true }); mockProxyPost.mockResolvedValue({ ok: true });
    const client = await createPipedreamClient(TEST_CONFIG);
    await client[method]({ externalUserId: "owner", accountId: "apn_test", url: "https://example.com/read", body: {} });
    const mock = method === "proxyGet" ? mockProxyGet : mockProxyPost;
    expect(mock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ maxRetries: 0, abortSignal: expect.any(AbortSignal) }));
  });
  it.each(["proxyGet", "proxyPost", "proxyPut", "proxyPatch", "proxyDelete", "callAction"] as const)(
    "never bills native Gmail accounts through legacy %s while direct Gmail is disabled", async (method) => {
      const client = await createPipedreamClient(TEST_CONFIG);
      await expect(client[method]({ externalUserId: "owner", accountId: "gmail_123e4567-e89b-12d3-a456-426614174000",
        url: "https://gmail.googleapis.com/gmail/v1/users/me/messages", body: {} })).rejects.toThrow("Integration unavailable");
      expect(mockProxyGet).not.toHaveBeenCalled();
      expect(mockProxyPost).not.toHaveBeenCalled();
      expect(mockRawAccessToken).not.toHaveBeenCalled();
    });

  it.each(["matrix_google_workspace_", "matrix_linear_", "matrix_slack_", "matrix_github_", "matrix_discord_"])(
    "rejects %s references at the paid SDK boundary, including actions and revocation", async prefix => {
      const client = await createPipedreamClient(TEST_CONFIG);
      const accountId = prefix + "123e4567-e89b-12d3-a456-426614174000";
      await expect(client.proxyGet({ externalUserId: "owner", accountId, url: "https://example.com/read" }))
        .rejects.toThrow("Integration unavailable");
      await expect(client.runAction({ externalUserId: "owner", componentKey: "test-read",
        configuredProps: { app: { authProvisionId: accountId } } })).rejects.toThrow("Integration unavailable");
      await expect(client.revokeAccount(accountId)).rejects.toThrow("Integration unavailable");
      expect(mockProxyGet).not.toHaveBeenCalled();
      expect(mockRunAction).not.toHaveBeenCalled();
      expect(mockAccountsDelete).not.toHaveBeenCalled();
      expect(mockRawAccessToken).not.toHaveBeenCalled();
    },
  );

  it("never sends native account revocation to Pipedream", async () => {
    const client = await createPipedreamClient(TEST_CONFIG);
    await expect(client.revokeAccount("gmail_123e4567-e89b-12d3-a456-426614174000")).rejects.toThrow("Integration unavailable");
    expect(mockAccountsDelete).not.toHaveBeenCalled();
    expect(mockRawAccessToken).not.toHaveBeenCalled();
  });

  it.each(["boundedGmailGet", "boundedGmailLabels"] as const)("rejects native %s before token access or any request", async (method) => {
    const client = await createPipedreamClient(TEST_CONFIG);
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    try {
      await expect(client[method]!({ externalUserId: "owner", accountId: "gmail_123e4567-e89b-12d3-a456-426614174000",
        kind: method === "boundedGmailGet" ? "profile" : "labels" })).rejects.toThrow("Integration unavailable");
      expect(mockRawAccessToken).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(["boundedFinanceAction", "boundedManagedAction"] as const)("rejects native IDs at the newer %s seam before token access", async method => {
    const client = await createPipedreamClient(TEST_CONFIG);
    await expect(client[method]!({ externalUserId: "owner", accountId: "gmail_bad-marker" }))
      .rejects.toThrow("Integration unavailable");
    expect(mockRawAccessToken).not.toHaveBeenCalled();
  });

  it("keeps bounded Gmail reads available for valid legacy accounts", async () => {
    const client = await createPipedreamClient(TEST_CONFIG);
    const fetcher = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ emailAddress: "legacy@example.test" }), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    try {
      expect(await client.boundedGmailGet!({ externalUserId: "owner", accountId: "apn_legacy", kind: "profile" }))
        .toEqual({ emailAddress: "legacy@example.test" });
      expect(mockRawAccessToken).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledOnce();
      expect(new URL(fetcher.mock.calls[0][0]).searchParams.get("account_id")).toBe("apn_legacy");
    } finally { vi.unstubAllGlobals(); }
  });

  it("blocks malformed native markers before the paid fallback and account-shaped Drive seam", async () => {
    const client = await createPipedreamClient(TEST_CONFIG);
    await expect(client.proxyGet({ externalUserId: "owner", accountId: "gmail_bad-marker", url: "https://example.com/read" }))
      .rejects.toThrow("Integration unavailable");
    await expect(client.readDriveFile!({ externalUserId: "owner", accountId: "gmail_123e4567-e89b-12d3-a456-426614174000", fileId: "file_1" }))
      .rejects.toThrow("Integration unavailable");
    expect(mockProxyGet).not.toHaveBeenCalled();
    expect(mockRawAccessToken).not.toHaveBeenCalled();
  });

  it("does not send a native configured auth provision to a billable component action", async () => {
    const client = await createPipedreamClient(TEST_CONFIG);
    await expect(client.runAction({ externalUserId: "owner", componentKey: "gmail-read",
      configuredProps: { gmail: { authProvisionId: "gmail_123e4567-e89b-12d3-a456-426614174000" } } })).rejects.toThrow("Integration unavailable");
    await expect(client.runAction({ externalUserId: "owner", componentKey: "gmail-read",
      configuredProps: { authProvisionId: "gmail_123e4567-e89b-12d3-a456-426614174000" } })).rejects.toThrow("Integration unavailable");
    expect(mockRunAction).not.toHaveBeenCalled();
    expect(mockRawAccessToken).not.toHaveBeenCalled();
  });

  it("does not automatically repeat a component execution", async () => {
    mockRunAction.mockResolvedValue({ ret: {} });
    const client = await createPipedreamClient(TEST_CONFIG);
    await client.runAction({ externalUserId: "owner", componentKey: "app-action", configuredProps: {} });
    expect(mockRunAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ maxRetries: 0, abortSignal: expect.any(AbortSignal) }));
  });
  it("shares only concurrent identical proxy reads and keeps account/parameter identity", async () => {
    let release!: (value: unknown) => void;
    mockProxyGet.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const client = await createPipedreamClient(TEST_CONFIG);
    const opts = { externalUserId: "owner", accountId: "apn_test", url: "https://example.com/read" };
    const first = client.proxyGet(opts); const second = client.proxyGet(opts);
    await vi.waitFor(() => expect(mockProxyGet).toHaveBeenCalledOnce());
    release({ fresh: true }); await Promise.all([first, second]);
    mockProxyGet.mockResolvedValue({ fresh: true });
    await client.proxyGet(opts);
    await client.proxyGet({ ...opts, externalUserId: "other" });
    await client.proxyGet({ ...opts, accountId: "apn_other" });
    await client.proxyGet({ ...opts, params: { page: "2" } });
    expect(mockProxyGet).toHaveBeenCalledTimes(5);
  });

  it("passes projectEnvironment to the Pipedream SDK", async () => {
    await createPipedreamClient({
      clientId: "test-client-id",
      clientSecret: "test-client-secret",
      projectId: "test-project-id",
      environment: "production",
    });

    expect(mockPipedreamConstructors).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: "test-client-id",
        clientSecret: "test-client-secret",
        projectId: "test-project-id",
        projectEnvironment: "production",
      }),
    );
  });

  it("normalizes development project environment", async () => {
    await createPipedreamClient({
      clientId: "test-client-id",
      clientSecret: "test-client-secret",
      projectId: "test-project-id",
      environment: " DEVELOPMENT ",
    });

    expect(mockPipedreamConstructors).toHaveBeenCalledWith(
      expect.objectContaining({
        projectEnvironment: "development",
      }),
    );
  });

  it("defaults missing project environment to production", async () => {
    await createPipedreamClient({
      clientId: "test-client-id",
      clientSecret: "test-client-secret",
      projectId: "test-project-id",
    });

    expect(mockPipedreamConstructors).toHaveBeenCalledWith(
      expect.objectContaining({
        projectEnvironment: "production",
      }),
    );
  });

  it("defaults blank project environment to production", async () => {
    await createPipedreamClient({
      clientId: "test-client-id",
      clientSecret: "test-client-secret",
      projectId: "test-project-id",
      environment: "   ",
    });

    expect(mockPipedreamConstructors).toHaveBeenCalledWith(
      expect.objectContaining({
        projectEnvironment: "production",
      }),
    );
  });

  it("rejects unsupported Pipedream project environments", async () => {
    await expect(
      createPipedreamClient({
        clientId: "test-client-id",
        clientSecret: "test-client-secret",
        projectId: "test-project-id",
        environment: "staging",
      }),
    ).rejects.toThrow("Invalid Pipedream project environment");
  });

  it("creates a connect token for a user", async () => {
    mockTokensCreate.mockResolvedValueOnce({
      token: "ctok_abc123",
      expiresAt: new Date("2026-04-06T00:00:00Z"),
      connectLinkUrl: "https://pipedream.com/connect/test-project-id?token=ctok_abc123",
    });

    const client = await createPipedreamClient(TEST_CONFIG);
    const result = await client.createConnectToken("user-42");

    expect(result.token).toBe("ctok_abc123");
    expect(result.expiresAt).toBe("2026-04-06T00:00:00.000Z");
    expect(result.connectLinkUrl).toContain("pipedream.com/connect");
    expect(mockTokensCreate).toHaveBeenCalledOnce();
    expect(mockTokensCreate).toHaveBeenCalledWith(
      { externalUserId: "user-42" },
      expect.objectContaining({ timeoutInSeconds: 10 }),
    );
  });

  it("creates a connect token that returns native mobile users to integrations", async () => {
    mockTokensCreate.mockResolvedValueOnce({
      token: "ctok_mobile",
      expiresAt: new Date("2026-04-06T00:00:00Z"),
      connectLinkUrl: "https://pipedream.com/connect/test-project-id?token=ctok_mobile",
    });

    const client = await createPipedreamClient(TEST_CONFIG);
    await client.createConnectToken("user-42", {
      successRedirectUri: "matrixos://integrations",
      errorRedirectUri: "matrixos://integrations",
    });

    expect(mockTokensCreate).toHaveBeenCalledWith(
      {
        externalUserId: "user-42",
        successRedirectUri: "matrixos://integrations",
        errorRedirectUri: "matrixos://integrations",
      },
      expect.objectContaining({ timeoutInSeconds: 10 }),
    );
  });

  it("gets the OAuth URL for a service", async () => {
    const client = await createPipedreamClient(TEST_CONFIG);
    const url = client.getOAuthUrl("https://pipedream.com/connect/proj_abc?token=ctok_abc123", "gmail");

    expect(url).toContain("pipedream.com");
    expect(url).toContain("gmail");
    expect(url).toContain("ctok_abc123");
  });

  it("calls a service action via proxy", async () => {
    mockProxyPost.mockResolvedValueOnce({ success: true, data: { id: "msg-1" } });

    const client = await createPipedreamClient(TEST_CONFIG);
    const result = await client.callAction({
      externalUserId: "user-42",
      accountId: "acct_abc",
      url: "https://api.example.com/send",
      body: { to: "test@example.com", subject: "Hello" },
    });

    expect(result).toEqual({ success: true, data: { id: "msg-1" } });
    expect(mockProxyPost).toHaveBeenCalledOnce();
    expect(mockProxyPost).toHaveBeenCalledWith(
      expect.objectContaining({
        externalUserId: "user-42",
        accountId: "acct_abc",
        url: "https://api.example.com/send",
        body: { to: "test@example.com", subject: "Hello" },
      }),
      expect.objectContaining({ timeoutInSeconds: 10 }),
    );
  });

  it("revokes an account", async () => {
    mockAccountsDelete.mockResolvedValueOnce(undefined);

    const client = await createPipedreamClient(TEST_CONFIG);
    await client.revokeAccount("acct_abc");

    expect(mockAccountsDelete).toHaveBeenCalledOnce();
    expect(mockAccountsDelete).toHaveBeenCalledWith(
      "acct_abc",
      expect.objectContaining({ timeoutInSeconds: 10 }),
    );
  });

  it('forwards an explicit server-selected receipt scope without changing legacy defaults', async () => {
    mockTokensCreate.mockResolvedValue({ token: 'ctok_synthetic', expiresAt: '2026-10-21T12:10:00Z', connectLinkUrl: 'https://pipedream.com/connect/synthetic' });
    const client = await createPipedreamClient(TEST_CONFIG);
    await client.createConnectToken('owner', { scope: 'connect:accounts:read connect:accounts:write', expiresIn: 600 });
    expect(mockTokensCreate).toHaveBeenCalledWith({ externalUserId: 'owner', scope: 'connect:accounts:read connect:accounts:write', expiresIn: 600 }, expect.anything());
    mockTokensCreate.mockClear();
    await client.createConnectToken('owner');
    expect(mockTokensCreate.mock.calls[0]![0]).toEqual({ externalUserId: 'owner' });
  });

  it("propagates SDK errors from createConnectToken", async () => {
    mockTokensCreate.mockRejectedValueOnce(new Error("SDK auth failed"));

    const client = await createPipedreamClient(TEST_CONFIG);
    await expect(client.createConnectToken("user-42")).rejects.toThrow("SDK auth failed");
  });

  it("propagates SDK errors from callAction", async () => {
    mockProxyPost.mockRejectedValueOnce(new Error("Rate limited"));

    const client = await createPipedreamClient(TEST_CONFIG);
    await expect(
      client.callAction({
        externalUserId: "user-42",
        accountId: "acct_abc",
        url: "https://api.example.com/send",
        body: {},
      }),
    ).rejects.toThrow("Rate limited");
  });
});
