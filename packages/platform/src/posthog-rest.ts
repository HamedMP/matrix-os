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
      const page = POSTHOG_REST_ACTIONS.list_projects.schema.pick({ limit: true, offset: true }).strip().parse(params);
      url.search = new URLSearchParams({ limit: String(page.limit ?? 25), offset: String(page.offset ?? 0) }).toString();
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

const projectResponse = z.object({ id: z.number().int().positive(), organization: z.uuid() });
const pageResponse = z.object({ results: z.array(projectResponse).max(100) });
const invalidGrant = z.object({ error: z.literal("invalid_grant") });

export async function requestPostHogRest(input: {
  url: URL; region: PostHogRestRegion; method: "GET" | "POST" | "PATCH";
  authorization?: string; form?: URLSearchParams; json?: string; fetcher?: typeof fetch;
  signal?: AbortSignal; revoke?: true; maxBytes?: number;
}): Promise<unknown> {
  const { url, region } = input;
  if (url.origin !== POSTHOG_REST_PRESETS[region].origin || url.username || url.password || url.hash
    || !(/^\/api\/projects\/(?:[1-9]\d*\/(?:query\/|insights\/(?:[1-9]\d*\/)?)?)?$/.test(url.pathname)
      || ["/oauth/token/", "/oauth/userinfo/", "/oauth/revoke/"].includes(url.pathname))) throw new PostHogRestError("invalid");
  const timeout = AbortSignal.timeout(10_000);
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

export async function runPostHogRestAction(plan: ReturnType<typeof planPostHogRestAction>, grant: PostHogRestCredential,
  fetcher?: typeof fetch, signal?: AbortSignal, confirm?: () => Promise<void>): Promise<unknown> {
  if (!allowsPostHogRestScope(grant.scopes, plan.scope)
    || (plan.projectId !== undefined && grant.projects.length && !grant.projects.includes(plan.projectId))) {
    throw new PostHogRestError("forbidden");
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
    if (!page.success || page.data.results.some(project => (grant.projects.length && !grant.projects.includes(project.id))
      || (grant.organizations.length && !grant.organizations.includes(project.organization)))) throw new PostHogRestError("forbidden");
  }
  return result;
}
