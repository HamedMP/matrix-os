import { z } from "zod/v4";
import { postHogInsightQuery, postHogTrends } from "./managed-integrations.js";

export const POSTHOG_REST_REGION = z.enum(["us", "eu"]);
export type PostHogRestRegion = z.infer<typeof POSTHOG_REST_REGION>;
export interface PostHogConsentBroker {
  origin(): string | undefined;
  render(owner: string, state: string): { regions: PostHogRestRegion[]; proof: string };
  authorize(owner: string, state: string, proof: string, method: PostHogRestRegion | "mcp"): Promise<{ url: string }>;
}

export const POSTHOG_REST_PRESETS = {
  us: { id: "posthog_rest_us", origin: "https://us.posthog.com", label: "PostHog US API" },
  eu: { id: "posthog_rest_eu", origin: "https://eu.posthog.com", label: "PostHog EU API" },
} as const;
export const POSTHOG_REST_SCOPES = ["project:read", "query:read", "insight:read", "insight:write"] as const;

export function postHogRestRegionForPreset(preset: string | null) {
  return POSTHOG_REST_REGION.options.find(region => POSTHOG_REST_PRESETS[region].id === preset);
}

export function bindPostHogRestRegion(
  region: PostHogRestRegion,
  params?: Record<string, unknown>,
): Record<string, unknown> & { region: PostHogRestRegion } {
  const insightId = params?.insightId;
  const numericId = typeof insightId === "string" && /^[1-9]\d{0,15}$/.test(insightId) ? Number(insightId) : undefined;
  return { ...params, region, ...(Number.isSafeInteger(numericId) ? { insightId: numericId } : {}) };
}

const region = { region: POSTHOG_REST_REGION };
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const project = { ...region, projectId: id };
const item = { ...project, insightId: id };
const page = { limit: z.number().int().min(1).max(100).optional(), offset: z.number().int().min(0).max(100_000).optional() };
const name = z.string().min(1).max(255);
// PostHog stores descriptions in a CharField capped at 400 characters.
const description = z.string().max(400).optional();
const metadata = z.strictObject({ ...item, name: name.optional(), description })
  .refine(value => value.name !== undefined || value.description !== undefined);

export const POSTHOG_REST_ACTIONS = {
  list_projects: { description: "List a page of authorized projects in the selected region", risk: "read", scope: "project:read", schema: z.strictObject({ ...region, ...page }) },
  list_insights: { description: "List a page of insights in a project", risk: "read", scope: "insight:read", schema: z.strictObject({ ...project, ...page }) },
  get_insight: { description: "Read one saved insight", risk: "read", scope: "insight:read", schema: z.strictObject(item) },
  query: { description: "Run a bounded read-only PostHog event trends query", risk: "read", scope: "query:read", schema: z.strictObject({ ...project, query: postHogTrends }) },
  create_insight: { description: "Create a saved trends insight after approval", risk: "write", scope: "insight:write", schema: z.strictObject({ ...project, name, description, query: postHogInsightQuery }) },
  update_insight: { description: "Update a saved insight's name or description after approval", risk: "write", scope: "insight:write", schema: metadata },
} as const;
export type PostHogRestAction = keyof typeof POSTHOG_REST_ACTIONS;
export type PostHogRestScope = typeof POSTHOG_REST_SCOPES[number];

export function postHogRestAction(id: string) {
  return Object.hasOwn(POSTHOG_REST_ACTIONS, id) ? POSTHOG_REST_ACTIONS[id as PostHogRestAction] : undefined;
}

export function allowsPostHogRestScope(scopes: readonly string[], scope: PostHogRestScope): boolean {
  return scopes.includes(scope) || (scope === "insight:read" && scopes.includes("insight:write"));
}
