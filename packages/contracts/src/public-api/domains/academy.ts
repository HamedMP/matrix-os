import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import {
  AcademyHomeSchema, AcademyIdSchema, AcademyProfileSchema, AcademySettingsPutSchema, AcademySettingsSchema, AcademySlugSchema, CertificateSchema,
  CheckResultSchema, ExerciseRunSchema, HistorySourceSchema, HistoryUploadRequestSchema, HistoryUploadSchema, LessonStartRequestSchema,
  TrackDetailSchema, TrackSummarySchema, AcademyPeriodSchema, AssignmentCreateRequestSchema, AssignmentSummarySchema, EducationPlanSchema, TeamOverviewSchema,
} from "@matrix-os/contracts/academy";

/**
 * WS-18 Matrix Academy (spec 2796 §8) as App OS operations, served by the owner's gateway
 * (`packages/gateway/src/academy/operations.ts`) behind `studio_v2_academy`. Publishing a
 * certificate makes it public, so only the person may do it.
 */
const Empty = z.strictObject({});
const call = <S extends string, I extends z.ZodType, O extends z.ZodType>(scope: S, input: I, output: O) =>
  ({ since: 1, kind: "call", target: "gateway", surfaces: "all", scope, input, output }) as const;
/** Academy for teams lives on the platform, next to the organization (spec 2796 §9). Org admins only. */
const orgCall = <S extends string, I extends z.ZodType, O extends z.ZodType>(scope: S, input: I, output: O) =>
  ({ since: 1, kind: "call", target: "platform", surfaces: "all", scope, input, output }) as const;
const OrgId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);

