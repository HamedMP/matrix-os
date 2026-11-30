/**
 * Platform factory routes (spec 2730 "Platform pieces"). The platform is
 * stateless for factory data: it relays, mints scoped GitHub tokens, receives
 * provider webhooks and provisions factory computers. Runtime-token routes
 * carry `authorization: Bearer`, `x-matrix-machine-id` and `x-matrix-runtime-slot`.
 */
import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "../primitives.js";
import { FactoryClientKeySchema, FactorySlugSchema, GithubRepoSchema, LinearIdentifierSchema, SlackChannelIdSchema, SlackTsSchema } from "./ids.js";
import { FactoryRelayMessageSchema } from "./messages.js";
import { AccessSourceSchema, IsoTimestampSchema, boundedText } from "./records.js";

export const PLATFORM_FACTORY_PATHS = {
  relay: "/internal/factory/relay",
  githubToken: "/internal/factory/github-token",
  githubWebhook: "/webhooks/factory/github",
  linearWebhook: "/webhooks/factory/linear",
  linearActivity: "/internal/factory/linear/activity",
  linearInstall: "/api/auth/factory/linear/install",
  linearCallback: "/api/auth/factory/linear/callback",
  slackPost: "/internal/factory/slack/post",
  slackReact: "/internal/factory/slack/react",
  slackFactoryChannels: "/api/organizations/:orgId/slack/factory-channels",
  computers: "/api/auth/factory/computers",
  coordinatorSecrets: "/internal/factory/coordinator-secrets",
  /** Main computer (runtime token): whether its owner may use the factory (the software-factory flag). */
  access: "/internal/factory/access",
  /** Clerk session: installations of the Matrix Factory GitHub app the owner may link repos from. */
  githubInstallations: "/api/auth/factory/github/installations",
  /** Clerk session: the owner's linked repos (GET) and linking one (POST). */
  githubRepos: "/api/auth/factory/github/repos",
  /** Clerk session: unlink one repo (DELETE). Build with `factoryGithubRepoPath`. */
  githubRepo: "/api/auth/factory/github/repos/:owner/:name",
  /** Main computer (runtime token): put (PUT) or remove (DELETE) an employee's avatar for Slack. */
  employeeAvatar: "/internal/factory/employee-avatars/:employeeId",
  /** Public: an employee avatar by its unguessable token (long-cached, never listed). */
  employeeAvatarPublic: "/factory/avatars/:token",
  /** Main computer: Slack and Linear link status of the owner and the owner's organization members. */
  linkedAccounts: "/internal/factory/linked-accounts",
  /** Main computer: one Linear user in the owner's workspace by email (manual link). */
  linearUserLookup: "/internal/factory/linear/user-lookup",
  /** Main computer: a GitHub login's permission on one of the owner's linked repos. */
  githubPermission: "/internal/factory/github/permission",
} as const;

export function factoryEmployeeAvatarPlatformPath(employeeId: string): string {
  return PLATFORM_FACTORY_PATHS.employeeAvatar.replace(":employeeId", encodeURIComponent(employeeId));
}

/** Headers a gateway sends on runtime-token platform calls. */
export const FACTORY_RUNTIME_HEADERS = {
  machineId: "x-matrix-machine-id",
  runtimeSlot: "x-matrix-runtime-slot",
} as const;

/** `POST /internal/factory/relay`: the platform signs with the target's secret and forwards to its deliver route. */
export const FactoryRelayRequestSchema = z.strictObject({
  targetSlot: MatrixComputerRuntimeSlotSchema,
  message: FactoryRelayMessageSchema,
  /** Wake a sleeping target first (timeout 60 s instead of 15 s). */
  wake: z.boolean().default(false),
});
export type FactoryRelayRequest = z.infer<typeof FactoryRelayRequestSchema>;
/** The target's deliver status and JSON body, passed through. */
export const FactoryRelayResponseSchema = z.strictObject({ status: z.number().int().min(100).max(599), body: z.unknown().optional() });

