/**
 * Linked accounts (spec 2730 "Who can do what"): for the owner and every
 * member of the factory's projects, whether they can steer from Slack
 * (`slack_employee_links` on the platform), Linear (email match on the
 * platform, or the owner's manual link here) and GitHub (a login linked here,
 * verified for write access on the factory repos through the platform).
 *
 * People come from the platform's list of the owner's organization members,
 * narrowed here to those with project access (spec 2689). Without the
 * platform the list is the owner and the caller, with Slack and Linear
 * `unknown`. A member may change only their own GitHub login; manual Linear
 * links are the owner's.
 */
import {
  FactoryError, LINKED_PEOPLE_LIMIT,
  type FactoryErrorCode, type LinkedAccountsResponse, type LinkedPerson, type PlatformLinkedAccountsResponse,
} from "@matrix-os/contracts/factory";
import type { FactoryCaller } from "../coordinator/types.js";
import type { FactoryRegistry } from "../files/registry.js";
import type { FactoryRepository, PersonLinkRow } from "../store/repository.js";
import type { FactoryIdentityPlatform, GithubPermission } from "./platform-client.js";

const WRITERS: ReadonlySet<GithubPermission> = new Set(["admin", "maintain", "write"]);
const MAX_FACTORIES = 32;
const MAX_REPOS = 16;
const USER_ID = /^user_[A-Za-z0-9_-]{1,123}$/;

export interface LinkedAccountsService {
  list(caller: FactoryCaller): Promise<LinkedAccountsResponse>;
  setGithub(caller: FactoryCaller, userId: string, login: string | null): Promise<LinkedPerson>;
  setLinear(caller: FactoryCaller, userId: string, email: string | null): Promise<LinkedPerson>;
}

export interface LinkedAccountsDeps {
  ownerId: string;
  store: Pick<FactoryRepository, "listPersonLinks" | "setGithubLink" | "setLinearLink">;
  registry: Pick<FactoryRegistry, "listFactories" | "getFactory">;
  /** The owner's project id for a factory file's project slug. */
  resolveProject(slug: string): Promise<string | null>;
  /** Project ids a Matrix user may steer ("all" for the owner). */
  projectIds(userId: string): Promise<readonly string[] | "all">;
  /** Null without platform settings (local test mode). */
  platform: FactoryIdentityPlatform | null;
  log?(message: string): void;
}

function fail(code: FactoryErrorCode, status: number): never {
  throw new FactoryError(code, status);
}

