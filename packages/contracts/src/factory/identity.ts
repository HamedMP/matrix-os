/**
 * Employee identity and linked accounts (spec 2730 "Employees", "Who can do what").
 *
 * - Identity: an AI Employee's display name, avatar (generated from the name,
 *   or an uploaded PNG/JPEG/WebP of at most 512 KiB, checked by magic bytes),
 *   title, bio and Linear signature style. The owner edits it; members read it.
 *   Every surface derives the signature, role label and generated avatar with
 *   the helpers here so Slack, Linear and Control Tower agree.
 * - Linked accounts: who in the factory's projects can steer from Slack,
 *   Linear and GitHub, and the owner's manual Linear and GitHub links.
 */
import { z } from "zod/v4";
import { GithubLoginSchema, GithubRepoSchema } from "./ids.js";

// ---------------------------------------------------------------------------
// Identity.

export const FACTORY_AVATAR_MAX_BYTES = 512 * 1024;
export const FactoryAvatarTypeSchema = z.enum(["png", "jpeg", "webp"]);
export type FactoryAvatarType = z.infer<typeof FactoryAvatarTypeSchema>;
export const FACTORY_AVATAR_CONTENT_TYPES: Readonly<Record<FactoryAvatarType, string>> = {
  png: "image/png", jpeg: "image/jpeg", webp: "image/webp",
};

/** The image type from its first bytes, or null when it is not a PNG, JPEG or WebP. Declared content types are never trusted. */
export function sniffAvatarType(bytes: Uint8Array): FactoryAvatarType | null {
  const at = (offset: number, signature: readonly number[]) => signature.every((byte, index) => bytes[offset + index] === byte);
  if (bytes.length >= 8 && at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (bytes.length >= 3 && at(0, [0xff, 0xd8, 0xff])) return "jpeg";
  // RIFF....WEBP
  if (bytes.length >= 12 && at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return "webp";
  return null;
}

export const EmployeeTitleSchema = z.string().trim().max(60);
export const EmployeeBioSchema = z.string().trim().max(280);
/** How replies are signed in Linear: "Ada · Engineer" (default), "Ada · Staff engineer" (title), or "Ada". */
export const SignatureStyleSchema = z.enum(["name_role", "name_title", "name"]);
export type SignatureStyle = z.infer<typeof SignatureStyleSchema>;
export const DEFAULT_SIGNATURE_STYLE: SignatureStyle = "name_role";

/** An avatar etag: the first 32 hex characters of the image's SHA-256. */
export const AvatarEtagSchema = z.string().regex(/^[a-f0-9]{32}$/);
export const FactoryEmployeeAvatarSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("generated") }),
  z.strictObject({
    kind: z.literal("uploaded"),
    etag: AvatarEtagSchema,
    /** True once the platform serves this image for Slack; until then Slack shows the app icon. */
    slackReady: z.boolean(),
  }),
]);
export type FactoryEmployeeAvatar = z.infer<typeof FactoryEmployeeAvatarSchema>;

/** `PATCH /api/factory/employees/:employeeId/identity` (owner). Empty title or bio clears it. */
export const UpdateEmployeeIdentityBodySchema = z.strictObject({
  baseRevision: z.number().int().min(1),
  name: z.string().trim().min(1).max(60).optional(),
  title: EmployeeTitleSchema.nullable().optional(),
  bio: EmployeeBioSchema.nullable().optional(),
  signatureStyle: SignatureStyleSchema.optional(),
}).refine((value) => value.name !== undefined || value.title !== undefined || value.bio !== undefined || value.signatureStyle !== undefined,
  "Change at least one field");
export type UpdateEmployeeIdentityBody = z.infer<typeof UpdateEmployeeIdentityBodySchema>;

/** "engineer" → "Engineer", "code-reviewer" → "Code reviewer". */
export function employeeRoleLabel(roleId: string | null | undefined): string {
  const words = (roleId ?? "").split("-").filter(Boolean);
  if (words.length === 0) return "Employee";
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export interface EmployeeSignatureInput {
  name: string;
  title?: string | null;
  signatureStyle?: SignatureStyle | null;
  roles?: ReadonlyArray<{ roleId: string }>;
}

/** The Linear signature: "Name · Role" by default; the title style falls back to the role without a title. */
export function employeeSignature(employee: EmployeeSignatureInput): string {
  const name = employee.name.trim() || "Employee";
  const style = employee.signatureStyle ?? DEFAULT_SIGNATURE_STYLE;
  if (style === "name") return name;
  const role = employeeRoleLabel(employee.roles?.[0]?.roleId);
  const title = employee.title?.trim();
  return `${name} · ${style === "name_title" && title ? title : role}`;
}

/** Up to two initials for the generated avatar ("Ada Lovelace" → "AL", "rex" → "R"). */
export function employeeInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0]!, words[words.length - 1]!] : words;
  const initials = letters.map((word) => Array.from(word)[0] ?? "").join("").toUpperCase();
  return initials || "?";
}

/** A stable hue (0-359) for the generated avatar, so a name always gets the same color. */
export function employeeAvatarHue(name: string): number {
  let hash = 0;
  for (const char of name.trim().toLowerCase()) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return hash % 360;
}

