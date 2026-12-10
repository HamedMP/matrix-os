import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import { RunRefSchema } from "#growth/milestones";
import { ReferralSummarySchema } from "#growth/referral";
import { RunShareIdSchema, RunShareLinksSchema, RunSharePublishedSchema, RunShareReviewedPublishSchema, RunShareReviewSchema } from "#growth/run-share";

export const SCOPES = {
  "growth.availability.read": { tier: "ordinary", title: "Check growth tools on your computer", warning: "", humanOnly: true },
  "growth.referrals.read": { tier: "ordinary", title: "Read your referral summary", warning: "", humanOnly: true },
  "growth.runShares.read": { tier: "ordinary", title: "Read your public run links", warning: "", humanOnly: true },
  "growth.runShares.preview": { tier: "ordinary", title: "Review a scrubbed run snapshot", warning: "", humanOnly: true },
  "growth.runShares.publish": {
    tier: "risky", title: "Publish a reviewed run snapshot",
    warning: "Anyone with the link can see the published page.", humanOnly: true,
  },
  "growth.runShares.revoke": { tier: "ordinary", title: "Revoke a public run link", warning: "", humanOnly: true },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "growth.availability.get": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "growth.availability.read",
    input: z.strictObject({}), output: z.strictObject({ enabled: z.literal(true), exportImports: z.literal(false) }),
  },
  "growth.referrals.get": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "growth.referrals.read",
    input: z.strictObject({}), output: ReferralSummarySchema,
  },
  "growth.runShares.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "growth.runShares.read",
    input: z.strictObject({}), output: RunShareLinksSchema,
  },
  "growth.runShares.preview": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "growth.runShares.preview",
    input: z.strictObject({ runRef: RunRefSchema }), output: RunShareReviewSchema,
  },
  "growth.runShares.publish": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "growth.runShares.publish",
    input: RunShareReviewedPublishSchema, output: RunSharePublishedSchema,
  },
  "growth.runShares.revoke": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "growth.runShares.revoke",
    input: z.strictObject({ id: RunShareIdSchema }), output: z.strictObject({ revoked: z.literal(true) }),
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

export const BINDINGS = {
  "growth.availability.get": { title: "Check growth tools on your computer", stability: "beta", grantableTo: [], http: true },
  "growth.referrals.get": { title: "Read your referral summary", stability: "beta", grantableTo: [], http: true },
  "growth.runShares.list": { title: "List your public run links", stability: "beta", grantableTo: [], http: true },
  "growth.runShares.preview": { title: "Review a scrubbed run snapshot", stability: "beta", grantableTo: [], http: true },
  "growth.runShares.publish": { title: "Publish a reviewed run snapshot", stability: "beta", grantableTo: [], http: true },
  "growth.runShares.revoke": { title: "Revoke a public run link", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
