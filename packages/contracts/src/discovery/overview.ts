import { z } from "zod/v4";
import { ProgrammeIdSchema } from "./ids.js";
import { ProgrammeRabbitSchema, ProgrammeSchema } from "./programme.js";

/** The Discovery views in the Team sidebar group (R41), in display order. */
export const DISCOVERY_VIEWS = [
  "programmes",
  "interviews",
  "questionnaires",
  "captures",
  "processes",
  "sops",
  "opportunities",
  "adoption",
  "settings",
] as const;
export const DiscoveryViewSchema = z.enum(DISCOVERY_VIEWS);
export type DiscoveryView = z.infer<typeof DiscoveryViewSchema>;

export const DISCOVERY_VIEW_LABELS: Record<DiscoveryView, string> = {
  programmes: "Programmes",
  interviews: "Interviews",
  questionnaires: "Questionnaires",
  captures: "Capture sessions",
  processes: "Process maps",
  sops: "SOPs",
  opportunities: "Opportunities",
  adoption: "Adoption",
  settings: "Discovery settings",
};

/**
 * Where a count leads (information scent): every number on home is a link to
 * the filtered evidence list it counts.
 */
export const DiscoveryLinkSchema = z.strictObject({
  view: DiscoveryViewSchema,
  programmeId: ProgrammeIdSchema.nullable(),
  filter: z.record(z.string().regex(/^[a-z_]{1,32}$/), z.string().max(64)).optional(),
});
export type DiscoveryLink = z.infer<typeof DiscoveryLinkSchema>;

export const OVERVIEW_STAT_KEYS = ["interviews", "responses", "captures", "processes", "opportunities"] as const;
export const OverviewStatKeySchema = z.enum(OVERVIEW_STAT_KEYS);

export const OverviewStatSchema = z.strictObject({
  key: OverviewStatKeySchema,
  label: z.string().max(40),
  value: z.number().int().nonnegative(),
  /** Secondary line ("of 60 invited"). Null when the set it describes is empty. */
  detail: z.string().max(80).nullable(),
  href: DiscoveryLinkSchema,
});
export type OverviewStat = z.infer<typeof OverviewStatSchema>;

export const CoverageStatusSchema = z.enum(["on_track", "in_progress", "needs_captures", "not_started"]);
export type CoverageStatus = z.infer<typeof CoverageStatusSchema>;

export const CoverageRowSchema = z.strictObject({
  team: z.string().max(60),
  invited: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  captures: z.number().int().nonnegative(),
  sops: z.number().int().nonnegative(),
  /** done / invited; null when nobody is invited (rendered as "—", never 0% or 100%). */
  ratio: z.number().min(0).max(1).nullable(),
  status: CoverageStatusSchema,
  href: DiscoveryLinkSchema,
});
export type CoverageRow = z.infer<typeof CoverageRowSchema>;

export const TopOpportunitySchema = z.strictObject({
  id: z.string().max(64),
  rank: z.number().int().positive(),
  title: z.string().max(160),
  teams: z.array(z.string().max(60)).max(20),
  sources: z.array(z.strictObject({ kind: z.enum(["interviews", "captures", "erp_events", "sops", "responses"]), count: z.number().int().positive() })).max(5),
  impact: z.enum(["high", "medium", "low"]),
  effort: z.enum(["high", "medium", "low"]),
  hoursPerWeek: z.number().nonnegative().nullable(),
  href: DiscoveryLinkSchema,
});
export type TopOpportunity = z.infer<typeof TopOpportunitySchema>;

export const OverviewNeedSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("retry_hatch"), role: ProgrammeRabbitSchema.shape.role }),
  z.strictObject({ kind: z.literal("needs_credit") }),
]);
export type OverviewNeed = z.infer<typeof OverviewNeedSchema>;

export const ProgrammeOverviewSchema = z.strictObject({
  programme: ProgrammeSchema,
  week: z.strictObject({ current: z.number().int().positive(), total: z.number().int().positive() }),
  stats: z.array(OverviewStatSchema).length(OVERVIEW_STAT_KEYS.length),
  coverage: z.array(CoverageRowSchema).max(20),
  rabbits: z.array(ProgrammeRabbitSchema).max(3),
  topOpportunities: z.array(TopOpportunitySchema).max(4),
  needs: z.array(OverviewNeedSchema).max(8),
  generatedAt: z.iso.datetime(),
});
export type ProgrammeOverview = z.infer<typeof ProgrammeOverviewSchema>;

/** Live sidebar counts (R41). */
export const DiscoveryCountsSchema = z.strictObject({
  programmes: z.number().int().nonnegative(),
  interviews: z.number().int().nonnegative(),
  questionnaires: z.number().int().nonnegative(),
  captures: z.number().int().nonnegative(),
  processes: z.number().int().nonnegative(),
  sops: z.number().int().nonnegative(),
  opportunities: z.number().int().nonnegative(),
  adoption: z.number().int().nonnegative(),
});
export type DiscoveryCounts = z.infer<typeof DiscoveryCountsSchema>;

export const DiscoveryStatusSchema = z.strictObject({
  enabled: z.literal(true),
  role: z.enum(["admin", "member"]),
  host: z.strictObject({ kind: z.enum(["org_computer", "creator_computer"]), label: z.string().max(120) }),
  degraded: z.array(z.enum(["rabbits_off", "voice_off", "capture_off", "public_links_off"])).max(8),
  counts: DiscoveryCountsSchema,
});
export type DiscoveryStatus = z.infer<typeof DiscoveryStatusSchema>;
