/**
 * Pure derivations for employee identity and linked accounts (spec 2730
 * "Employees", "Who can do what"): the client-side avatar precheck, the
 * signature preview, status chips and the "who can steer from where" summary.
 * Shared by components and tests.
 */
import {
  FACTORY_AVATAR_MAX_BYTES, employeeSignature,
  type FactoryEmployee, type GithubLinkStatusSchema, type LinearLinkStatusSchema, type LinkedPerson, type SignatureStyle,
  type SlackLinkStatusSchema,
} from "@matrix-os/contracts/factory/client";
import type { z } from "zod/v4";
import type { Semantic } from "./model.js";

// ---------------------------------------------------------------------------
// Identity.

export const IDENTITY_LIMITS = { name: 60, title: 60, bio: 280 } as const;
export const AVATAR_ACCEPT = "image/png,image/jpeg,image/webp";
const AVATAR_TYPES: ReadonlySet<string> = new Set(AVATAR_ACCEPT.split(","));

export type AvatarFileProblem = "type" | "size" | "empty";

export const AVATAR_PROBLEM_COPY: Record<AvatarFileProblem, string> = {
  type: "Use a PNG, JPEG or WebP image.",
  size: "Use an image of at most 512 KB.",
  empty: "That file is empty.",
};

/** The quick check before upload; the gateway still checks the image's bytes. */
export function avatarFileProblem(file: Pick<File, "type" | "size">): AvatarFileProblem | null {
  if (!AVATAR_TYPES.has(file.type)) return "type";
  if (file.size === 0) return "empty";
  if (file.size > FACTORY_AVATAR_MAX_BYTES) return "size";
  return null;
}

export const SIGNATURE_STYLE_LABEL: Record<SignatureStyle, string> = {
  name_role: "Name and role",
  name_title: "Name and title",
  name: "Name only",
};

export interface IdentityDraft {
  name: string;
  title: string;
  bio: string;
  signatureStyle: SignatureStyle;
}

export function identityDraft(employee: Pick<FactoryEmployee, "name" | "title" | "bio" | "signatureStyle">): IdentityDraft {
  return { name: employee.name, title: employee.title ?? "", bio: employee.bio ?? "", signatureStyle: employee.signatureStyle };
}

/** Only the fields that changed, trimmed; an empty title or bio clears it. Null when nothing changed or the name is empty. */
export function identityPatch(employee: Pick<FactoryEmployee, "name" | "title" | "bio" | "signatureStyle">, draft: IdentityDraft):
  { name?: string; title?: string | null; bio?: string | null; signatureStyle?: SignatureStyle } | null {
  const name = draft.name.trim();
  if (!name) return null;
  const title = draft.title.trim() || null;
  const bio = draft.bio.trim() || null;
  const patch = {
    ...(name !== employee.name ? { name } : {}),
    ...(title !== employee.title ? { title } : {}),
    ...(bio !== employee.bio ? { bio } : {}),
    ...(draft.signatureStyle !== employee.signatureStyle ? { signatureStyle: draft.signatureStyle } : {}),
  };
  return Object.keys(patch).length > 0 ? patch : null;
}

export const SAMPLE_REPLY = "Pushed the fix and updated the tests. Ready for review.";

/** How the employee appears in Slack (display name) and Linear (signed reply), from the draft being edited. */
export function signaturePreview(draft: IdentityDraft, roles: FactoryEmployee["roles"]): { slackName: string; linearSignature: string; linearReply: string } {
  const name = draft.name.trim() || "Employee";
  const linearSignature = employeeSignature({ name, title: draft.title, signatureStyle: draft.signatureStyle, roles });
  return { slackName: name, linearSignature, linearReply: `${SAMPLE_REPLY}\n\n— ${linearSignature}` };
}

// ---------------------------------------------------------------------------
// Linked accounts.

export interface LinkChip { label: string; semantic: Semantic }

export const SLACK_CHIP: Record<z.infer<typeof SlackLinkStatusSchema>, LinkChip> = {
  linked: { label: "Linked", semantic: "success" },
  not_linked: { label: "Not linked", semantic: "warning" },
  unknown: { label: "Unknown", semantic: "neutral" },
};

export const LINEAR_CHIP: Record<z.infer<typeof LinearLinkStatusSchema>, LinkChip> = {
  matched: { label: "Matched by email", semantic: "success" },
  manual: { label: "Linked by owner", semantic: "success" },
  not_matched: { label: "No match", semantic: "warning" },
  not_connected: { label: "Not connected", semantic: "neutral" },
  unknown: { label: "Unknown", semantic: "neutral" },
};

export const GITHUB_CHIP: Record<z.infer<typeof GithubLinkStatusSchema>, LinkChip> = {
  writer: { label: "Can write", semantic: "success" },
  no_write: { label: "No write access", semantic: "danger" },
  not_linked: { label: "Not linked", semantic: "warning" },
  unknown: { label: "Unknown", semantic: "neutral" },
};

export type SteerChannel = "slack" | "linear" | "github";

/** Where a person's messages count as a project member's (Control Tower and Matrix Chat always do). */
export function steerChannels(person: Pick<LinkedPerson, "slack" | "linear" | "github">): SteerChannel[] {
  const channels: SteerChannel[] = [];
  if (person.slack.status === "linked") channels.push("slack");
  if (person.linear.status === "matched" || person.linear.status === "manual") channels.push("linear");
  if (person.github.status === "writer") channels.push("github");
  return channels;
}

const CHANNEL_NAME: Record<SteerChannel, string> = { slack: "Slack", linear: "Linear", github: "GitHub" };

export function steerSummary(person: Pick<LinkedPerson, "slack" | "linear" | "github">): string {
  const names = ["Control Tower", "Chat", ...steerChannels(person).map((channel) => CHANNEL_NAME[channel])];
  return `Steers from ${names.length > 2 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join(" and ")}`;
}

/** Owner first, then the caller, then by name. */
export function orderLinkedPeople(people: readonly LinkedPerson[]): LinkedPerson[] {
  const rank = (person: LinkedPerson) => (person.role === "owner" ? 0 : person.self ? 1 : 2);
  return [...people].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** Whether any person still needs a fix the caller can make. */
export function fixableCount(people: readonly LinkedPerson[]): number {
  return people.filter((person) => person.canEdit && (person.slack.status === "not_linked" || person.linear.status === "not_matched"
    || person.github.status === "not_linked" || person.github.status === "no_write")).length;
}