export const SCOPES = {
  "academy.read": { tier: "ordinary", title: "See your Academy lessons, progress and skill profile", warning: "" },
  "academy.write": {
    tier: "risky", title: "Start lessons and change Academy settings",
    warning: "Lessons create throwaway worktrees of your projects on your Matrix computer.",
  },
  "academy.publish": {
    tier: "risky", title: "Publish or hide certificate verify links",
    warning: "A published certificate shows your name, the track and the date to anyone with the link.", humanOnly: true,
  },
  "academy.org.read": { tier: "ordinary", title: "See your organization's Academy aggregates and assignments", warning: "" },
  "academy.org.assign": {
    tier: "risky", title: "Assign Academy tracks to people in your organization",
    warning: "Assigned people see the track and its due date; you see their completion.", humanOnly: true,
  },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "academy.home": call("academy.read", Empty, AcademyHomeSchema),
  "academy.profile.get": call("academy.read", Empty, AcademyProfileSchema),
  "academy.picks.dismiss": call("academy.write", z.strictObject({ id: AcademyIdSchema }), z.strictObject({ dismissed: z.literal(true) })),
  "academy.tracks.list": call("academy.read", Empty, z.strictObject({ tracks: z.array(TrackSummarySchema).max(64) })),
  "academy.tracks.get": call("academy.read", z.strictObject({ trackId: AcademySlugSchema }), TrackDetailSchema),
  "academy.lessons.start": call("academy.write", LessonStartRequestSchema, z.strictObject({ run: ExerciseRunSchema })),
  "academy.runs.check": call("academy.write", z.strictObject({ runId: AcademyIdSchema }), z.strictObject({ check: CheckResultSchema })),
  "academy.runs.keep": call("academy.write", z.strictObject({ runId: AcademyIdSchema }), z.strictObject({ run: ExerciseRunSchema })),
  "academy.runs.discard": call("academy.write", z.strictObject({ runId: AcademyIdSchema }), z.strictObject({ discarded: z.literal(true) })),
  "academy.certificates.list": call("academy.read", Empty, z.strictObject({ certificates: z.array(CertificateSchema).max(100) })),
  "academy.certificates.publish": call("academy.publish", z.strictObject({ id: AcademyIdSchema }), z.strictObject({ certificate: CertificateSchema })),
  "academy.certificates.unpublish": call("academy.publish", z.strictObject({ id: AcademyIdSchema }), z.strictObject({ certificate: CertificateSchema })),
  "academy.history.sources": call("academy.read", Empty, z.strictObject({ sources: z.array(HistorySourceSchema).max(16) })),
  "academy.history.status": call("academy.read", Empty, HistoryUploadSchema),
  "academy.history.upload": call("academy.write", HistoryUploadRequestSchema, HistoryUploadSchema),
  "academy.settings.get": call("academy.read", Empty, AcademySettingsSchema),
  "academy.settings.put": call("academy.write", AcademySettingsPutSchema, AcademySettingsSchema),
  "academy.org.overview": orgCall("academy.org.read", z.strictObject({ orgId: OrgId, period: AcademyPeriodSchema }), TeamOverviewSchema),
  "academy.org.assignments.list": orgCall("academy.org.read", z.strictObject({ orgId: OrgId }), z.strictObject({ assignments: z.array(AssignmentSummarySchema).max(50) })),
  "academy.org.assignments.create": orgCall("academy.org.assign", AssignmentCreateRequestSchema.extend({ orgId: OrgId }),
    z.strictObject({ id: AcademyIdSchema, people: z.number().int().nonnegative() })),
  "academy.org.plans.get": orgCall("academy.org.read", z.strictObject({ orgId: OrgId }), z.strictObject({ plan: EducationPlanSchema.nullable() })),
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

const read = ["app", "view", "token"] as const;
export const BINDINGS = {
  "academy.home": { title: "Show your Academy home", stability: "beta", grantableTo: read, http: true },
  "academy.profile.get": { title: "Show your Academy skill profile", stability: "beta", grantableTo: read, http: true },
  "academy.picks.dismiss": { title: "Dismiss an Academy pick", stability: "beta", grantableTo: ["token"], http: true },
  "academy.tracks.list": { title: "List Academy tracks", stability: "beta", grantableTo: read, http: true },
  "academy.tracks.get": { title: "Show an Academy track", stability: "beta", grantableTo: read, http: true },
  "academy.lessons.start": { title: "Start an Academy lesson", stability: "beta", grantableTo: ["token"], http: true },
  "academy.runs.check": { title: "Check an Academy exercise", stability: "beta", grantableTo: ["token"], http: true },
  "academy.runs.keep": { title: "Keep an Academy exercise", stability: "beta", grantableTo: ["token"], http: true },
  "academy.runs.discard": { title: "Discard an Academy exercise", stability: "beta", grantableTo: ["token"], http: true },
  "academy.certificates.list": { title: "List your Academy certificates", stability: "beta", grantableTo: read, http: true },
  "academy.certificates.publish": { title: "Publish a certificate verify link", stability: "beta", grantableTo: [], http: true },
  "academy.certificates.unpublish": { title: "Hide a certificate verify link", stability: "beta", grantableTo: [], http: true },
  "academy.history.sources": { title: "List agent history for Academy", stability: "beta", grantableTo: [], http: true },
  "academy.history.status": { title: "Show the Academy history upload", stability: "beta", grantableTo: read, http: true },
  "academy.history.upload": { title: "Upload agent history for Academy", stability: "beta", grantableTo: [], http: true },
  "academy.settings.get": { title: "Show Academy settings", stability: "beta", grantableTo: read, http: true },
  "academy.settings.put": { title: "Change Academy settings", stability: "beta", grantableTo: [], http: true },
  "academy.org.overview": { title: "Show your organization's Academy overview", stability: "beta", grantableTo: [], http: true },
  "academy.org.assignments.list": { title: "List Academy assignments", stability: "beta", grantableTo: [], http: true },
  "academy.org.assignments.create": { title: "Assign an Academy track", stability: "beta", grantableTo: [], http: true },
  "academy.org.plans.get": { title: "Show your organization's education plan", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
