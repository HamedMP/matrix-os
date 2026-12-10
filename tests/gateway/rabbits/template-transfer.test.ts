import { describe, expect, it } from "vitest";
import { RabbitProfileSchema, RabbitTemplateLinkSchema, RabbitTemplateV1Schema } from "../../../packages/contracts/src/rabbits/index.js";
import { exportRabbitTemplate, parseRabbitTemplateFile, rabbitTemplateDraftPayload, verifyRabbitTemplateVersion } from "../../../packages/gateway/src/rabbits/template-transfer.js";

const at = "2026-12-10T20:00:00.000Z";
const homePath = "/home/matrix";
const profile = RabbitProfileSchema.parse({
  rabbitId: "bot_0123456789abcdef", handle: "pixel", name: "Pixel", career: "Engineer", scope: "personal", isMatrixRabbit: false,
  workIdentity: { email: "pixel@example.com", slack: "@pixel" },
  look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" },
  status: { state: "idle", asOf: at }, home: { computerId: "build-server", label: "Build server", kind: "ssh", dedicated: true },
  today: { kind: "unknown" }, revision: 3, createdAt: at, updatedAt: at,
  pronouns: null, purpose: "Read /home/matrix/private and use API_KEY=fixture-credential to check CI from PIXEL@example.com.",
  aspirations: ["Keep CI green"], traitChips: ["Tidy"], sliders: { careful_bold: 50, concise_thorough: 50, asks_does: 50, formal_casual: 50 },
  autonomy: "full", actionOverrides: { merge_pr: { rule: "ask" }, push_code: { rule: "allow" }, "edit_path:private/**": { rule: "deny" } },
  pausedUntil: null,
});

describe("portable RabbitTemplateV1 (34.8)", () => {
  it("exports character preferences and inactive trigger definitions without carrying workspace authority", () => {
    const exported = exportRabbitTemplate(profile, [{ kind: "schedule", name: "Daily check", schedule: { kind: "cron", expr: "0 9 * * *", tz: "Europe/Berlin" } }], homePath);
    expect(RabbitTemplateV1Schema.parse(exported.template)).toEqual(exported.template);
    expect(exported.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(exported.template.approvalRules).toEqual({ merge_pr: "ask" });
    expect(exported.template.triggers).toMatchObject([{ kind: "schedule", enabled: false }]);
    const wire = JSON.stringify(exported.template);
    expect(wire).not.toMatch(/build-server|pixel@example|fixture-credential|\/home\/matrix|push_code|private\/\*\*/i);
    expect(rabbitTemplateDraftPayload(exported.template, homePath)).toEqual({ ...exported.template.character, autonomy: "ask_risky" });
  });

  it("rejects extra authority fields, aliases, and over-limit files before returning a draft payload", () => {
    const { template } = exportRabbitTemplate(profile, [], homePath);
    expect(parseRabbitTemplateFile(JSON.stringify(template))).toEqual(template);
    expect(() => parseRabbitTemplateFile(JSON.stringify({ ...template, character: { ...template.character, homeComputerId: "build-server" } })))
      .toThrow("invalid_request");
    expect(() => parseRabbitTemplateFile("default: &default [a, b]\nvalue: *default")).toThrow("invalid_request");
    expect(() => parseRabbitTemplateFile("é".repeat(32_769))).toThrow("invalid_request");
  });

  it("requires sign-in on team links and binds the exact immutable version to the slug", () => {
    const version = exportRabbitTemplate(profile, [], homePath);
    const metadata = { slug: "pixel-template", version, requireSignIn: false, expiresAt: null, revokedAt: null };
    expect(RabbitTemplateLinkSchema.safeParse({ ...metadata, audience: { kind: "public" } }).success).toBe(true);
    expect(RabbitTemplateLinkSchema.safeParse({ ...metadata, audience: { kind: "team", organizationId: "org_team" } }).success).toBe(false);
    expect(RabbitTemplateLinkSchema.safeParse({ ...metadata, requireSignIn: true, audience: { kind: "team", organizationId: "org_team" } }).success).toBe(true);
    expect(verifyRabbitTemplateVersion(version)).toEqual(version.template);
    expect(() => verifyRabbitTemplateVersion({ ...version, template: { ...version.template,
      character: { ...version.template.character, purpose: "Different content" } } })).toThrow("invalid_request");
  });

  it("refuses to export recognized credential text that cannot be safely projected", () => {
    expect(() => exportRabbitTemplate({ ...profile, purpose: "Use the supplied sk-fixturetokennotreal" }, [], homePath)).toThrow("invalid_request");
  });

  it.each([
    "xoxb-fixture-token-not-real",
    "-----BEGIN OPENSSH PRIVATE KEY-----\nfixture\n-----END OPENSSH PRIVATE KEY-----",
    "gho_fixtureOAuthTokenNotReal000000000",
    "https://hooks.slack.com/services/T_FIXTURE/B_FIXTURE/webhook-secret-fixture",
  ])(
    "refuses credential material inside otherwise portable text (%s)", (credential) => {
      expect(() => exportRabbitTemplate({ ...profile, purpose: `Use ${credential} to check CI` }, [], homePath)).toThrow("invalid_request");
      const { template } = exportRabbitTemplate(profile, [], homePath);
      expect(() => rabbitTemplateDraftPayload({ ...template, character: { ...template.character, purpose: credential } }, homePath)).toThrow("invalid_request");
    },
  );
});
