import {
  createIntegrationConnectUrl,
  deleteIntegrationConnection,
  fetchAvailableIntegrations,
  fetchGmailConnectionOptions,
  fetchConnectedIntegrations,
  refreshIntegrationConnection,
  syncIntegrationConnections,
} from "@/lib/requests/integrations";

describe("integration requests", () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it("loads the available service catalog from the selected computer", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue([
        {
          id: "github",
          name: "GitHub",
          category: "developer",
          icon: "github",
          logoUrl: "https://pipedream.com/github.png",
          actions: {},
        },
      ]),
    } as unknown as Response);

    await expect(fetchAvailableIntegrations(
      "clerk-token",
      "https://app.matrix-os.com/vm/solar-vale?runtime=preview-1",
    )).resolves.toEqual([
      expect.objectContaining({ id: "github", name: "GitHub", category: "developer" }),
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/solar-vale/api/integrations/available?runtime=preview-1",
      expect.objectContaining({ headers: { Authorization: "Bearer clerk-token" } }),
    );
  });

  it("loads connected integration accounts from the selected computer", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue([
        {
          id: "8c463220-041b-4e5e-a86c-075b07a3ff3a",
          service: "github",
          account_label: "Work",
          account_email: "dev@example.com",
          scopes: [],
          status: "active",
          connected_at: "2026-08-31T10:00:00.000Z",
          last_used_at: null,
        },
      ]),
    } as unknown as Response);

    await expect(fetchConnectedIntegrations(
      "clerk-token",
      "https://app.matrix-os.com/vm/solar-vale?runtime=preview-1",
    )).resolves.toEqual([
      expect.objectContaining({ service: "github", accountLabel: "Work", status: "active" }),
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/solar-vale/api/integrations?runtime=preview-1",
      expect.objectContaining({ headers: { Authorization: "Bearer clerk-token" } }),
    );
  });

  it.each(["matrix", "pipedream"])("preserves the server's %s method on account load and sync", async method => {
    const connection = { id: "8c463220-041b-4e5e-a86c-075b07a3ff3a", service: "gmail", account_label: "Same",
      account_email: "same@example.test", status: "active", connected_at: "2026-10-25T00:00:00Z", connection_method: method };
    jest.spyOn(global, "fetch").mockResolvedValueOnce({ ok: true, json: async () => [connection] } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ synced: 0, services: [connection] }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => [connection] } as Response);
    expect(await fetchConnectedIntegrations("clerk-token", "https://app.matrix-os.com/vm/solar-vale"))
      .toEqual([expect.objectContaining({ connectionMethod: method })]);
    await expect(syncIntegrationConnections("clerk-token", "https://app.matrix-os.com/vm/solar-vale")).resolves.toBeUndefined();
    expect(await fetchConnectedIntegrations("clerk-token", "https://app.matrix-os.com/vm/solar-vale"))
      .toEqual([expect.objectContaining({ connectionMethod: method })]);
  });

  it("refreshes a connected account token through the canonical endpoint", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        id: "8c463220-041b-4e5e-a86c-075b07a3ff3a",
        service: "github",
        status: "active",
      }),
    } as unknown as Response);

    await expect(refreshIntegrationConnection(
      "clerk-token",
      "https://app.matrix-os.com/vm/solar-vale?runtime=preview-1",
      "8c463220-041b-4e5e-a86c-075b07a3ff3a",
    )).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/solar-vale/api/integrations/8c463220-041b-4e5e-a86c-075b07a3ff3a/refresh?runtime=preview-1",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("deletes a connected account through the canonical endpoint", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({ ok: true }),
    } as unknown as Response);

    await expect(deleteIntegrationConnection(
      "clerk-token",
      "https://app.matrix-os.com/vm/solar-vale?runtime=preview-1",
      "8c463220-041b-4e5e-a86c-075b07a3ff3a",
    )).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/solar-vale/api/integrations/8c463220-041b-4e5e-a86c-075b07a3ff3a?runtime=preview-1",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("creates a Pipedream connect URL with the mobile return route", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        url: "https://pipedream.com/connect/project?token=connect-token&app=github",
        service: "github",
      }),
    } as unknown as Response);

    await expect(createIntegrationConnectUrl(
      "clerk-token",
      "https://app.matrix-os.com/vm/solar-vale?runtime=preview-1",
      "github",
    )).resolves.toBe("https://pipedream.com/connect/project?token=connect-token&app=github");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/solar-vale/api/integrations/connect?runtime=preview-1",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ service: "github", redirectUri: "matrixos://integrations" }),
      }),
    );
  });
  it("opens the exact trusted Matrix Gmail consent launcher", async () => {
    const url = `https://app.matrix-os.com/auth/gmail?state=${'a'.repeat(43)}`;
    jest.spyOn(global, "fetch").mockResolvedValue({ ok: true, json: async () => ({ url, service: "gmail" }) } as Response);
    await expect(createIntegrationConnectUrl("clerk-token", "https://app.matrix-os.com/vm/solar-vale", "gmail")).resolves.toBe(url);
  });
  it.each([["google_calendar", "google-workspace"], ["google_drive", "google-workspace"], ["linear", "linear"], ["slack", "slack"]])(
    "opens the trusted Matrix consent launcher for %s", async (service, family) => {
      const url = `https://app.matrix-os.com/api/integrations/${family}/oauth/authorize?state=${"a".repeat(43)}`;
      jest.spyOn(global, "fetch").mockResolvedValue({ ok: true, json: async () => ({ url, service }) } as Response);
      await expect(createIntegrationConnectUrl("clerk-token", "https://app.matrix-os.com/vm/solar-vale", service)).resolves.toBe(url);
  });
  it.each([
    ["https://app.matrix-os.com.evil.example", "google_calendar", "google_calendar", ""],
    ["https://app.matrix-os.com", "google_drive", "google_calendar", ""],
    ["https://app.matrix-os.com", "gmail", "gmail", ""],
    ["https://app.matrix-os.com", "google_calendar", "google_calendar", "&redirect=https://evil.example"],
  ])("rejects a Workspace launcher outside the requested service or origin", async (origin, requested, service, suffix) => {
    const url = `${origin}/api/integrations/google-workspace/oauth/authorize?state=${"a".repeat(43)}${suffix}`;
    jest.spyOn(global, "fetch").mockResolvedValue({ ok: true, json: async () => ({ url, service }) } as Response);
    await expect(createIntegrationConnectUrl("clerk-token", "https://app.matrix-os.com/vm/solar-vale", requested))
      .rejects.toThrow("Could not start connection");
  });
  it.each([
    ["https://pipedream.com", "linear"], ["https://app.matrix-os.com.evil.example", "linear"],
    ["https://pipedream.com", "slack"], ["https://app.matrix-os.com.evil.example", "slack"],
  ])("rejects a launcher on %s for %s", async (origin, service) => {
    const url = `${origin}/api/integrations/${service}/oauth/authorize?state=${"a".repeat(43)}`;
    jest.spyOn(global, "fetch").mockResolvedValue({ ok: true, json: async () => ({ url, service }) } as Response);
    await expect(createIntegrationConnectUrl("clerk-token", "https://app.matrix-os.com/vm/solar-vale", service))
      .rejects.toThrow("Could not start connection");
  });
  it.each([
    `https://evil.example/auth/gmail?state=${'a'.repeat(43)}`,
    `https://app.matrix-os.com.evil.example/auth/gmail?state=${'a'.repeat(43)}`,
    `https://app.matrix-os.com/wrong?state=${'a'.repeat(43)}`,
    `https://app.matrix-os.com/auth/gmail?state=${'a'.repeat(43)}&redirect=https://evil.example`,
    `https://app.matrix-os.com/auth/gmail?state=${'a'.repeat(43)}&state=${'b'.repeat(43)}`,
    `https://secret@app.matrix-os.com/auth/gmail?state=${'a'.repeat(43)}`,
    `https://app.matrix-os.com:444/auth/gmail?state=${'a'.repeat(43)}`,
    `http://app.matrix-os.com/auth/gmail?state=${'a'.repeat(43)}`,
    "https://app.matrix-os.com/auth/gmail?state=bad",
  ])("rejects an untrusted Matrix consent URL %s", async url => {
    jest.spyOn(global, "fetch").mockResolvedValue({ ok: true, json: async () => ({ url, service: "gmail" }) } as Response);
    await expect(createIntegrationConnectUrl("clerk-token", "https://app.matrix-os.com/vm/solar-vale", "gmail")).rejects.toThrow("Could not start connection");
  });

  it.each([
    ["posthog_oauth", "https://oauth.posthog.com/oauth/authorize/?state=example", true],
    ["posthog_oauth", "https://app.matrix-os.com/api/integrations/posthog/oauth/authorize?state=s2.iv.tag.message", true],
    ["posthog_oauth", "https://app.matrix-os.com.evil.example/api/integrations/posthog/oauth/authorize?state=s2.iv.tag.message", false],
    ["posthog_oauth", "https://app.matrix-os.com/api/integrations/posthog/oauth/authorize?state=s2.iv.tag.message&target=https://evil.example", false],
    ["posthog_oauth", "https://app.matrix-os.com/api/integrations/posthog/oauth/authorize?state=bad", false],
    ["posthog_oauth", "https://oauth.posthog.com.example.net/oauth/authorize/", false],
    ["posthog_oauth", "https://oauth.posthog.com/another-path", false],
    ["github", "https://oauth.posthog.com/oauth/authorize/", false],
    ["figma", "https://www.figma.com/oauth?state=example", true],
    ["figma", "https://www.figma.com.example.net/oauth", false],
    ["figma", "https://www.figma.com/another-path", false],
  ])("checks the managed consent target for %s at %s", async (service, url, accepted) => {
    jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({ url, service }),
    } as unknown as Response);
    const request = createIntegrationConnectUrl("clerk-token", "https://app.matrix-os.com/vm/solar-vale", service);
    if (accepted) await expect(request).resolves.toBe(url);
    else await expect(request).rejects.toThrow("Could not start connection. Try again.");
  });

  it("refreshes the PostHog sign-in through the selected computer's direct inventory", async () => {
    const request = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true, json: jest.fn().mockResolvedValue({ synced: 0, services: [] }),
    } as unknown as Response);
    await syncIntegrationConnections("clerk-token", "https://app.matrix-os.com/vm/test?runtime=preview-1", "posthog_oauth");
    expect(request).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/test/api/integrations/sync?runtime=preview-1&service=posthog_oauth",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("syncs Pipedream accounts after the app returns", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({ synced: 1, services: [] }),
    } as unknown as Response);

    await expect(syncIntegrationConnections(
      "clerk-token",
      "https://app.matrix-os.com/vm/solar-vale?runtime=preview-1",
    )).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/solar-vale/api/integrations/sync?runtime=preview-1",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("Gmail pilot connection methods", () => {
  beforeEach(() => jest.restoreAllMocks());
  afterEach(() => jest.restoreAllMocks());
  it.each(["matrix", "pipedream"] as const)("preserves explicit %s choice, label and native return URI", async connectionMethod => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({ ok: true, json: async () => ({ url: "https://pipedream.com/connect/test", service: "gmail" }) } as Response);
    await createIntegrationConnectUrl("token", "https://app.matrix-os.com/vm/test?runtime=preview-1", "gmail", { connectionMethod, label: "Work" });
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toEqual({ service: "gmail", connectionMethod, label: "Work", redirectUri: "matrixos://integrations" });
  });
});

