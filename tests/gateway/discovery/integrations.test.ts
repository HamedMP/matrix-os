import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft, DiscoveryIntegrationsSchema } from "../../../packages/contracts/src/discovery/index.js";
import type { DiscoveryIntegrationsPort, DiscoverySsoPort } from "../../../packages/gateway/src/discovery/integrations-status.js";
import { createPlatformPublicLinks, type DiscoveryPublicLinksPort } from "../../../packages/gateway/src/discovery/public-links.js";
import { startDiscovery, type DiscoveryRuntime, type StartDiscoveryOptions } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

describe("integrations and SSO status (B3, R38)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;

  async function boot(extra: Partial<StartDiscoveryOptions> = {}) {
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0, ...extra });
    app = new Hono().route("/api/discovery", runtime.routes);
  }
  beforeEach(async () => { handle = await createTestDb(); });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });

  const call = (path: string, init: Parameters<typeof req>[1] = {}) => app.request(req(`/api/discovery${path}`, init));
  const status = async () => DiscoveryIntegrationsSchema.parse(await (await call("/integrations")).json());

  it("shows every connector as missing with a Connect link, hides Slack, and reports SSO as unknown when nothing is wired", async () => {
    await boot();
    expect(await status()).toEqual({
      connectors: [
        { id: "gmail", purpose: "Send invites and reminders", status: "missing", connectHref: "/settings/integrations" },
        { id: "drive", purpose: "Save reports and exports", status: "missing", connectHref: "/settings/integrations" },
        { id: "hubspot", purpose: "Read how sales work moves", status: "missing", connectHref: "/settings/integrations" },
        { id: "erp", purpose: "Import event logs", status: "missing", connectHref: "/settings/integrations" },
      ],
      sso: { status: "unknown", requireForStaff: false, managedIn: "team_settings" },
      outsideRespondents: { emailCodes: true, alwaysRequired: true },
      voice: { label: "Matrix voice", persona: null },
      settingsRevision: 1,
    });
    expect((await call("/integrations", { actor: "member" })).status).toBe(403);
    expect((await call("/integrations", { actor: "none" })).status).toBe(401);
  });

  it("reports connected connectors, shows the Slack row only while Slack is available, and passes SSO through", async () => {
    let slack = true;
    const integrations: DiscoveryIntegrationsPort = { connected: async () => ["gmail", "slack", "erp", "something_else"] };
    const sso: DiscoverySsoPort = { status: async () => ({ enabled: true, requireForStaff: true }) };
    await boot({ integrations, sso, slackAvailable: () => slack });
    const on = await status();
    expect(on.connectors.map((row) => [row.id, row.status])).toEqual([["gmail", "connected"], ["slack", "connected"], ["drive", "missing"], ["hubspot", "missing"], ["erp", "connected"]]);
    expect(on.connectors.find((row) => row.id === "slack")).toEqual({ id: "slack", purpose: "Post when an interview is done or an idea is new", status: "connected" });
    expect(on.sso).toEqual({ status: "on", requireForStaff: true, managedIn: "team_settings" });
    slack = false;
    expect((await status()).connectors.map((row) => row.id)).toEqual(["gmail", "drive", "hubspot", "erp"]);
  });

  it("falls back to missing and unknown when a status source fails, without leaking the failure", async () => {
    const warned: string[] = [];
    await boot({
      integrations: { connected: async () => { throw new Error("vendor-x exploded at /opt/secret"); } },
      sso: { status: async () => { throw new Error("idp-y down"); } },
      slackAvailable: () => { throw new Error("flag store down"); },
      warn: (event) => { warned.push(event); },
    });
    const res = await call("/integrations");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/vendor-x|idp-y|secret|flag store/);
    const body = DiscoveryIntegrationsSchema.parse(JSON.parse(text));
    expect(body.connectors.every((row) => row.status === "missing")).toBe(true);
    expect(body.connectors.map((row) => row.id)).not.toContain("slack");
    expect(body.sso.status).toBe("unknown");
    expect(warned.sort()).toEqual(["discovery_integrations_status_failed", "discovery_slack_status_failed", "discovery_sso_status_failed"]);
  });

  it("keeps SSO read-only and names no voice vendor", async () => {
    await boot({ sso: { status: async () => ({ enabled: false, requireForStaff: false }) }, personas: async () => ["Juniper", "Sage"] });
    expect((await status()).sso).toEqual({ status: "off", requireForStaff: false, managedIn: "team_settings" });
    for (const method of ["PUT", "POST", "PATCH", "DELETE"]) expect((await call("/integrations/sso", { method, body: { requireForStaff: true } })).status).toBe(404);
    expect((await call("/integrations/settings", { method: "PATCH", body: { baseRevision: 1, requireSsoForStaff: true } })).status).toBe(400);
    const saved = await call("/integrations/settings", { method: "PATCH", body: { baseRevision: 1, voicePersona: "Sage" } });
    expect(saved.status).toBe(200);
    expect(DiscoveryIntegrationsSchema.parse(await saved.json()).voice).toEqual({ label: "Matrix voice", persona: "Sage" });
    expect(Object.keys((await status()).voice).sort()).toEqual(["label", "persona"]);
    expect((await call("/integrations/settings", { method: "PATCH", body: { baseRevision: 2, voicePersona: "Nobody" } })).status).toBe(400);
  });

  it("saves the email-code toggle with a revision check and leaves other settings alone", async () => {
    await boot();
    expect((await call("/integrations/settings", { method: "PATCH", actor: "member", body: { baseRevision: 1, emailCodesForOutsiders: false } })).status).toBe(403);
    expect((await call("/integrations/settings", { method: "PATCH", body: { baseRevision: 1 } })).status).toBe(400);
    const off = await call("/integrations/settings", { method: "PATCH", body: { baseRevision: 1, emailCodesForOutsiders: false } });
    expect(off.status).toBe(200);
    expect(DiscoveryIntegrationsSchema.parse(await off.json())).toMatchObject({ outsideRespondents: { emailCodes: false, alwaysRequired: true }, settingsRevision: 2 });
    const stale = await call("/integrations/settings", { method: "PATCH", body: { baseRevision: 1, emailCodesForOutsiders: true } });
    expect(stale.status).toBe(409);
    expect((await stale.json()).current).toMatchObject({ outsideRespondents: { emailCodes: false }, settingsRevision: 2 });
    const privacy = await (await call("/privacy")).json();
    expect(privacy.settings).toMatchObject({ revision: 2, emailCodesForOutsiders: false, hideNamesByDefault: true, retention: { audioDays: 30, screenshotDays: 90 } });
  });

  it("creates public links with the verification the setting asks for, and sends the platform only what it accepts", async () => {
    const created: unknown[] = [];
    const links: DiscoveryPublicLinksPort = {
      create: async (input) => { created.push(input); return { slug: "abcdefghijklmnopqrstuvwxyz", expiresAt: "2026-12-22T09:00:00.000Z" }; },
      list: async () => [],
      setStatus: async () => undefined,
    };
    await boot({ links });
    const pid = (await runtime.programmes!.create("owner_1", { title: "P", teams: ["Ops"], weeks: 2 })).programme.id;
    const draft = { ...defaultInterviewDraft(["Ops"]), title: "T", goals: ["g"], audience: { teams: ["Ops"], publicLink: true }, topics: [{ id: "a", title: "A", required: true, questions: [] }] };
    const iid = (await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", draft)).id, 1)).id;
    const link = () => call(`/programmes/${pid}/interviews/${iid}/links`, { method: "POST", body: {} });
    expect((await link()).status).toBe(201);
    await call("/integrations/settings", { method: "PATCH", body: { baseRevision: 1, emailCodesForOutsiders: false } });
    expect((await link()).status).toBe(201);
    expect(created).toEqual([
      { programmeId: pid, interviewId: iid, expiresInDays: 14, verification: "email_code" },
      { programmeId: pid, interviewId: iid, expiresInDays: 14, verification: "none" },
    ]);

    let sent: unknown = null;
    const port = createPlatformPublicLinks({ platformUrl: "https://platform.test", token: "tok", handle: "acme", fetch: (async (_url: URL, init: RequestInit) => { sent = JSON.parse(String(init.body)); return new Response(JSON.stringify({ slug: "abcdefghijklmnopqrstuvwxyz", expiresAt: "2026-12-22T09:00:00.000Z" }), { status: 201 }); }) as never });
    await port.create({ programmeId: pid, interviewId: iid, expiresInDays: 14, verification: "none" });
    expect(sent).toEqual({ programmeId: pid, interviewId: iid, expiresInDays: 14 });
  });
});