export function createLinkedAccountsService(deps: LinkedAccountsDeps): LinkedAccountsService {
  const log = deps.log ?? ((message: string) => console.warn(`[factory-links] ${message}`));

  async function factoryScope(): Promise<{ projectIds: string[]; repos: string[] }> {
    const projectIds = new Set<string>();
    const repos = new Map<string, string>();
    for (const summary of (await deps.registry.listFactories()).slice(0, MAX_FACTORIES)) {
      const served = await deps.registry.getFactory(summary.id);
      if (!served) continue;
      const projectId = await deps.resolveProject(served.definition.project);
      if (projectId) projectIds.add(projectId);
      if (repos.size < MAX_REPOS) repos.set(served.definition.repo.toLowerCase(), served.definition.repo);
    }
    return { projectIds: [...projectIds], repos: [...repos.values()].sort() };
  }

  async function inProject(userId: string, projectIds: readonly string[]): Promise<boolean> {
    if (userId === deps.ownerId) return true;
    try {
      const allowed = await deps.projectIds(userId);
      return allowed === "all" || allowed.some((id) => projectIds.includes(id));
    } catch (error) {
      // Fail closed: someone whose access cannot be decided is not listed and cannot be linked.
      log(`project access lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      return false;
    }
  }

  function view(input: {
    userId: string; name: string | null; caller: FactoryCaller; link: PersonLinkRow | undefined;
    platform: PlatformLinkedAccountsResponse["people"][number] | undefined; platformReachable: boolean;
  }): LinkedPerson {
    const { userId, caller, link } = input;
    const owner = userId === deps.ownerId;
    const linear: LinkedPerson["linear"] = link?.linear_user_id
      ? { status: "manual", displayName: link.linear_display_name ?? null }
      : input.platform ? { status: input.platform.linear.status, displayName: input.platform.linear.displayName }
      : { status: input.platformReachable ? "not_matched" : "unknown", displayName: null };
    const github: LinkedPerson["github"] = !link?.github_login
      ? { status: "not_linked", login: null }
      : { status: link.github_permission === null ? "unknown" : link.github_writer ? "writer" : "no_write", login: link.github_login };
    return {
      userId, role: owner ? "owner" : "member", self: userId === caller.userId, canEdit: caller.owner || userId === caller.userId,
      name: (input.name?.trim() || (owner ? "Owner" : userId)).slice(0, 120),
      slack: { status: input.platform ? (input.platform.slack.linked ? "linked" : "not_linked") : input.platformReachable ? "not_linked" : "unknown" },
      linear, github,
    };
  }

  async function people(caller: FactoryCaller): Promise<LinkedAccountsResponse> {
    const scope = await factoryScope();
    if (!caller.owner && !(await inProject(caller.userId, scope.projectIds))) fail("not_a_member", 403);
    const fromPlatform = deps.platform ? await deps.platform.linkedAccounts() : null;
    const byId = new Map((fromPlatform?.people ?? []).map((person) => [person.actorId, person]));
    const candidates = new Set<string>([deps.ownerId, caller.userId, ...byId.keys()]);
    const ids: string[] = [];
    for (const userId of candidates) {
      if (!USER_ID.test(userId) || ids.length >= LINKED_PEOPLE_LIMIT) continue;
      if (await inProject(userId, scope.projectIds)) ids.push(userId);
    }
    const links = new Map((await deps.store.listPersonLinks(ids)).map((row) => [row.user_id, row]));
    const list = ids.map((userId) => view({
      userId, caller, link: links.get(userId), platform: byId.get(userId), platformReachable: fromPlatform !== null,
      name: byId.get(userId)?.displayName ?? null,
    })).sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === "owner" ? -1 : 1));
    return { people: list, repos: scope.repos, platformReachable: fromPlatform !== null };
  }

  /**
   * The answer to a saved change, built from the target `requireTarget` already checked and its saved
   * row: a platform that is down or no longer lists the person never turns a saved change into an error.
   */
  async function person(caller: FactoryCaller, userId: string): Promise<LinkedPerson> {
    const fromPlatform = deps.platform ? await deps.platform.linkedAccounts() : null;
    const platform = fromPlatform?.people.find((entry) => entry.actorId === userId);
    const [link] = await deps.store.listPersonLinks([userId]);
    return view({ userId, caller, link, platform, platformReachable: fromPlatform !== null, name: platform?.displayName ?? null });
  }

  /** The target must be the owner or a member of the factory's projects. */
  async function requireTarget(userId: string): Promise<{ repos: string[] }> {
    const scope = await factoryScope();
    if (!USER_ID.test(userId) || !(await inProject(userId, scope.projectIds))) fail("not_found", 404);
    return { repos: scope.repos };
  }

  return {
    list: (caller) => people(caller),
    async setGithub(caller, userId, login) {
      if (!caller.owner && caller.userId !== userId) fail("forbidden", 403);
      const { repos } = await requireTarget(userId);
      if (login === null) {
        await deps.store.setGithubLink(userId, null);
        return person(caller, userId);
      }
      // The weakest answer across the factory repos is the one recorded; no repo means no write access to verify.
      const answers: Array<GithubPermission | null> = [];
      if (repos.length > 0 && !deps.platform) fail("github_unavailable", 503);
      for (const repo of repos) {
        const result = await deps.platform!.githubPermission(repo, login);
        if (!result.ok) fail("github_unavailable", 503);
        answers.push(result.permission);
      }
      const weakest = answers.find((answer) => answer === null || !WRITERS.has(answer));
      const writer = answers.length > 0 && weakest === undefined;
      const permission = weakest !== undefined ? weakest : answers[0] ?? null;
      await deps.store.setGithubLink(userId, { login, permission, writer, by: caller.actor });
      return person(caller, userId);
    },
    async setLinear(caller, userId, email) {
      if (!caller.owner) fail("owner_only", 403);
      await requireTarget(userId);
      if (email === null) {
        await deps.store.setLinearLink(userId, null);
        return person(caller, userId);
      }
      if (!deps.platform) fail("linear_unavailable", 503);
      const found = await deps.platform!.linearUserLookup(email);
      if (!found.ok) fail(found.code, found.code === "link_not_found" ? 404 : 503);
      await deps.store.setLinearLink(userId, {
        organizationId: found.organizationId, linearUserId: found.linearUserId, displayName: found.displayName, by: caller.actor,
      });
      return person(caller, userId);
    },
  };
}
