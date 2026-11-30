/**
 * Who counts as a project member of the factory (spec 2730 "Who can do what"),
 * bound to the real directories on the owner's main computer.
 *
 * - Matrix users: a member has access to the factory's project through spec
 *   2689 organization project access, decided by the collaboration capability
 *   evaluator on the owner's personal project scope (shared, current
 *   organization member, contributor actions). Viewers (an archived project
 *   narrows access to viewer actions) read nothing and steer nothing here.
 * - Slack: the platform resolves `slack_employee_links` and forwards the
 *   Matrix actor id (or null) with each event; that actor then goes through
 *   the same project check.
 * - Linear: likewise, the platform maps the author (the owner's own Linear
 *   user, or a teammate by email to a member of the owner's organizations)
 *   and forwards the Matrix actor id (or null).
 *   A Linear user the platform could not match maps through the owner's manual
 *   link (Control Tower "Linked accounts").
 * - GitHub: the platform forwards the comment author's permission on the
 *   repository; write, maintain or admin counts as a member of the run's
 *   project (thread membership). A login a person linked in Control Tower and
 *   that was verified for write access maps to that person.
 *
 * Every lookup fails closed: an unavailable policy denies (and routes answer
 * a server error), never grants.
 */
import type { CollaborationCapabilityAction } from "@matrix-os/contracts";
import type { Kysely } from "kysely";
import type { ChatRepository } from "../chat/repository.js";
import { CollaborationCapabilityEvaluator } from "../collaboration/capability-evaluator.js";
import type { OwnerCollaborationDatabase } from "../collaboration/database.js";
import type { GatewayCollaborationRuntime } from "../collaboration/wiring.js";
import type { ProjectSlugLookup } from "../factory/coordinator/index.js";
import type { FactoryMemberDirectory } from "../factory/threads/membership.js";
import { SAFE_PRINCIPAL_USER_ID } from "../request-principal.js";

/** The contributor action that steering an AI Employee corresponds to. */
const STEER_ACTION: CollaborationCapabilityAction = "ai.submit";
/** Shared project scopes considered per owner; more is a misconfiguration, not a reason to scan without bound. */
export const FACTORY_MEMBER_SCOPE_LIMIT = 256;
/** Short enough that a revoked member stops steering quickly (organization evidence lives 20 s). */
export const FACTORY_MEMBER_CACHE_TTL_MS = 10_000;
export const FACTORY_MEMBER_CACHE_MAX = 256;

export interface FactoryCollaborationAccess {
  /** The owner collaboration database (the owner Chat database). */
  db: Kysely<OwnerCollaborationDatabase>;
  /** `CollaborationCapabilityEvaluator.decide`: the deny-wins spec 2689 decision. */
  decide(input: { scopeId: string; actorId: string }): Promise<{ actions: ReadonlySet<CollaborationCapabilityAction> }>;
}

/** Project access over the owner's collaboration runtime; null when collaboration is not running on this computer. */
export function factoryCollaborationAccess(
  runtime: Pick<GatewayCollaborationRuntime, "capabilities" | "organizationPrecondition"> | null,
  /** The owner Chat repository: its database is the owner collaboration database. */
  chat: Pick<ChatRepository, "kysely"> | null,
): FactoryCollaborationAccess | null {
  if (!runtime || !chat) return null;
  const db = chat.kysely as unknown as Kysely<OwnerCollaborationDatabase>;
  const evaluator = new CollaborationCapabilityEvaluator({ db, grants: runtime.capabilities, organizationPrecondition: runtime.organizationPrecondition });
  return { db, decide: (input) => evaluator.decide(input) };
}

export interface FactoryMembersInput {
  ownerId: string;
  /** Null when collaboration is not set up on this computer: only the owner is a member. */
  collaboration: FactoryCollaborationAccess | null;
  projects: ProjectSlugLookup;
  runs: { getRun(runId: string): Promise<{ project_id: string } | undefined> };
  /** Matrix user whose profile links this GitHub login; omitted means none is known. */
  userForGithubLogin?(login: string): Promise<string | null>;
  /** Matrix user the owner manually linked to this Linear user; omitted means none is known. */
  userForLinearUser?(linearUserId: string): Promise<string | null>;
  now?(): number;
  log(message: string, error?: unknown): void;
}

