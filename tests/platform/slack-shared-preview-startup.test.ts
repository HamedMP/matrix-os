import { matchesSharedSlackHome } from "../../packages/platform/src/slack/shared-preview.js";
import type { UserMachineRecord } from "../../packages/platform/src/db.js";

import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { describe, expect, it } from "vitest";
import { bootstrapPlatformSlack } from "../../packages/platform/src/slack-startup.js";

const origin = "https://pr-3613---matrix-platform-preview-fixture-ey.a.run.app";
const a = { actorId: "user_alpha", slackUserId: "U123", handle: "pv-2275-12345678", machineId: "aaaaaaaa-1234-4123-8123-123456789abc" };
const b = { actorId: "user_beta", slackUserId: "U456", handle: "pv-2275-01234567", machineId: "bbbbbbbb-1234-4123-8123-123456789abc" };
const profile = { ownerId: a.actorId, organizationId: "org_fixture", internalOrganizationId: "org_internal", teamId: "T123", channelIds: ["C123","C456"], members: [a,b] };
const env = {
  PLATFORM_PREVIEW: "true", SLACK_PREVIEW_RUNTIME_HANDLE: "pr-3613", MATRIX_INTERNAL_CLERK_ORG_ID: profile.internalOrganizationId,
  SLACK_APP_ID: "A123", SLACK_CLIENT_ID: "123.456", SLACK_CLIENT_SECRET: "c".repeat(32), SLACK_SIGNING_SECRET: "s".repeat(32),
  SLACK_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 42).toString("base64"), SLACK_PUBLIC_BASE_URL: origin,
  SLACK_PREVIEW_SHARED_WORKSPACE: JSON.stringify(profile),
};
describe("shared Slack Preview startup", () => {
  it("binds Slack to the exact tagged callback and keeps admin and employee actions separate", async () => {
    const instance = await KyselyPGlite.create();
    const kysely = new Kysely({ dialect: instance.dialect });
    let actor = a.actorId;
    let internalMember = true;
    const base = { db: { kysely } as never, platformSecret: "platform-fixture", platformJwtSecret: "jwt-fixture", startCleanup: false,
      clerkAuth: { extractToken: () => "fixture", verify: async () => ({ authenticated: true, userId: actor }) } as never,
      collaboration: { organizations: { projection: { reconcile: async () => ({verified:true}), isCurrentMember: async ({organizationId}: {organizationId:string}) =>
        organizationId === profile.organizationId || (organizationId === profile.internalOrganizationId && internalMember) },
        repository: { getMembership: async () => ({ state: "active", role: "org:admin" }) } } } as never };
    const app = await bootstrapPlatformSlack({ ...base, env });
    try {
      const start = (host = origin) => app.routes.request(host + "/api/slack/install", { method: "POST",
        headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ organizationId: profile.organizationId }) });
      expect((await start("https://other.example")).status).toBe(403);
      expect((await app.routes.request(origin+"/slack/install")).headers.get("Location")).toBe("https://app.matrix-os.com/vm/"+a.handle+"/slack/install");
      expect((await app.routes.request("https://other.example/slack/install")).status).toBe(403);
      for (const path of ["/api/slack/install","/api/slack/oauth/complete","/api/slack/link/complete"]) {
        const preflight = await app.routes.request(origin+path, {method:"OPTIONS",headers:{origin:"https://app.matrix-os.com",
          "access-control-request-method":"POST","access-control-request-headers":"authorization,content-type"}});
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get("access-control-allow-origin")).toBe("https://app.matrix-os.com");
      }
      const response = await start();
      expect(response.status).toBe(200);
      const consent = new URL((await response.json()).url);
      expect(consent.searchParams.get("team")).toBe(profile.teamId);
      expect(consent.searchParams.get("redirect_uri")).toBe(origin + "/api/slack/oauth/callback");
      expect(consent.searchParams.get("scope")?.split(",").sort()).toEqual(["chat:write","groups:history","groups:read","im:history"]);
      internalMember = false;
      expect((await start()).status).toBe(403);
      internalMember = true;
      actor = b.actorId;
      expect((await start()).status).toBe(403);
    } finally { await app.close(); await kysely.destroy(); }
  });
  it("fails closed instead of falling back to unrestricted installation on unsafe configurations", async () => {
    const instance = await KyselyPGlite.create();
    const kysely = new Kysely({ dialect: instance.dialect });
    try {
      for (const change of [
        { PLATFORM_PREVIEW: undefined, SLACK_PREVIEW_RUNTIME_HANDLE: undefined },
        { SLACK_PUBLIC_BASE_URL: origin.replace("3613","3482") }, { MATRIX_INTERNAL_CLERK_ORG_ID: "org_other" },
        { SLACK_PREVIEW_PRIVATE_CHANNEL: "{}" }, { SLACK_PREVIEW_THREAD_CONTEXT_GRANT: "{}" },
        ...[{...b,handle:"primary"},{...b,handle:a.handle},{...b,slackUserId:a.slackUserId},{...b,actorId:a.actorId},{...b,machineId:a.machineId}]
          .map(member => ({ SLACK_PREVIEW_SHARED_WORKSPACE: JSON.stringify({...profile,members:[a,member]}) })),
      ]) {
        const app = await bootstrapPlatformSlack({ env: { ...env,...change }, db: { kysely } as never,
          platformSecret: "fixture", platformJwtSecret: "fixture", startCleanup:false,
          clerkAuth: {} as never, collaboration: { organizations:{} } as never });
        try { expect((await app.routes.request(origin + "/slack/link")).status).toBe(503); }
        finally { await app.close(); }
      }
    } finally { await kysely.destroy(); }
  });
});

it("keeps one employee's home private even after replacement, expiry, suspension or access changes", () => {
  const home = { handle:a.handle, machineId:a.machineId, clerkUserId:a.actorId, runtimeSlot:a.handle, publicIPv4:"192.0.2.1",
    activationState:"authorized", status:"running", deletedAt:null, provisioningClass:"private-preview", accessClerkUserIds:[],
    provisionedAt:new Date().toISOString() } as unknown as UserMachineRecord;
  expect(matchesSharedSlackHome(home, a)).toBe(true);
  expect(matchesSharedSlackHome(home, b)).toBe(false);
  for (const change of [{machineId:b.machineId},{clerkUserId:b.actorId},{status:"suspended"},{activationState:"awaiting_billing"},
    {accessClerkUserIds:[b.actorId]},{provisionedAt:"2020-01-01T00:00:00Z"},{runtimeSlot:"primary"},{provisioningClass:"customer"}] as const) {
    expect(matchesSharedSlackHome({...home,...change} as UserMachineRecord, a)).toBe(false);
  }
});
