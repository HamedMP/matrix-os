/**
 * Linked accounts for Control Tower (spec 2730 "Who can do what"). The owner's
 * main computer (runtime token, primary slot only) asks the platform, which
 * holds the Slack links, Linear installation and GitHub App:
 * - `GET /internal/factory/linked-accounts`: the owner and the active members
 *   of the owner's organizations, each with a Slack link flag and a Linear
 *   match status. Emails never leave the platform.
 * - `POST /internal/factory/linear/user-lookup`: one Linear user in the
 *   owner's workspace by email, for the owner's manual link.
 * - `POST /internal/factory/github/permission`: a login's permission on one
 *   of the owner's linked repos.
 * Rate-limited per machine; errors are stable codes only.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod/v4";
import {
  FACTORY_LINKED_ACTORS_LIMIT, FactoryGithubPermissionRequestSchema, FactoryGithubPermissionResponseSchema,
  FactoryLinearUserLookupRequestSchema, FactoryLinearUserLookupResponseSchema, MatrixUserIdSchema, PLATFORM_FACTORY_PATHS,
  PlatformLinkedAccountsResponseSchema, factoryErrorBody, type FactoryErrorCode,
} from "@matrix-os/contracts/factory";
import type { PlatformDB } from "../db.js";
import type { FactoryGithubSource } from "./config.js";
import type { GithubRepoPermission } from "./github-permissions.js";
import type { LinearPeople } from "./linear/people.js";
import { createFactoryRateLimiter, type FactoryRateLimiter } from "./relay-routes.js";
import { authenticateFactoryRuntime, factoryRuntimeHeaders } from "./runtime-auth.js";

/** Linked-account calls per main computer per hour (page loads plus a few fixes). */
export const FACTORY_LINKED_ACCOUNT_CALLS_PER_HOUR = 240;
const SMALL_BODY = 4 * 1024;
/** Owner membership checks in flight per listing (each may reconcile one organization upstream). */
const CURRENT_MEMBER_CHECKS = 4;

export interface LinkedPersonRecord {
  actorId: string;
  displayName: string | null;
  /** Used here only (Linear match); never returned. */
  email: string | null;
  /** The owner's current organizations this person is an active member of (Slack link check); never returned. */
  organizationIds: readonly string[];
}

export interface FactoryLinkedAccountsDeps {
  db: PlatformDB;
  platformSecret: string;
  /** The owner and the active members of the owner's organizations (≤ FACTORY_LINKED_ACTORS_LIMIT). */
  people(ownerId: string): Promise<LinkedPersonRecord[]>;
  /** Actors among these with a Slack link in one of their own `organizationIds`; null when Slack is not configured. */
  slackLinked: ((input: { ownerId: string; people: ReadonlyArray<Pick<LinkedPersonRecord, "actorId" | "organizationIds">> }) => Promise<ReadonlySet<string>>) | null;
  linear: LinearPeople | null;
  github: { permission(source: FactoryGithubSource, author: { login: string }): Promise<GithubRepoPermission | null> } | null;
  findRepo(repo: string): Promise<FactoryGithubSource | undefined>;
  limiter?: FactoryRateLimiter;
  now?: () => number;
  log?: (message: string) => void;
}

function fail(c: Context, code: FactoryErrorCode, status: ContentfulStatusCode) {
  c.header("Cache-Control", "no-store");
  return c.json(factoryErrorBody(code), status);
}

