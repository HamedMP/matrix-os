/**
 * `CollaborationApi` over the direct transport (S06 / T031, T032).
 *
 * Scope and invitation routes go to the resource's home through
 * `CollaborationDirectClient`; discovery stays a platform metadata
 * projection and every item's content is hydrated from its home here, so
 * the platform never fetches resource data. Owner-side scope creation,
 * preflight, and private-project confirmation use an exact owner-runtime
 * session while ordinary shared scopes use scope-bound direct sessions.
 */
import {
  CollaborationChatSchema, CollaborationDeleteConditionSchema, CollaborationDiscoveryResponseSchema, CollaborationIdSchema,
  CollaborationProjectOverviewSchema, CollaborationScopeSchema, toLogicalRuntimeId, type CollaborationScope,
} from "@matrix-os/contracts";
import type { CollaborationApi } from "./ChatCollaboratorsDialog.js";
import { createCollaborationBrowserApi } from "./client.js";
import {
  CollaborationDirectError, createCollaborationDirectClient, ownerProjectRouteAllows, parseOwnerProjectPath,
  type CollaborationDirectClient, type CollaborationDirectClientOptions,
} from "./direct-client.js";

const MAX_HYDRATION_CONCURRENCY = 4;
const MAX_REMEMBERED_INVITATIONS = 500;
const MAX_PREPARED_PROJECTS = 128;
const SCOPE_PATH = /^\/api\/collaboration\/scopes\/([0-9a-f-]{36})(?:[/?]|$)/;
const INVITATION_PATH = /^\/api\/collaboration\/invitations\/([0-9a-f-]{36})(?:[/?]|$)/;
const DISCOVERY_PATH = /^\/api\/collaboration\/(inbox|shared)(?:\?|$)/;
const OWNER_RUNTIME_SETUP_PATH = /^\/api\/collaboration\/runtimes\/([^/?]+)\/(?:catalog\/(?:lookup|resolve|[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/reauthorization\/(?:inspect|confirm))|scopes(?:\/preflight)?)$/;

export interface CollaborationOrganizationShareLocator {
  scopeId: string;
  runtimeId: string;
  ownerId: string;
  organizationId: string;
  kind: "chat" | "terminal" | "project" | "folder";
  authorityGeneration: number;
}

export type CollaborationOrganizationShare = CollaborationOrganizationShareLocator & (
  { state: "available"; role: CollaborationScope["role"]; title?: string } | { state: "offline" }
);

export interface CollaborationDirectApi extends CollaborationApi {
  direct: CollaborationDirectClient;
  /** Platform metadata only, for background readers that do not need Chat or project content. */
  getDiscovery(path: string): Promise<unknown>;
  /** Accepted Team items for the current organization, hydrated by their authorized owner runtime. */
  getOrganizationShared(organizationId: string, cursor?: string): Promise<{ items: CollaborationOrganizationShare[]; nextCursor?: string }>;
  /** Associates an invitation with the scope whose home serves it (discovery does this automatically). */
  rememberInvitation(invitationId: string, scopeId: string): void;
}

export function createCollaborationDirectApi(options: CollaborationDirectClientOptions): CollaborationDirectApi {
  const direct = createCollaborationDirectClient(options);
  const platform = createCollaborationBrowserApi({
    baseUrl: options.platformBaseUrl,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.getHeaders ? { getHeaders: options.getHeaders } : {}),
  });
  const invitations = new Map<string, string>();
  const preparedProjects = new Map<string, { runtimeId: string; organizationId: string }>();
  const rememberProject = (scopeId: string, runtimeId: string, organizationId: string) => {
    const parsed = CollaborationIdSchema.safeParse(scopeId);
    if (!parsed.success) return;
    preparedProjects.delete(parsed.data);
    if (preparedProjects.size >= MAX_PREPARED_PROJECTS) preparedProjects.delete(preparedProjects.keys().next().value!);
    preparedProjects.set(parsed.data, { runtimeId, organizationId });
  };
  const rememberInvitation = (invitationId: string, scopeId: string) => {
    if (invitations.size >= MAX_REMEMBERED_INVITATIONS) {
      const oldest = invitations.keys().next().value;
      if (oldest !== undefined) invitations.delete(oldest);
    }
    invitations.set(CollaborationIdSchema.parse(invitationId), CollaborationIdSchema.parse(scopeId));
  };

  const scopeFor = (path: string): string | null => {
    const scope = SCOPE_PATH.exec(path);
    if (scope) return scope[1]!;
    const invitation = INVITATION_PATH.exec(path);
    if (invitation) return invitations.get(invitation[1]!) ?? null;
    return null;
  };

  /** A project's name and Chats; an owner's home from before the overview existed has no such route. */
  const readScope = (scopeId: string, path: string) => direct.request(scopeId, "GET", path);
  const readProjectOverview = async (scopeId: string, read = readScope): Promise<unknown> => {
    try {
      return await read(scopeId, `/api/collaboration/scopes/${scopeId}/project/overview`);
    } catch (error: unknown) {
      if (error instanceof CollaborationDirectError && error.code === "not_found") return undefined;
      throw error;
    }
  };

  const hydrate = async (item: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (item.resource !== undefined) return item;
    const scopeId = typeof item.scopeId === "string" ? item.scopeId : null;
    if (!scopeId) return item;
    // Pre-organization pointers remain visible, but cannot obtain organization-bound
    // tickets. Do not guess an organization or repeatedly probe a known denial.
    if (item.organizationId === undefined) return { ...item, home: "denied" };
    try {
      if (item.status === "invited" && typeof item.invitationId === "string") {
        rememberInvitation(item.invitationId, scopeId);
        return { ...item, resource: await direct.request(scopeId, "GET", `/api/collaboration/invitations/${item.invitationId}`) };
      }
      if (item.status === "accepted") {
        // Standalone resources are read by their file, drive or app surface. They have
        // no Chat summary; probing /chat both fails and incorrectly marks healthy homes offline.
        if (item.kind === "file" || item.kind === "folder" || item.kind === "app") return item;
        const base = `/api/collaboration/scopes/${scopeId}`;
        const [scope, content, overview] = await Promise.all([
          direct.request(scopeId, "GET", base),
          direct.request(scopeId, "GET", `${base}/${item.kind === "terminal" ? "terminal" : item.kind === "project" ? "project" : "chat"}`),
          item.kind === "project" ? readProjectOverview(scopeId) : undefined,
        ]);
        return { ...item, resource: {
          scope,
          [item.kind === "terminal" ? "terminal" : item.kind === "project" ? "project" : "chat"]: content,
          ...(overview ? { overview } : {}),
        } };
      }
      return item;
    } catch (error: unknown) {
      const code = error instanceof CollaborationDirectError ? error.code : "unavailable";
      if (!(error instanceof CollaborationDirectError)) console.warn("[collaboration-direct] hydration failed", error instanceof Error ? error.name : "UnknownError");
      return { ...item, home: code === "unauthenticated" ? "unauthenticated" : code === "host_offline" || code === "unavailable" ? "offline" : "denied" };
    }
  };

  const getDiscovery = async (path: string) => {
    if (!DISCOVERY_PATH.test(path)) throw new CollaborationDirectError("invalid_request");
    return CollaborationDiscoveryResponseSchema.parse(await platform.get(path));
  };

  const discovery = async (path: string): Promise<unknown> => {
    const page = await getDiscovery(path);
    const items = await mapLimited(page.items as Array<Record<string, unknown>>, MAX_HYDRATION_CONCURRENCY, hydrate);
    return { ...page, items };
  };

  const getOrganizationShared: CollaborationDirectApi["getOrganizationShared"] = async (organizationId, cursor) => {
    const path = `/api/collaboration/shared?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = await getDiscovery(path);
    const items = await mapLimited(page.items, MAX_HYDRATION_CONCURRENCY, async (item): Promise<CollaborationOrganizationShare | null> => {
      const { scopeId, runtimeId, ownerId, kind, authorityGeneration } = item;
      if (item.status !== "accepted" || item.organizationId !== organizationId
        || (kind !== "chat" && kind !== "project" && kind !== "terminal" && kind !== "folder")) return null;
      const locator = { scopeId, runtimeId, ownerId, kind, organizationId, authorityGeneration };
      const base = `/api/collaboration/scopes/${scopeId}`;
      const expectedRuntime = toLogicalRuntimeId(runtimeId);
      const readFromOwner: typeof readScope = async (id, path) => {
        const reply = await direct.requestScope(id, "GET", path);
        if (toLogicalRuntimeId(reply.runtimeId) !== expectedRuntime) throw new CollaborationDirectError("not_found");
        return reply.body;
      };
      try {
        const scope = CollaborationScopeSchema.parse(await readFromOwner(scopeId, base));
        if (!scope.capabilities.read || scope.id !== scopeId || scope.ownerId !== ownerId || scope.kind !== kind
          || scope.organizationId !== organizationId || scope.lifecycle !== "shared"
          || BigInt(scope.authorityGeneration) < BigInt(authorityGeneration)) return null;
        let title: string | undefined;
        if (kind === "chat") {
          const chat = CollaborationChatSchema.parse(await readFromOwner(scopeId, `${base}/chat`));
          if (chat.scopeId !== scopeId || chat.id !== scope.resourceId) return null;
          title = chat.title;
        } else if (kind === "project") {
          const overview = await readProjectOverview(scopeId, readFromOwner);
          if (overview !== undefined) {
            const project = CollaborationProjectOverviewSchema.parse(overview);
            if (project.scopeId !== scopeId || project.projectId !== scope.resourceId) return null;
            title = project.name;
          }
        }
        return { ...locator, state: "available", role: scope.role, ...(title ? { title } : {}) };
      } catch (error: unknown) {
        if (error instanceof CollaborationDirectError) {
          return error.code === "host_offline" || error.code === "unavailable" ? { ...locator, state: "offline" } : null;
        }
        console.warn("[collaboration-direct] Team item unavailable", error instanceof Error ? error.name : "UnknownError");
        return null;
      }
    });
    return { items: items.filter((item) => item !== null), ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
  };

  const send = async (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<unknown> => {
    if (DISCOVERY_PATH.test(path) && method === "GET") return discovery(path);
    const ownerRuntime = method === "POST" ? OWNER_RUNTIME_SETUP_PATH.exec(path) : null;
    if (ownerRuntime) {
      let runtimeId: string;
      try { runtimeId = decodeURIComponent(ownerRuntime[1]!); }
      catch (error: unknown) {
        if (!(error instanceof URIError)) console.warn("[collaboration-direct] runtime identifier rejected", error instanceof Error ? error.name : "UnknownError");
        throw new Error("CollaborationUnavailable");
      }
      const organizationId = body && typeof body === "object" ? (body as { organizationId?: unknown }).organizationId : null;
      if (typeof organizationId !== "string") throw new Error("CollaborationUnavailable");
      try {
        const result = await direct.requestOwnerRuntime(runtimeId, organizationId, path, body);
        const setupKind = (body as { kind?: unknown }).kind;
        if (setupKind === "project" && result && typeof result === "object") {
          const value = result as { id?: unknown; kind?: unknown; lifecycle?: unknown; existingScopeId?: unknown; existingLifecycle?: unknown };
          const scopeId = typeof value.existingScopeId === "string" ? value.existingScopeId : value.kind === "project" && typeof value.id === "string" ? value.id : null;
          const lifecycle = value.existingScopeId ? value.existingLifecycle : value.lifecycle;
          if (scopeId && (lifecycle === "private" || lifecycle === "preparing")) rememberProject(scopeId, runtimeId, organizationId);
          else if (scopeId) preparedProjects.delete(scopeId);
        }
        return result;
      }
      catch (error: unknown) {
        if (error instanceof CollaborationDirectError) throw new Error("CollaborationUnavailable", { cause: error });
        throw error;
      }
    }
    const scopeId = scopeFor(path);
    const prepared = scopeId ? preparedProjects.get(scopeId) : undefined;
    const ownerProject = parseOwnerProjectPath(path);
    if (method !== "PUT" && prepared && ownerProject && ownerProject.scopeId === scopeId
      && ownerProjectRouteAllows(ownerProject.route, method)) {
      try {
        const result = method === "DELETE"
          ? await direct.requestOwnerProject(prepared.runtimeId, prepared.organizationId, method, path, undefined,
            CollaborationDeleteConditionSchema.parse(body))
          : await direct.requestOwnerProject(prepared.runtimeId, prepared.organizationId, method, path, body);
        // An accepted confirmation starts publishing the project: it stops being private, and the
        // owner setup key is only for private projects. Every later request uses the scope key.
        if (ownerProject.route === "project/confirm") preparedProjects.delete(scopeId!);
        return result;
      }
      catch (error: unknown) {
        if (error instanceof CollaborationDirectError) throw new Error("CollaborationUnavailable", { cause: error });
        throw error;
      }
    }
    if (!scopeId) {
      if (INVITATION_PATH.test(path)) throw new Error("CollaborationUnavailable");
      if (method === "PUT") throw new Error("CollaborationUnavailable");
      return method === "GET" ? platform.get(path) : method === "POST" ? platform.post(path, body) : method === "PATCH" ? platform.patch!(path, body) : platform.delete(path, body);
    }
    try {
      if (method === "DELETE") return await direct.request(scopeId, "DELETE", path, undefined, CollaborationDeleteConditionSchema.parse(body));
      return await direct.request(scopeId, method, path, body);
    } catch (error: unknown) {
      if (error instanceof CollaborationDirectError) throw new Error("CollaborationUnavailable", { cause: error });
      throw error;
    }
  };

  return {
    baseUrl: platform.baseUrl,
    direct,
    getDiscovery,
    getOrganizationShared,
    rememberInvitation,
    get: (path) => send("GET", path),
    post: (path, body) => send("POST", path, body),
    put: (path, body) => send("PUT", path, body),
    patch: (path, body) => send("PATCH", path, body),
    delete: (path, body) => send("DELETE", path, body),
    subscribe: (scopeId, onEvent, onUnavailable, onConnectionChange) => direct.subscribeEvents(scopeId, {
      onEvent, onUnavailable, ...(onConnectionChange ? { onConnectionChange } : {}),
    }),
    subscribeTerminal: (scopeId, handlers) => direct.subscribeTerminal(scopeId, handlers),
  };
}

async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}
