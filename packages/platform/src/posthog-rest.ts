import { z } from "zod/v4";
import { allowsPostHogRestScope, POSTHOG_REST_ACTIONS, POSTHOG_REST_PRESETS, postHogRestAction,
  type PostHogRestRegion } from "@matrix-os/contracts/posthog-rest-integration";
import { discardProviderBody, readProviderJson, withinProviderDeadline } from "./bounded-provider-json.js";

export class PostHogRestError extends Error {
  constructor(readonly code: "invalid" | "conflict" | "unavailable" | "provider" | "expired" | "rejected" | "account_mismatch" | "forbidden") {
    super("Integration account unavailable");
    this.name = "PostHogRestError";
  }
}

export type PostHogRestCredential = {
  accessToken: string;
  scopes: readonly string[];
  projects: readonly number[];
  organizations: readonly string[];
};

export function planPostHogRestAction(id: string, input: unknown) {
  const action = postHogRestAction(id);
  if (!action) throw new PostHogRestError("invalid");
  const parsed = action.schema.safeParse(input);
  if (!parsed.success) throw new PostHogRestError("invalid");
  const params = parsed.data;
  const { region } = params;
  const projectId = "projectId" in params ? params.projectId : undefined;
  const url = new URL(projectId === undefined ? "/api/projects/" : `/api/projects/${projectId}/`, POSTHOG_REST_PRESETS[region].origin);
  const plan = { region, projectId, url, scope: action.scope, risk: action.risk, body: undefined as string | undefined, method: "GET" as "GET" | "POST" | "PATCH" };
  switch (id) {
    case "list_insights":
      url.pathname += "insights/";
      // Both older listing actions used the same offset and page size defaults.
    case "list_projects": {
      const { limit = 25, offset = 0 } = POSTHOG_REST_ACTIONS.list_projects.schema.pick({ limit: true, offset: true }).strip().parse(params);
      url.search = new URLSearchParams({ limit: String(limit), offset: String(offset) }).toString();
      if (id === "list_projects") return { ...plan, page: { limit, offset } };
      break;
    }
    case "get_insight":
      url.pathname += `insights/${POSTHOG_REST_ACTIONS.get_insight.schema.parse(params).insightId}/`;
      break;
    case "query":
      url.pathname += "query/";
      plan.method = "POST";
      plan.body = JSON.stringify({ query: POSTHOG_REST_ACTIONS.query.schema.parse(params).query, refresh: "blocking" });
      break;
    case "create_insight": {
      url.pathname += "insights/";
      const { name, description, query } = POSTHOG_REST_ACTIONS.create_insight.schema.parse(params);
      plan.method = "POST";
      plan.body = JSON.stringify({ name, description, query });
      break;
    }
    case "update_insight": {
      const { insightId, name, description } = POSTHOG_REST_ACTIONS.update_insight.schema.parse(params);
      url.pathname += `insights/${insightId}/`;
      plan.method = "PATCH";
      plan.body = JSON.stringify({ name, description });
      break;
    }
  }
  return plan;
}

// PostHog users and organizations use UUIDT. Its counter and random bytes occupy
// the usual UUID version and variant bits (PostHog/posthog, posthog/uuidt.py).
export const postHogUuid = z.guid();
const projectResponse = z.object({ id: z.number().int().positive(), organization: postHogUuid });
// Detail and collection serializers can include ingestion tokens and other private project settings.
const listedProject = projectResponse.extend({ name: z.string().max(1024).optional() });
const pageResponse = z.object({
  count: z.number().int().nonnegative().optional(),
  next: z.string().nullable().optional(),
  previous: z.string().nullable().optional(),
  results: z.array(listedProject).max(100),
});
const invalidGrant = z.object({ error: z.literal("invalid_grant") });
const providerDeadlineMs = 10_000;