async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function createFactoryLinkedAccountRoutes(deps: FactoryLinkedAccountsDeps): { app: Hono; limiter: FactoryRateLimiter } {
  const app = new Hono();
  const limiter = deps.limiter ?? createFactoryRateLimiter({ limit: FACTORY_LINKED_ACCOUNT_CALLS_PER_HOUR, windowMs: 3_600_000 });
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((message: string) => console.warn(`[factory-linked-accounts] ${message}`));
  const small = bodyLimit({ maxSize: SMALL_BODY, onError: (c) => fail(c, "payload_too_large", 413) });

  app.onError((error, c) => {
    log(`request failed: ${error.name}`);
    return fail(c, "internal_error", 500);
  });

  async function mainComputer(c: Context): Promise<{ ownerId: string } | Response> {
    c.header("Cache-Control", "no-store");
    const auth = await authenticateFactoryRuntime({ db: deps.db, platformSecret: deps.platformSecret, route: "linked-accounts", ...factoryRuntimeHeaders(c) });
    if (!auth.ok) return fail(c, auth.code, auth.status);
    if (auth.role !== "coordinator") return fail(c, "forbidden", 403);
    if (!limiter.take(auth.machine.machineId, now())) {
      c.header("Retry-After", "60");
      return fail(c, "rate_limited", 429);
    }
    return { ownerId: auth.machine.clerkUserId };
  }

  app.get(PLATFORM_FACTORY_PATHS.linkedAccounts, async (c) => {
    const caller = await mainComputer(c);
    if (caller instanceof Response) return caller;
    const seen = new Set<string>();
    const people: LinkedPersonRecord[] = [];
    for (const person of await deps.people(caller.ownerId)) {
      if (people.length >= FACTORY_LINKED_ACTORS_LIMIT) break;
      if (seen.has(person.actorId) || !MatrixUserIdSchema.safeParse(person.actorId).success) continue;
      seen.add(person.actorId);
      people.push(person);
    }
    let slack: ReadonlySet<string> = new Set();
    if (deps.slackLinked) {
      try {
        slack = await deps.slackLinked({ ownerId: caller.ownerId, people });
      } catch (error) {
        log(`Slack link lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      }
    }
    const linear = deps.linear ? await deps.linear.statusFor(caller.ownerId, people) : null;
    return c.json(PlatformLinkedAccountsResponseSchema.parse({
      people: people.map((person) => ({
        actorId: person.actorId,
        displayName: person.displayName?.trim().slice(0, 120) || null,
        slack: { linked: slack.has(person.actorId) },
        linear: linear?.get(person.actorId) ?? { status: deps.linear ? "unknown" : "not_connected", displayName: null },
      })),
    }), 200);
  });

  app.post(PLATFORM_FACTORY_PATHS.linearUserLookup, small, async (c) => {
    const caller = await mainComputer(c);
    if (caller instanceof Response) return caller;
    const request = await parse(c, FactoryLinearUserLookupRequestSchema);
    if (!request) return fail(c, "invalid_request", 400);
    if (!deps.linear) return fail(c, "linear_unavailable", 503);
    const result = await deps.linear.lookup(caller.ownerId, request.email);
    if (result.kind === "not_found") return fail(c, "link_not_found", 404);
    if (result.kind === "not_connected") return fail(c, "linear_unavailable", 409);
    if (result.kind === "unavailable") return fail(c, "linear_unavailable", 503);
    return c.json(FactoryLinearUserLookupResponseSchema.parse({
      organizationId: result.organizationId, linearUserId: result.linearUserId, displayName: result.displayName,
    }), 200);
  });

  app.post(PLATFORM_FACTORY_PATHS.githubPermission, small, async (c) => {
    const caller = await mainComputer(c);
    if (caller instanceof Response) return caller;
    const request = await parse(c, FactoryGithubPermissionRequestSchema);
    if (!request) return fail(c, "invalid_request", 400);
    if (!deps.github) return fail(c, "github_unavailable", 503);
    const source = await deps.findRepo(request.repo);
    if (!source || source.ownerClerkUserId !== caller.ownerId) return fail(c, "not_found", 404);
    const permission = await deps.github.permission(source, { login: request.login });
    return c.json(FactoryGithubPermissionResponseSchema.parse({ permission }), 200);
  });

  return { app, limiter };
}

/**
 * Time one listing's directory read may take for its upstream calls (the owner membership checks, then a missing
 * owner email), together, well inside the gateway's ten-second call limit beside the Linear listing deadline.
 */
export const FACTORY_LINKED_ACCOUNTS_CHECK_BUDGET_MS = 4_000;

/**
 * The owner's email if it arrives before `deadline` (epoch ms); null when it does not, or fails. A fetch still
 * running at the deadline keeps going (the email port caches it for the next load) and only logs a failure.
 */
async function ownerEmailBefore(
  ownerEmail: (ownerId: string) => Promise<string | null>,
  ownerId: string,
  deadline: number,
  log: (message: string) => void,
): Promise<string | null> {
  const failed = (error: unknown): null => {
    log(`owner email lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`);
    return null;
  };
  const running = ownerEmail(ownerId).catch(failed);
  const expired = Symbol("expired");
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A cached email resolves in microtasks, ahead of even a zero-delay timer.
  const timeout = new Promise<typeof expired>((resolve) => { timer = setTimeout(() => resolve(expired), Math.max(0, deadline - Date.now())); });
  try {
    const email = await Promise.race([running, timeout]);
    if (email === expired) {
      log("owner email lookup ran out of time; listing without the owner's email");
      return null;
    }
    return email;
  } finally {
    clearTimeout(timer);
  }
}

/** The owner alone (no organizations configured), with an email fetched within the listing budget. */
export function createOwnerOnlyPeopleDirectory(
  ownerEmail: (ownerId: string) => Promise<string | null>,
  options: { checkBudgetMs?: number; log?: (message: string) => void } = {},
): (ownerId: string) => Promise<LinkedPersonRecord[]> {
  const budgetMs = options.checkBudgetMs ?? FACTORY_LINKED_ACCOUNTS_CHECK_BUDGET_MS;
  const log = options.log ?? ((message: string) => console.warn(`[factory-linked-accounts] ${message}`));
  return async (ownerId) => [{
    actorId: ownerId, displayName: null, email: await ownerEmailBefore(ownerEmail, ownerId, Date.now() + budgetMs, log), organizationIds: [],
  }];
}

/**
 * The owner and the active members of the owner's organizations, owner first,
 * deduplicated and capped. Only organizations the owner is still a current
 * member of are read (the freshness check the organization routes use), so a
 * removed owner whose removal webhook is late cannot read the roster. Those
 * checks share one time budget: an organization whose check fails or does not
 * finish in time is left out rather than failing the whole listing. Each
 * person carries every checked organization they are an active member of,
 * including organizations read after the people limit was reached. Profile
 * fields come from the organization projection. A missing owner email is
 * fetched within what remains of the same budget, so a slow Clerk read costs
 * only the owner's Linear match, never the whole listing.
 */
export function createOrganizationPeopleDirectory(ports: {
  listOrganizationIds(ownerId: string): Promise<string[]>;
  isCurrentMember(input: { organizationId: string; actorId: string }): Promise<boolean>;
  listMembers(organizationId: string, page: { limit: number; afterActorId?: string }): Promise<{
    members: Array<{ actorId: string; displayName: string | null; email: string | null }>; nextActorId?: string;
  }>;
  /** Active memberships of these actors in these organizations (both bounded by the caller). */
  listMemberships(input: { organizationIds: readonly string[]; actorIds: readonly string[] }): Promise<Array<{ organizationId: string; actorId: string }>>;
  ownerEmail(ownerId: string): Promise<string | null>;
}, options: { checkBudgetMs?: number; log?: (message: string) => void } = {}): (ownerId: string) => Promise<LinkedPersonRecord[]> {
  const budgetMs = options.checkBudgetMs ?? FACTORY_LINKED_ACCOUNTS_CHECK_BUDGET_MS;
  const log = options.log ?? ((message: string) => console.warn(`[factory-linked-accounts] ${message}`));

  async function currentOrganizations(stored: string[], ownerId: string, deadline: number): Promise<string[]> {
    const current: boolean[] = new Array(stored.length).fill(false);
    let next = 0;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<"expired">((resolve) => { timer = setTimeout(() => resolve("expired"), Math.max(0, deadline - Date.now())); });
    try {
      await Promise.all(Array.from({ length: Math.min(CURRENT_MEMBER_CHECKS, stored.length) }, async () => {
        while (next < stored.length) {
          const index = next++;
          const check = ports.isCurrentMember({ organizationId: stored[index]!, actorId: ownerId }).then(
            (member) => member === true,
            (error: unknown) => {
              log(`membership check failed: ${error instanceof Error ? error.name : "UnknownError"}`);
              return false;
            },
          );
          const outcome = await Promise.race([check, expired]);
          if (outcome === "expired") {
            timedOut = true;
            return;
          }
          current[index] = outcome;
        }
      }));
    } finally {
      clearTimeout(timer);
    }
    if (timedOut) log("membership checks ran out of time; listing the organizations checked so far");
    return stored.filter((_, index) => current[index]);
  }

  return async (ownerId) => {
    const deadline = Date.now() + budgetMs;
    const checked = await currentOrganizations((await ports.listOrganizationIds(ownerId)).slice(0, 100), ownerId, deadline);
    const byActor = new Map<string, { actorId: string; displayName: string | null; email: string | null; organizationIds: string[] }>();
    /** Checked organizations whose member list was not read to the end. */
    const unread: string[] = [];
    for (const organizationId of checked) {
      if (byActor.size > FACTORY_LINKED_ACTORS_LIMIT) {
        unread.push(organizationId);
        continue;
      }
      let after: string | undefined;
      do {
        const page = await ports.listMembers(organizationId, { limit: 100, ...(after ? { afterActorId: after } : {}) });
        for (const member of page.members) {
          const known = byActor.get(member.actorId);
          if (known) known.organizationIds.push(organizationId);
          else byActor.set(member.actorId, { actorId: member.actorId, displayName: member.displayName, email: member.email, organizationIds: [organizationId] });
        }
        after = page.nextActorId;
      } while (after && byActor.size < FACTORY_LINKED_ACTORS_LIMIT + 1);
      if (after) unread.push(organizationId);
    }
    const owner = byActor.get(ownerId) ?? { actorId: ownerId, displayName: null, email: null, organizationIds: [] };
    byActor.delete(ownerId);
    const people = [owner, ...byActor.values()].slice(0, FACTORY_LINKED_ACTORS_LIMIT);
    if (unread.length > 0) {
      // The people limit stopped the roster read early: still give each listed person every checked organization
      // they belong to, so a link in an organization read late (or never paged) is not reported as missing.
      const listed = new Map(people.map((person) => [person.actorId, person]));
      for (const membership of await ports.listMemberships({ organizationIds: unread, actorIds: [...listed.keys()] })) {
        const person = listed.get(membership.actorId);
        if (person && unread.includes(membership.organizationId) && !person.organizationIds.includes(membership.organizationId)) {
          person.organizationIds.push(membership.organizationId);
        }
      }
      for (const person of people) person.organizationIds.sort((a, b) => checked.indexOf(a) - checked.indexOf(b));
    }
    if (!owner.email) owner.email = await ownerEmailBefore(ports.ownerEmail, ownerId, deadline, log);
    return people;
  };
}