export interface FactoryMembers {
  /** Project ids a non-owner may steer (the coordinator's access port). */
  memberProjects(userId: string): Promise<string[]>;
  /** Whether a Matrix user may steer runs on a project; the owner always may. */
  isProjectMember(projectId: string, userId: string | null): Promise<boolean>;
  /** The same check by the factory file's project slug. */
  isMemberOfProjectSlug(userId: string | null, projectSlug: string): Promise<boolean>;
  /** Kernel `factory_message`: runs by their project, an employee's direct thread only by the owner. */
  canReach(userId: string, target: { runId: string } | { employeeId: string }): Promise<boolean>;
  /** The thread membership directory. */
  directory: FactoryMemberDirectory;
}

export function createFactoryMembers(input: FactoryMembersInput): FactoryMembers {
  const { ownerId } = input;
  const now = input.now ?? Date.now;
  const cache = new Map<string, { projects: string[]; expiresAt: number }>();

  async function lookup(userId: string): Promise<string[]> {
    const collaboration = input.collaboration;
    if (!collaboration) return [];
    const scopes = await collaboration.db.selectFrom("collaboration_scopes").select(["id", "resource_id"])
      .where("owner_type", "=", "personal").where("owner_id", "=", ownerId).where("kind", "=", "project")
      .where("membership_mode", "=", "direct").where("lifecycle", "=", "shared").where("deleted_at", "is", null)
      .orderBy("resource_id").limit(FACTORY_MEMBER_SCOPE_LIMIT)
      .execute();
    const projects: string[] = [];
    for (const scope of scopes) {
      const decision = await collaboration.decide({ scopeId: scope.id, actorId: userId });
      if (decision.actions.has(STEER_ACTION)) projects.push(scope.resource_id);
    }
    return projects;
  }

  async function memberProjects(userId: string): Promise<string[]> {
    if (userId === ownerId || !SAFE_PRINCIPAL_USER_ID.test(userId)) return [];
    const cached = cache.get(userId);
    if (cached && cached.expiresAt > now()) return [...cached.projects];
    cache.delete(userId);
    const projects = await lookup(userId);
    while (cache.size >= FACTORY_MEMBER_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    cache.set(userId, { projects, expiresAt: now() + FACTORY_MEMBER_CACHE_TTL_MS });
    return [...projects];
  }

  async function isProjectMember(projectId: string, userId: string | null): Promise<boolean> {
    if (!userId) return false;
    if (userId === ownerId) return true;
    return (await memberProjects(userId)).includes(projectId);
  }

  async function projectIdForSlug(projectSlug: string): Promise<string | null> {
    const found = await input.projects.getProject(projectSlug, { type: "user", id: ownerId });
    return found.ok ? found.project.id : null;
  }

  async function isMemberOfProjectSlug(userId: string | null, projectSlug: string): Promise<boolean> {
    if (!userId) return false;
    if (userId === ownerId) return true;
    const projectId = await projectIdForSlug(projectSlug);
    return projectId ? isProjectMember(projectId, userId) : false;
  }

  return {
    memberProjects,
    isProjectMember,
    isMemberOfProjectSlug,
    async canReach(userId, target) {
      if (userId === ownerId) return true;
      if (!("runId" in target)) return false;
      const run = await input.runs.getRun(target.runId);
      return run ? isProjectMember(run.project_id, userId) : false;
    },
    directory: {
      isProjectMember: (projectId, userId) => isProjectMember(projectId, userId),
      async userForGithubLogin(login) {
        return input.userForGithubLogin ? input.userForGithubLogin(login) : null;
      },
      async userForLinearUser(linearUserId) {
        return input.userForLinearUser ? input.userForLinearUser(linearUserId) : null;
      },
    },
  };
}