// ---------------------------------------------------------------------------
// Linked accounts (Control Tower "Linked accounts").

export const MatrixUserIdSchema = z.string().regex(/^user_[A-Za-z0-9_-]{1,123}$/);
export const LinkedPersonParamsSchema = z.strictObject({ userId: MatrixUserIdSchema });

export const SlackLinkStatusSchema = z.enum(["linked", "not_linked", "unknown"]);
/** `matched`: by email; `manual`: the owner's override; `not_connected`: no Linear workspace for the factory yet. */
export const LinearLinkStatusSchema = z.enum(["matched", "manual", "not_matched", "not_connected", "unknown"]);
/** `writer`: write, maintain or admin on every factory repo; `no_write`: a linked login without it. */
export const GithubLinkStatusSchema = z.enum(["writer", "no_write", "not_linked", "unknown"]);

export const LinkedPersonSchema = z.strictObject({
  userId: MatrixUserIdSchema,
  name: z.string().min(1).max(120),
  role: z.enum(["owner", "member"]),
  /** The caller. */
  self: z.boolean(),
  /** Whether the caller may change this person's links (the owner for anyone, a member only for themselves). */
  canEdit: z.boolean(),
  slack: z.strictObject({ status: SlackLinkStatusSchema }),
  linear: z.strictObject({ status: LinearLinkStatusSchema, displayName: z.string().max(120).nullable() }),
  github: z.strictObject({ status: GithubLinkStatusSchema, login: GithubLoginSchema.nullable() }),
});
export type LinkedPerson = z.infer<typeof LinkedPersonSchema>;

export const LINKED_PEOPLE_LIMIT = 200;
export const LinkedAccountsResponseSchema = z.strictObject({
  people: z.array(LinkedPersonSchema).max(LINKED_PEOPLE_LIMIT),
  /** Factory repos the GitHub check ran against. */
  repos: z.array(GithubRepoSchema).max(16),
  /** False when the platform could not be asked: Slack and Linear statuses are `unknown`. */
  platformReachable: z.boolean(),
});
export type LinkedAccountsResponse = z.infer<typeof LinkedAccountsResponseSchema>;

export const LinkedPersonResponseSchema = z.strictObject({ person: LinkedPersonSchema });

/** `PUT /api/factory/linked-accounts/:userId/github`: the person (or the owner) sets a login; null removes it. */
export const SetGithubLinkBodySchema = z.strictObject({ login: GithubLoginSchema.refine((login) => !login.endsWith("[bot]")).nullable() });
/** `PUT /api/factory/linked-accounts/:userId/linear` (owner): a member's Linear user by email; null removes the override. */
export const SetLinearLinkBodySchema = z.strictObject({ email: z.email().max(320).nullable() });

export const SLACK_LINK_INSTRUCTIONS =
  "In Slack, send the Matrix app a direct message that says connect, then open the private link it replies with.";
export const LINEAR_MATCH_EXPLANATION =
  "Linear users match a Matrix person by the email on both accounts. If the emails differ, the owner can pick the Linear user here.";

// ---------------------------------------------------------------------------
// Platform pieces (runtime token of the owner's main computer).

/** `PUT /internal/factory/employee-avatars/:employeeId` answer: the public, unguessable, cacheable URL. */
export const FactoryAvatarPutResponseSchema = z.strictObject({ url: z.url({ protocol: /^https$/ }).max(500) });
/** The token in a public avatar URL. */
export const FactoryAvatarTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const FACTORY_LINKED_ACTORS_LIMIT = LINKED_PEOPLE_LIMIT;
export const PlatformLinkedPersonSchema = z.strictObject({
  actorId: MatrixUserIdSchema,
  displayName: z.string().max(120).nullable(),
  slack: z.strictObject({ linked: z.boolean() }),
  linear: z.strictObject({ status: z.enum(["matched", "not_matched", "not_connected", "unknown"]), displayName: z.string().max(120).nullable() }),
});
/** `GET /internal/factory/linked-accounts`: the owner and the active members of the owner's organizations. */
export const PlatformLinkedAccountsResponseSchema = z.strictObject({
  people: z.array(PlatformLinkedPersonSchema).max(FACTORY_LINKED_ACTORS_LIMIT),
});
export type PlatformLinkedAccountsResponse = z.infer<typeof PlatformLinkedAccountsResponseSchema>;

/** `POST /internal/factory/linear/user-lookup`: one Linear user in the owner's workspace by email. */
export const FactoryLinearUserLookupRequestSchema = z.strictObject({ email: z.email().max(320) });
export const FactoryLinearUserLookupResponseSchema = z.strictObject({
  organizationId: z.string().min(1).max(128),
  linearUserId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  displayName: z.string().min(1).max(120),
});

/** `POST /internal/factory/github/permission`: a login's permission on one of the owner's linked repos. */
export const FactoryGithubPermissionRequestSchema = z.strictObject({ repo: GithubRepoSchema, login: GithubLoginSchema });
export const FactoryGithubPermissionResponseSchema = z.strictObject({
  permission: z.enum(["admin", "maintain", "write", "triage", "read", "none"]).nullable(),
});
