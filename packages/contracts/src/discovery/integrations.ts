import { z } from "zod/v4";
import { VoicePersonaSchema } from "./interview.js";

/** R38 Integrations and SSO (78.32). No voice or model vendor is ever named here (Risk 8). */
export const DISCOVERY_CONNECTOR_IDS = ["gmail", "slack", "drive", "hubspot", "erp"] as const;
export const DiscoveryConnectorIdSchema = z.enum(DISCOVERY_CONNECTOR_IDS);
export type DiscoveryConnectorId = z.infer<typeof DiscoveryConnectorIdSchema>;

export const DISCOVERY_CONNECTOR_PURPOSES: Record<DiscoveryConnectorId, string> = {
  gmail: "Send invites and reminders",
  slack: "Post when an interview is done or an idea is new",
  drive: "Save reports and exports",
  hubspot: "Read how sales work moves",
  erp: "Import event logs",
};

/** Where "Connect" goes: the Matrix Settings integrations page. */
export const DISCOVERY_CONNECT_HREF = "/settings/integrations";
export const DISCOVERY_VOICE_LABEL = "Matrix voice";

export const DiscoveryConnectorRowSchema = z.discriminatedUnion("status", [
  z.strictObject({ id: DiscoveryConnectorIdSchema, purpose: z.string().max(120), status: z.literal("connected") }),
  z.strictObject({ id: DiscoveryConnectorIdSchema, purpose: z.string().max(120), status: z.literal("missing"), connectHref: z.string().regex(/^\/[a-z0-9/_-]{1,120}$/) }),
]);
export type DiscoveryConnectorRow = z.infer<typeof DiscoveryConnectorRowSchema>;

export const DiscoverySsoSchema = z.strictObject({
  status: z.enum(["on", "off", "unknown"]),
  requireForStaff: z.boolean(),
  /** Read-only here: it is changed in Team settings. */
  managedIn: z.literal("team_settings"),
});
export type DiscoverySso = z.infer<typeof DiscoverySsoSchema>;

export const DiscoveryIntegrationsSchema = z.strictObject({
  connectors: z.array(DiscoveryConnectorRowSchema).max(DISCOVERY_CONNECTOR_IDS.length),
  sso: DiscoverySsoSchema,
  outsideRespondents: z.strictObject({
    /** The admin toggle "Email codes for outside respondents" (default on). */
    emailCodes: z.boolean(),
    /** True while public links always ask for an email code, whatever the toggle says. */
    alwaysRequired: z.boolean(),
  }),
  voice: z.strictObject({ label: z.literal(DISCOVERY_VOICE_LABEL), persona: z.string().max(40).nullable() }),
  /** Pass as `baseRevision` when changing a setting. */
  settingsRevision: z.number().int().positive(),
});
export type DiscoveryIntegrations = z.infer<typeof DiscoveryIntegrationsSchema>;

export const UpdateIntegrationSettingsSchema = z.strictObject({
  baseRevision: z.number().int().positive(),
  emailCodesForOutsiders: z.boolean().optional(),
  voicePersona: VoicePersonaSchema.nullable().optional(),
}).refine((value) => value.emailCodesForOutsiders !== undefined || value.voicePersona !== undefined, "nothing to change");

/** How a public link checks an outside respondent. */
export const LinkVerificationSchema = z.enum(["email_code", "none"]);
export type LinkVerification = z.infer<typeof LinkVerificationSchema>;
