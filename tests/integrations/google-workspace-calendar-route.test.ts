import { nativeMobileTargetPolicy } from "@matrix-os/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { GOOGLE_CALENDAR_SCOPES } from "../../packages/gateway/src/integrations/google-workspace/calendar.js";
import { GOOGLE_WORKSPACE_CALLBACK } from "../../packages/gateway/src/integrations/google-workspace/oauth.js";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const clientId = "123-calendar.apps.googleusercontent.com";
const post = (body: Record<string, unknown>) => ({ method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify(body) });

afterEach(() => vi.unstubAllGlobals());

it("uses an installed Calendar grant through consent and the selected-account route while legacy Calendar remains connected", async () => {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_calendar", handle: "calendar", displayName: "Calendar owner",
    email: "owner@example.test", containerId: "container_calendar" })).id;
  const otherOwner = (await db.createUser({ clerkId: "user_other", handle: "other", displayName: "Other owner",
    email: "other@example.test", containerId: "container_other" })).id;
  const legacy = await db.connectService({ userId: owner, service: "google_calendar", pipedreamAccountId: "fixture_legacy_calendar",
    accountLabel: "Work", accountEmail: "old-calendar@example.test", scopes: [] });
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  let enabled = false;
  let retired = false;
  let activeOwner = owner;
  const configured = await createConfiguredGoogleWorkspace({ db, googleDrive: { calendarClientId: clientId,
    calendarClientSecret: "calendar-fixture-secret", redirectUri: origin + GOOGLE_WORKSPACE_CALLBACK,
    encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    isEnabled: async (uid, service) => enabled && uid === owner && service === "google_calendar",
    isLegacyRetired: async (uid, service) => retired && uid === owner && service === "google_calendar",
    admit: async (_uid, work) => work() });
  try {
    const app = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => activeOwner, googleWorkspace: configured.runtime });
    const redirectUri = nativeMobileTargetPolicy().integrationRedirectUri;
    const start = () => app.request("/connect", post({ service: "google_calendar", label: "Work", redirectUri }));
    expect((await start()).status).toBe(503);
    enabled = true;
    const response = await start();
    expect(response.status).toBe(200);
    const launch = new URL((await response.json()).url);
    const authorize = launch.pathname.slice("/api/integrations".length) + launch.search;
    const browser = await app.request(authorize);
    expect(browser.status).toBe(302);
    const google = new URL(browser.headers.get("location")!);
    expect(google.searchParams.get("client_id")).toBe(clientId);
    expect(google.searchParams.get("scope")?.split(" ")).toEqual(["openid", "email", ...GOOGLE_CALENDAR_SCOPES]);

    fetcher.mockResolvedValueOnce(Response.json({ access_token: "fixture-calendar-access", refresh_token: "fixture-calendar-refresh",
      expires_in: 3600, token_type: "Bearer", scope: `openid email ${GOOGLE_CALENDAR_SCOPES.join(" ")}` }));
    fetcher.mockResolvedValueOnce(Response.json({ sub: "provider-calendar-owner", email: "calendar@example.test", email_verified: true }));
    const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
    const callback = await app.request(`/google-workspace/oauth/callback${launch.search}&code=calendar-fixture-code`, { headers: { cookie } });
    expect(callback.headers.get("location")).toBe(redirectUri);
    const direct = (await db.listConnectedServices(owner)).find(connection => connection.id !== legacy.id)!;
    expect(direct).toMatchObject({ account_label: "Work", account_email: "calendar@example.test", service: "google_calendar" });

    const read = (connectionId?: string) => app.request("/read-call", post({ service: "google_calendar", action: "list_events",
      label: "Work", connectionId, params: { calendarId: "primary", pageToken: "page+2" } }));
    expect((await read()).status).toBe(409);
    activeOwner = otherOwner;
    expect((await read(direct.id)).ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);

    activeOwner = owner;
    fetcher.mockResolvedValueOnce(Response.json({ items: [{ id: "calendar-test-event" }], nextPageToken: "page+3" }));
    expect(await (await read(direct.id)).json()).toMatchObject({ data: { items: [{ id: "calendar-test-event" }], nextPageToken: "page+3" } });
    const [target, init] = fetcher.mock.calls[2]!;
    expect(new URL(String(target)).searchParams.get("pageToken")).toBe("page+2");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-calendar-access");

    const write = { service: "google_calendar", action: "update_event_details", label: "Work", connectionId: direct.id,
      params: { eventId: "calendar-test-event", summary: "Updated test event", sendUpdates: "none", etag: '"fixture-version"' } };
    expect((await app.request("/read-call", post(write))).status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(3);
    fetcher.mockResolvedValueOnce(Response.json({ id: "calendar-test-event", summary: "Updated test event" }));
    expect(await (await app.request("/call", post(write))).json()).toMatchObject({ data: { summary: "Updated test event" } });
    const [writeTarget, writeInit] = fetcher.mock.calls[3]!;
    expect(writeInit?.method).toBe("PATCH");
    expect(new Headers(writeInit?.headers).get("if-match")).toBe('"fixture-version"');
    expect(new URL(String(writeTarget)).searchParams.get("sendUpdates")).toBe("none");

    retired = true;
    const retiredRead = await read(legacy.id);
    expect(retiredRead.status).toBe(409);
    expect(await retiredRead.json()).toEqual({ error: "Reconnect this account in Matrix to continue." });
    expect(fetcher).toHaveBeenCalledTimes(4);
    // A gate only changes availability. It cannot transfer this label to the other Google account.
    fetcher.mockImplementation(async () => Response.json({ items: [] }));
    const labelOnly = async () => {
      const patch = await app.request("/call", post({ ...write, connectionId: undefined }));
      const list = await read();
      expect([patch.status, list.status]).toEqual([409, 409]);
      for (const response of [patch, list]) {
        expect(await response.json()).toEqual({ error: "Integration account label is ambiguous" });
      }
    };
    await labelOnly();
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect((await app.request("/call", post(write))).status).toBe(200);
    expect((await read(direct.id)).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(6);
    enabled = false;
    await labelOnly();
    expect(fetcher).toHaveBeenCalledTimes(6);
    enabled = true;
    await db.updateAccountLabel(legacy.id, "Original");
    expect(await (await read()).json()).toMatchObject({ data: { items: [] } });
    expect((await app.request("/call", post({ ...write, connectionId: undefined }))).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(8);
    expect((await db.getConnectedService(legacy.id))?.status).toBe("active");
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();
  } finally {
    await configured.close();
  }
});