describe("Gmail capability discovery", () => {
  beforeEach(() => jest.restoreAllMocks());
  afterEach(() => jest.restoreAllMocks());
  it("authenticates discovery on the selected runtime", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({ ok: true, status: 200, json: async () => ({ methods: ["matrix", "pipedream"], defaultMethod: "matrix" }) } as Response);
    await expect(fetchGmailConnectionOptions("token", "https://app.matrix-os.com/vm/test?runtime=preview-1")).resolves.toEqual({ methods: ["matrix", "pipedream"], defaultMethod: "matrix" });
    expect(fetchMock).toHaveBeenCalledWith("https://app.matrix-os.com/vm/test/api/integrations/gmail/connection-options?runtime=preview-1", expect.objectContaining({ headers: { Authorization: "Bearer token" } }));
  });
  it("treats only a missing endpoint as Pipedream-only", async () => {
    jest.spyOn(global, "fetch").mockResolvedValueOnce({ ok: false, status: 404 } as Response).mockResolvedValueOnce({ ok: false, status: 500 } as Response);
    await expect(fetchGmailConnectionOptions("token", "https://app.matrix-os.com")).resolves.toEqual({ methods: ["pipedream"], defaultMethod: "pipedream" });
    await expect(fetchGmailConnectionOptions("token", "https://app.matrix-os.com")).rejects.toThrow("Could not load Gmail connection options. Try again.");
  });
});

describe('Gmail receipt metadata', () => {
  it('keeps the receipt ID separate from the consent URL', async () => {
    const attemptId = '123e4567-e89b-42d3-a456-426614174000';
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ url: 'https://pipedream.com/connect', service: 'gmail', attemptId }) } as Response);
    const onAttempt = jest.fn();
    await expect(createIntegrationConnectUrl('token', 'https://app.matrix-os.com/vm/test', 'gmail', { connectionMethod: 'pipedream', onAttempt })).resolves.toBe('https://pipedream.com/connect');
    expect(onAttempt).toHaveBeenCalledWith(attemptId);
  });
});
