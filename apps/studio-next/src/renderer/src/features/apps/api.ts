import {
  STORE_CATALOG_PAGE_MAX, StoreHomeSchema, StoreInstallJobSchema, StoreInstallPlanSchema, StoreInstalledPageSchema, StoreListingViewSchema,
  type StoreHome, type StoreInstallPlan, type StoreInstalledPage, type StoreListingView,
} from "@matrix-os/contracts/store";
import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";
import { jsonOrNull } from "@/platform/json";

/**
 * Apps on the computer (gateway `GET /api/apps`) and the Matrix Store (gateway `/api/store/*`, spec 2786).
 * No SDK namespace yet: same-origin fetch with the client's bearer, a deadline and Zod at the boundary.
 */
export class AppsApiError extends Error {
  constructor(readonly status: number, readonly code: string | null = null) {
    super(status === 0 ? "Apps unreachable" : `Apps answered ${status}`);
    this.name = "AppsApiError";
  }
}

const TIMEOUT_MS = 10_000;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

async function request<S extends z.ZodType>(schema: S, path: string, init: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<z.output<S>> {
  let response: Response;
  try {
    const token = await currentBearer();
    response = await fetch(path, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error: unknown) {
    console.warn("[apps] request failed", path.split("?")[0], error instanceof Error ? error.name : "UnknownError");
    throw new AppsApiError(0);
  }
  if (!response.ok) {
    const body: unknown = await jsonOrNull(response, "apps");
    const code = z.object({ code: z.string().max(64) }).safeParse(body);
    throw new AppsApiError(response.status, code.success ? code.data.code : null);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error: unknown) {
    console.warn("[apps] reply was not JSON", path.split("?")[0], error instanceof Error ? error.name : "UnknownError");
    throw new AppsApiError(502);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    console.warn("[apps] reply did not match the contract", path.split("?")[0]);
    throw new AppsApiError(502);
  }
  return parsed.data;
}

/** The fields Studio reads from `GET /api/apps` (gateway app manifest list). Unknown rows are dropped, not fatal. */
const ComputerAppSchema = z.object({
  slug: z.string().regex(SLUG),
  name: z.string().min(1).max(80),
  description: z.string().max(400).optional().default(""),
  category: z.string().max(40).optional().default("other"),
  icon: z.string().max(80).optional(),
  author: z.string().max(80).optional(),
  version: z.string().max(40).optional(),
  launchUrl: z.string().startsWith("/apps/").max(512),
  runtimeState: z.object({ status: z.string().max(40) }).passthrough().optional(),
});
export type ComputerApp = z.infer<typeof ComputerAppSchema>;

const AppListSchema = z.array(z.unknown()).max(500).transform((rows) =>
  rows.flatMap((row) => {
    const parsed = ComputerAppSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  }));

const CatalogViewPageSchema = z.object({ items: z.array(StoreListingViewSchema).max(STORE_CATALOG_PAGE_MAX) });

export type StoreJob =z.infer<typeof StoreInstallJobSchema>;

export const appsApi = {
  computerApps(): Promise<ComputerApp[]> {
    return request(AppListSchema, "/api/apps");
  },
  storeHome(): Promise<StoreHome> {
    return request(StoreHomeSchema, "/api/store/catalog/home");
  },
  async catalog(category?: string): Promise<StoreListingView[]> {
    const query = category ? `?${new URLSearchParams({ category }).toString()}` : "";
    // The gateway adds this computer's install state to each platform listing (a listing view).
    return (await request(CatalogViewPageSchema, `/api/store/catalog${query}`)).items;
  },
  installed(): Promise<StoreInstalledPage> {
    return request(StoreInstalledPageSchema, "/api/store/installed");
  },
  plan(listingId: string): Promise<StoreInstallPlan> {
    return request(StoreInstallPlanSchema, "/api/store/installs/plan", { method: "POST", body: { listingId } });
  },
  start(plan: Pick<StoreInstallPlan, "planId" | "planRevision">, skipped: string[]): Promise<StoreJob> {
    return request(StoreInstallJobSchema, "/api/store/installs", { method: "POST", body: { type: "start", planId: plan.planId, planRevision: plan.planRevision, skipped, shareWithOrg: false } });
  },
  job(jobId: string): Promise<StoreJob> {
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) return Promise.reject(new AppsApiError(400));
    return request(StoreInstallJobSchema, `/api/store/installs/${jobId}`);
  },
};

/**
 * A shipped OS icon by slug, through the gateway's `/icons/<slug>.png` resolver: it serves the
 * shipped `.png` or `.svg` (no 404 per missing format). The raw file is the fallback.
 */
export function iconCandidates(slug: string | undefined): string[] {
  if (!slug || !SLUG.test(slug)) return [];
  return [`/icons/${slug}.png`, `/files/system/icons/${slug}.svg`];
}