export async function requestPostHogRest(input: {
  url: URL; region: PostHogRestRegion; method: "GET" | "POST" | "PATCH";
  authorization?: string; form?: URLSearchParams; json?: string; fetcher?: typeof fetch;
  signal?: AbortSignal; revoke?: true; maxBytes?: number;
}): Promise<unknown> {
  const { url, region } = input;
  if (url.origin !== POSTHOG_REST_PRESETS[region].origin || url.username || url.password || url.hash
    || !(/^\/api\/projects\/(?:[1-9]\d*\/(?:query\/|insights\/(?:[1-9]\d*\/)?)?)?$/.test(url.pathname)
      || ["/oauth/token/", "/oauth/userinfo/", "/oauth/revoke/"].includes(url.pathname))) throw new PostHogRestError("invalid");
  const timeout = AbortSignal.timeout(providerDeadlineMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  try {
    const response = await withinProviderDeadline(() => (input.fetcher ?? fetch)(url, {
      method: input.method, redirect: "error", signal,
      headers: { Accept: "application/json", ...(input.authorization ? { Authorization: input.authorization } : {}),
        ...(input.form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        ...(input.json ? { "Content-Type": "application/json" } : {}) },
      body: input.form ?? input.json,
    }), signal);
    if (!response.ok) {
      if (url.pathname === "/oauth/token/" && response.status === 400) {
        const details = await readProviderJson(response, signal, 16_384);
        if (invalidGrant.safeParse(details).success) throw new PostHogRestError("rejected");
      } else {
        discardProviderBody(response.body);
      }
      if (response.status === 401) throw new PostHogRestError("expired");
      if (response.status === 403 || response.status === 404) throw new PostHogRestError("forbidden");
      throw new PostHogRestError("provider");
    }
    if (input.revoke) { discardProviderBody(response.body); return undefined; }
    return await readProviderJson(response, signal, input.maxBytes ?? 1024 * 1024);
  } catch (error: unknown) {
    if (error instanceof PostHogRestError) throw error;
    throw new PostHogRestError("provider");
  }
}

function projectPageLink(value: string, endpoint: URL) {
  if (!value || value.length > 2048) return null;
  const link = URL.parse(value, endpoint);
  if (!link || link.origin !== endpoint.origin || link.pathname !== endpoint.pathname
    || link.username || link.password || link.hash) return null;
  for (const [key, amount] of link.searchParams) {
    if (link.searchParams.getAll(key).length !== 1 || !/^\d{1,6}$/.test(amount)) return null;
    if (key === "limit") {
      if (Number(amount) < 1 || Number(amount) > 100) return null;
    } else if (key !== "offset" || Number(amount) > 100_000) return null;
  }
  return link.href;
}

type ActionPlan = ReturnType<typeof planPostHogRestAction>;

async function listScopedProjects(plan: Extract<ActionPlan, { page: unknown }>, grant: PostHogRestCredential,
  fetcher?: typeof fetch, signal?: AbortSignal, confirm?: () => Promise<void>) {
  // A scoped_teams grant may read its individual projects but cannot enumerate the collection.
  const { limit, offset } = plan.page;
  if (grant.projects.some(id => !Number.isSafeInteger(id) || id < 1)) throw new PostHogRestError("forbidden");
  const ids = [...new Set(grant.projects)].sort((a, b) => a - b);
  const selected = ids.slice(offset, offset + limit);
  const link = (start: number) => {
    const url = new URL(plan.url);
    url.searchParams.set("offset", String(start));
    return url.href;
  };
  const stop = new AbortController();
  const deadline = AbortSignal.any([stop.signal, AbortSignal.timeout(providerDeadlineMs), ...(signal ? [signal] : [])]);
  async function detail(id: number) {
    const result = listedProject.safeParse(await requestPostHogRest({
      region: plan.region, authorization: `Bearer ${grant.accessToken}`, fetcher, method: "GET", signal: deadline,
      url: new URL(`/api/projects/${id}/`, plan.url), maxBytes: 512 * 1024,
    }));
    if (!result.success || result.data.id !== id
      || (grant.organizations.length && !grant.organizations.includes(result.data.organization))) {
      throw new PostHogRestError("forbidden");
    }
    return result.data;
  }
  try {
    return await withinProviderDeadline(async () => {
      const results: z.infer<typeof listedProject>[] = [];
      const batchSize = 4;
      await confirm?.();
      for (let i = 0; i < selected.length; i += batchSize) {
        deadline.throwIfAborted();
        results.push(...await Promise.all(selected.slice(i, i + batchSize).map(detail)));
        // Revalidate the connection revision before the next batch or returning the final page.
        await confirm?.();
      }
      return { count: ids.length, next: offset + limit < ids.length ? link(offset + limit) : null,
        previous: offset > 0 ? link(Math.max(0, offset - limit)) : null, results };
    }, deadline, () => new PostHogRestError("provider"));
  } catch (error: unknown) {
    stop.abort();
    throw error;
  }
}

export async function runPostHogRestAction(plan: ActionPlan, grant: PostHogRestCredential,
  fetcher?: typeof fetch, signal?: AbortSignal, confirm?: () => Promise<void>): Promise<unknown> {
  if (!allowsPostHogRestScope(grant.scopes, plan.scope)
    || (plan.projectId !== undefined && grant.projects.length && !grant.projects.includes(plan.projectId))) {
    throw new PostHogRestError("forbidden");
  }
  if (plan.projectId === undefined && grant.projects.length) {
    if (!("page" in plan)) throw new PostHogRestError("invalid");
    return listScopedProjects(plan, grant, fetcher, signal, confirm);
  }
  const connection = { region: plan.region, authorization: `Bearer ${grant.accessToken}`, fetcher };
  if (plan.projectId !== undefined && grant.organizations.length) {
    const result = projectResponse.safeParse(await requestPostHogRest({ ...connection, signal, method: "GET",
      url: new URL(`/api/projects/${plan.projectId}/`, plan.url), maxBytes: 512 * 1024 }));
    if (!result.success || result.data.id !== plan.projectId || !grant.organizations.includes(result.data.organization)) {
      throw new PostHogRestError("forbidden");
    }
  }
  await confirm?.();
  signal?.throwIfAborted();
  const result = await requestPostHogRest({ ...connection, url: plan.url, method: plan.method, json: plan.body,
    ...(plan.risk === "read" ? { signal } : {}) });
  if (plan.projectId === undefined) {
    const page = pageResponse.safeParse(result);
    if (!page.success || page.data.results.some(project => grant.organizations.length
      && !grant.organizations.includes(project.organization))) throw new PostHogRestError("forbidden");
    for (const key of ["next", "previous"] as const) {
      const value = page.data[key];
      if (typeof value === "string") page.data[key] = projectPageLink(value, plan.url);
    }
    await confirm?.();
    signal?.throwIfAborted();
    return page.data;
  }
  return result;
}