/**
 * Token purposes and the only permissions each gets:
 * `read` contents/pull_requests/checks/statuses read (ship poller, fetch);
 * `push` contents write + pull_requests write (implement: push and open the PR);
 * `comment` pull_requests write + issues write (review summaries and replies).
 */
export const FactoryGithubTokenPurposeSchema = z.enum(["read", "push", "comment"]);
export type FactoryGithubTokenPurpose = z.infer<typeof FactoryGithubTokenPurposeSchema>;
export const FactoryGithubTokenRequestSchema = z.strictObject({ repo: GithubRepoSchema, purpose: FactoryGithubTokenPurposeSchema });
export const FactoryGithubTokenResponseSchema = z.strictObject({
  token: z.string().min(1).max(512),
  expiresAt: IsoTimestampSchema,
  /** The app's bot login, for outcome attribution (`matrix-factory[bot]`). */
  botLogin: z.string().max(80),
});

/** `POST /internal/factory/linear/activity` (main computer only). */
export const LinearActivityKindSchema = z.enum(["thought", "action", "elicitation", "response", "error"]);
export const FactoryLinearActivityRequestSchema = z.strictObject({
  clientMessageId: FactoryClientKeySchema,
  organizationId: z.string().min(1).max(128),
  /** An existing agent session, or an issue to open one on (`agentSessionCreateOnIssue`). */
  sessionId: z.string().min(1).max(128).optional(),
  issueIdentifier: LinearIdentifierSchema.optional(),
  kind: LinearActivityKindSchema,
  body: boundedText(8 * 1024, 1),
  /** The run in Control Tower, shown on the Linear session (best effort). */
  externalUrl: z.url({ protocol: /^https$/ }).max(500).optional(),
}).refine((value) => value.sessionId || value.issueIdentifier, "Give a session or an issue");
export const FactoryLinearActivityResponseSchema = z.strictObject({
  sessionId: z.string().max(128),
  activityId: z.string().max(128).nullable(),
});

/** `POST /internal/factory/slack/post` (main computer only; the channel must be the owner's factory channel). */
export const FactorySlackPostRequestSchema = z.strictObject({
  clientMessageId: FactoryClientKeySchema,
  channel: SlackChannelIdSchema,
  threadTs: SlackTsSchema.optional(),
  /** Plain text ≤ 4 KiB; the platform escapes Slack markup once. */
  text: boundedText(4 * 1024, 1),
  /** Post as an AI Employee (`chat:write.customize`): its display name. Factory messages omit it. */
  username: z.string().trim().min(1).max(80).regex(/^[^\r\n\t<>]+$/).optional(),
  /** The employee's public avatar URL on the platform (only that path is accepted). */
  iconUrl: z.url({ protocol: /^https$/ }).max(500).optional(),
});
export const FactorySlackPostResponseSchema = z.strictObject({ ts: SlackTsSchema, duplicate: z.boolean() });

export const FactorySlackReactRequestSchema = z.strictObject({
  channel: SlackChannelIdSchema,
  ts: SlackTsSchema,
  emoji: z.string().regex(/^[a-z0-9_+-]{1,64}$/),
});

/** `POST /api/organizations/:orgId/slack/factory-channels` (org admin). */
export const FactorySlackChannelBindingRequestSchema = z.strictObject({
  channel: SlackChannelIdSchema,
  factoryId: FactorySlugSchema,
  enabled: z.boolean().default(true),
});

/** `POST /api/auth/factory/computers` (Clerk session or Electron Desktop device bearer, never a runtime token). */
export const FactoryComputerRequestSchema = z.strictObject({
  clientRequestId: FactoryClientKeySchema,
  employeeName: z.string().trim().min(1).max(60),
  tools: z.array(z.enum(["claude-code", "codex"])).max(4).default(["claude-code", "codex"]),
  /** The platform refuses `matrix_ai` (409) until funded issuance accepts factory computers (ENG-622); own logins get no funded token. */
  accessSource: AccessSourceSchema.default("own_login"),
});
/**
 * `POST /internal/factory/coordinator-secrets`: a customer main computer whose
 * host env predates the factory fetches its per-machine factory secrets at
 * startup with the handle token it already holds (primary slot only, never a
 * factory computer). The gateway keeps them in memory; a host config re-render
 * on the next update writes them to host env instead.
 */
const FactorySecretHexSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const FactoryCoordinatorSecretsResponseSchema = z.strictObject({
  runtimeToken: FactorySecretHexSchema,
  relaySecret: FactorySecretHexSchema,
  runtimeTokenEpoch: z.number().int().min(1).max(2_147_483_647),
});
export type FactoryCoordinatorSecretsResponse = z.infer<typeof FactoryCoordinatorSecretsResponseSchema>;

export const FactoryComputerResponseSchema = z.strictObject({
  machineId: z.string().min(1).max(128),
  runtimeSlot: MatrixComputerRuntimeSlotSchema,
  status: z.enum(["provisioning", "running"]),
  duplicate: z.boolean(),
});

/** `GET /internal/factory/access` (main computer only): the owner's software-factory flag, evaluated on the platform. */
export const FactoryAccessResponseSchema = z.strictObject({ enabled: z.boolean() });
export type FactoryAccessResponse = z.infer<typeof FactoryAccessResponseSchema>;

// ---------------------------------------------------------------------------
// Connecting GitHub repos (Control Tower "Connect GitHub repo"). Clerk session
// of a factory-enabled owner only. A repo is linked to at most one owner.

/** Most installations and repos per installation one listing returns (the first page of each). */
export const FACTORY_GITHUB_LISTING_LIMITS = { installations: 20, reposPerInstallation: 100, linkedRepos: 64 } as const;

export const FactoryGithubInstallationRepoSchema = z.strictObject({
  repo: GithubRepoSchema,
  private: z.boolean(),
  /** True when this owner already linked it. */
  linked: z.boolean(),
});
export const FactoryGithubInstallationSchema = z.strictObject({
  installationId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  account: z.string().min(1).max(39),
  accountType: z.enum(["User", "Organization"]),
  repositories: z.array(FactoryGithubInstallationRepoSchema).max(FACTORY_GITHUB_LISTING_LIMITS.reposPerInstallation),
  /** True when the installation has more repos than this listing shows. */
  truncated: z.boolean(),
});
export type FactoryGithubInstallation = z.infer<typeof FactoryGithubInstallationSchema>;
/** `GET /api/auth/factory/github/installations`. */
export const FactoryGithubInstallationsResponseSchema = z.strictObject({
  installations: z.array(FactoryGithubInstallationSchema).max(FACTORY_GITHUB_LISTING_LIMITS.installations),
});

export const FactoryGithubRepoLinkSchema = z.strictObject({
  repo: GithubRepoSchema,
  installationId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  createdAt: IsoTimestampSchema,
});
export type FactoryGithubRepoLink = z.infer<typeof FactoryGithubRepoLinkSchema>;
/** `GET /api/auth/factory/github/repos`. */
export const FactoryGithubRepoLinksResponseSchema = z.strictObject({
  repos: z.array(FactoryGithubRepoLinkSchema).max(FACTORY_GITHUB_LISTING_LIMITS.linkedRepos),
});
/** `POST /api/auth/factory/github/repos`: the platform finds the repo's installation itself. */
export const LinkFactoryGithubRepoRequestSchema = z.strictObject({ repo: GithubRepoSchema });
export const LinkFactoryGithubRepoResponseSchema = z.strictObject({ link: FactoryGithubRepoLinkSchema, duplicate: z.boolean() });
/** `DELETE /api/auth/factory/github/repos/:owner/:name`. */
export const UnlinkFactoryGithubRepoResponseSchema = z.strictObject({ removed: z.boolean() });

/** The unlink path for one repo (`owner/name`). */
export function factoryGithubRepoPath(repo: string): string {
  const [owner, name] = GithubRepoSchema.parse(repo).split("/");
  return PLATFORM_FACTORY_PATHS.githubRepo.replace(":owner", encodeURIComponent(owner!)).replace(":name", encodeURIComponent(name!));
}
