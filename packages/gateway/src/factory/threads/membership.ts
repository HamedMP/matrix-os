/**
 * Who counts as a project member (spec 2730 "Who can do what"). A Matrix user
 * is a member when they have access to the factory's project (spec 2689);
 * Slack users map through `slack_employee_links`, Linear users by email to
 * organization members, GitHub users by the login linked on a Matrix profile.
 * Everyone else is "anyone else": their text reaches agents as information only.
 *
 * The lookups are a port the integrator binds to the real directories
 * (`server/factory-members.ts`). GitHub authors also count as members of the
 * factory's project when the platform found write, maintain or admin
 * permission on its repo (`repoWriter`). A GitHub login or Linear user that a
 * person linked in Control Tower ("Linked accounts") maps to that person; a
 * linked GitHub login maps only while the webhook reports current write access.
 */
import type { ThreadChannel } from "@matrix-os/contracts/factory";

export type FactoryIdentity =
  | { kind: "matrix"; userId: string; name?: string | null }
  | { kind: "slack"; userId: string; teamId?: string | null; name?: string | null }
  | { kind: "linear"; userId: string; email?: string | null; name?: string | null }
  /** `repoWriter`: the platform found write, maintain or admin permission on the factory's repo for this login. */
  | { kind: "github"; login: string; repoWriter?: boolean; name?: string | null };

export interface FactoryMemberDirectory {
  /** Whether a Matrix user may steer runs on this project (the owner always may). */
  isProjectMember(projectId: string, userId: string): Promise<boolean>;
  /** The Matrix user id linked to a Slack user (`slack_employee_links.actor_id`), or null. */
  userForSlack?(slackUserId: string, teamId: string | null): Promise<string | null>;
  /** The Matrix user id of an organization member with this email, or null. */
  userForEmail?(email: string): Promise<string | null>;
  /** The owner's manual link for a Linear user whose email matched no one (Control Tower "Linked accounts"), or null. */
  userForLinearUser?(linearUserId: string): Promise<string | null>;
  /** The Matrix user id whose profile links this GitHub login, or null. */
  userForGithubLogin?(login: string): Promise<string | null>;
  /** A display name for a Matrix user. */
  displayName?(userId: string): Promise<string | null>;
}

export interface ResolvedFactoryAuthor {
  /** Board actor for members (`user:<id>`), else `external:<channel>:<id>`. */
  author: string;
  authorName: string;
  member: boolean;
  userId: string | null;
}

const SAFE_ID = /[^A-Za-z0-9_.:@-]/g;
const EXTERNAL_CHANNEL: Record<FactoryIdentity["kind"], "slack" | "linear" | "github" | null> = {
  matrix: null, slack: "slack", linear: "linear", github: "github",
};

function safeId(value: string, max: number): string {
  return value.replace(SAFE_ID, "_").slice(0, max) || "unknown";
}

function cleanName(value: string | null | undefined, fallback: string): string {
  const trimmed = (value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 120);
  return trimmed || fallback.slice(0, 120);
}

export interface FactoryMembership {
  resolve(projectId: string | null, identity: FactoryIdentity): Promise<ResolvedFactoryAuthor>;
}

export function createFactoryMembership(directory: FactoryMemberDirectory, log: (message: string, error?: unknown) => void = defaultLog): FactoryMembership {
  async function mappedUser(identity: FactoryIdentity): Promise<string | null> {
    switch (identity.kind) {
      case "matrix": return identity.userId;
      case "slack": return directory.userForSlack ? directory.userForSlack(identity.userId, identity.teamId ?? null) : null;
      case "linear": {
        const byEmail = identity.email && directory.userForEmail ? await directory.userForEmail(identity.email.trim().toLowerCase()) : null;
        return byEmail ?? (directory.userForLinearUser ? directory.userForLinearUser(identity.userId) : null);
      }
      // A linked login speaks for its person only while the platform still reports current write access on the repo.
      case "github": return identity.repoWriter === true && directory.userForGithubLogin ? directory.userForGithubLogin(identity.login) : null;
    }
  }

  return {
    async resolve(projectId, identity) {
      let userId: string | null = null;
      let member = false;
      try {
        userId = await mappedUser(identity);
        member = Boolean(userId && projectId && await directory.isProjectMember(projectId, userId));
      } catch (error) {
        // A failed lookup must never grant command rights: treat the author as a non-member.
        log("member lookup failed; treating the author as a non-member", error);
        member = false;
      }
      const rawId = identity.kind === "github" ? identity.login : identity.userId;
      let name = identity.name ?? null;
      if (member && userId && directory.displayName) {
        try {
          name = (await directory.displayName(userId)) ?? name;
        } catch (error) {
          log("display name lookup failed", error);
        }
      }
      if (member && userId) return { author: `user:${safeId(userId, 190)}`, authorName: cleanName(name, userId), member: true, userId };
      const channel = EXTERNAL_CHANNEL[identity.kind];
      // An unmapped or non-member Matrix user is still a person, but steers nothing.
      const author = channel ? `external:${channel}:${safeId(rawId, 160)}` : `user:${safeId(rawId, 190)}`;
      // Someone who can write to the factory's repo is a member of that factory's project, without a Matrix user.
      const repoMember = identity.kind === "github" && identity.repoWriter === true && Boolean(projectId);
      return { author, authorName: cleanName(name, rawId), member: repoMember, userId };
    },
  };
}

/** The label the runner puts in front of a message typed into an agent (spec "Handling" 3). */
export function agentMessageLabel(input: { authorName: string; channel: ThreadChannel; member: boolean }): string {
  const channelName: Record<ThreadChannel, string> = {
    chat: "the card chat", control_tower: "Control Tower", slack: "Slack", linear: "Linear", github: "GitHub",
  };
  return input.member
    ? `[Message from ${input.authorName} via ${channelName[input.channel]}]`
    : `[Comment from ${input.authorName}, not a project member]`;
}

function defaultLog(message: string, error?: unknown): void {
  console.warn(`[factory-threads] ${message}`, error instanceof Error ? error.name : "");
}
