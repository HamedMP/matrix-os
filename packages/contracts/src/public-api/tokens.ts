import { z } from "zod/v4";
import { APP_OS_SCOPE_NAMES, APP_OS_SCOPES, type AppOsScope } from "#app-os/scopes";

/**
 * Scoped, expiring, revocable access tokens (spec 2773 K1-K8). The secret
 * `mtx_live_<52 base32 chars><8 hex crc32>` is shown once; the platform keeps
 * only its SHA-256. Calls use a 5-minute access JWT from the exchange.
 */
export const API_TOKEN_AUDIENCE = "matrix-os-api";
export const API_TOKEN_ISSUER = "matrix-os-platform";
export const API_ACCESS_TTL_SEC = 300;
/** Room for an RSA signature and the largest supported scope and computer lists. */
export const API_ACCESS_MAX_JWT_LENGTH = 6144;
/** Clock skew a computer accepts on an access JWT; issuance keeps every JWT this far inside its parent token's life. */
export const API_VERIFIER_CLOCK_TOLERANCE_SEC = 30;
export const API_TOKEN_PREFIX = "mtx_live_";
export const API_TOKEN_SECRET_PATTERN = /^mtx_live_[a-z2-7]{52}[0-9a-f]{8}$/;
export const API_TOKEN_ID_PATTERN = /^tok_[a-z0-9]{20}$/;
export const MAX_ACTIVE_TOKENS = 50;
export const MAX_TOKEN_CREATES_PER_DAY = 20;
export const MAX_TOKEN_NAME_CHARS = 80;
export const MAX_TOKEN_DAYS = 365;
export const DEFAULT_TOKEN_DAYS = 30;

/** Never in any token: approvals stay human (K3, 39.5). */
export function isTokenGrantableScope(scope: AppOsScope): boolean {
  return !scope.endsWith(".approve");
}

/** Scope bundles of 22.2. Admin can list and revoke tokens but never create one. */
const READ_ONLY = ["system.read", "computers.read", "terminal.list", "views.state", "chats.read", "agents.read", "apps.read", "usage.read", "mcp.read"] as const;
export const TOKEN_SCOPE_BUNDLES = {
  read_only: { title: "Read-only", detail: "See computers, terminals, chats and agents", scopes: [...READ_ONLY] },
  terminals: { title: "Terminals", detail: "Read and type into terminals", scopes: [...READ_ONLY, "terminal.observe", "terminal.control"] },
  chats_and_agents: { title: "Chats and agents", detail: "Send chats and start agents", scopes: [...READ_ONLY, "terminal.observe", "chats.send", "chats.organize", "agents.run"] },
  admin: {
    title: "Admin", detail: "Apps, settings, views, themes and tokens",
    scopes: APP_OS_SCOPE_NAMES.filter((scope) => isTokenGrantableScope(scope)),
  },
} as const satisfies Record<string, { title: string; detail: string; scopes: readonly AppOsScope[] }>;
export type TokenBundle = keyof typeof TOKEN_SCOPE_BUNDLES;
export const TokenBundleSchema = z.enum(Object.keys(TOKEN_SCOPE_BUNDLES) as [TokenBundle, ...TokenBundle[]]);

/** The scopes a create request ends up with: the bundle, or "Advanced" scopes, never an approve scope. */
export function resolveTokenScopes(bundle: TokenBundle | "custom", scopes: readonly string[] | undefined): AppOsScope[] {
  const picked = bundle === "custom" ? (scopes ?? []) : TOKEN_SCOPE_BUNDLES[bundle].scopes;
  return [...new Set(picked)].filter((scope): scope is AppOsScope =>
    (APP_OS_SCOPE_NAMES as readonly string[]).includes(scope) && isTokenGrantableScope(scope as AppOsScope)).sort();
}

const ComputerSlot = z.string().min(1).max(32).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);

export const CreateApiTokenRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(MAX_TOKEN_NAME_CHARS).refine((name) => !/[\p{Cc}\p{Cf}]/u.test(name)),
  bundle: z.union([TokenBundleSchema, z.literal("custom")]),
  /** Only with bundle "custom" (Advanced). */
  scopes: z.array(z.string().max(64)).min(1).max(64).optional(),
  /** At least one runtime slot, or "all". */
  computers: z.union([z.literal("all"), z.array(ComputerSlot).min(1).max(50)]),
  expiresInDays: z.number().int().min(1).max(MAX_TOKEN_DAYS).default(DEFAULT_TOKEN_DAYS),
}).refine((request) => request.bundle === "custom" ? request.scopes !== undefined : request.scopes === undefined);
export type CreateApiTokenRequest = z.input<typeof CreateApiTokenRequestSchema>;

export const ApiTokenSchema = z.object({
  id: z.string().regex(API_TOKEN_ID_PATTERN),
  name: z.string().min(1).max(MAX_TOKEN_NAME_CHARS),
  bundle: z.union([TokenBundleSchema, z.literal("custom")]),
  scopes: z.array(z.string().max(64)).max(64),
  /** null = all computers. */
  computers: z.array(ComputerSlot).max(50).nullable(),
  audience: z.enum(["user", "org"]),
  last4: z.string().regex(/^[0-9a-f]{4}$/),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  lastUsedAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
});
export type ApiToken = z.infer<typeof ApiTokenSchema>;

export const CreateApiTokenResponseSchema = z.object({ token: ApiTokenSchema, secret: z.string().regex(API_TOKEN_SECRET_PATTERN) });
export const ApiTokenListSchema = z.object({ items: z.array(ApiTokenSchema).max(200) });
export const ApiTokenExchangeRequestSchema = z.strictObject({ token: z.string().regex(API_TOKEN_SECRET_PATTERN) });
export const ApiTokenExchangeResponseSchema = z.object({
  accessToken: z.string().min(16).max(API_ACCESS_MAX_JWT_LENGTH),
  expiresAt: z.number().int(),
  scopes: z.array(z.string().max(64)).max(64),
  computers: z.array(ComputerSlot).max(50).nullable(),
});
export type ApiTokenExchangeResponse = z.infer<typeof ApiTokenExchangeResponseSchema>;

/** Claims of an access JWT (`aud` = matrix-os-api). */
export const ApiAccessClaimsSchema = z.object({
  sub: z.string().min(1).max(256),
  tid: z.string().regex(API_TOKEN_ID_PATTERN),
  tname: z.string().min(1).max(MAX_TOKEN_NAME_CHARS),
  scp: z.array(z.string().max(64)).max(64),
  cmp: z.array(ComputerSlot).max(50).nullable(),
  /** Expiry (epoch seconds); a token's streams end here. */
  exp: z.number().int().optional(),
});
export type ApiAccessClaims = z.infer<typeof ApiAccessClaimsSchema>;

/** One row of 22.3 External agent activity. */
export const ExternalActionSchema = z.object({
  id: z.string().max(32),
  at: z.string().datetime(),
  tokenId: z.string().regex(API_TOKEN_ID_PATTERN),
  tokenName: z.string().max(MAX_TOKEN_NAME_CHARS),
  operation: z.string().max(128),
  targetSummary: z.string().max(200),
  computer: z.string().max(32),
  result: z.enum(["ok", "denied", "error", "pending", "unknown"]),
  errorCode: z.string().max(32).nullable(),
});
export type ExternalAction = z.infer<typeof ExternalActionSchema>;

export const PlatformTokenActivityQuerySchema = z.strictObject({
  tokenId: z.string().regex(API_TOKEN_ID_PATTERN).optional(),
  before: z.string().regex(/^[1-9][0-9]{0,18}$/)
    .refine((value) => value.length < 19 || value <= "9223372036854775807").optional(),
  limit: z.union([z.number(), z.string().regex(/^[1-9][0-9]?$/).transform(Number)])
    .pipe(z.number().int().min(1).max(50)).default(50),
});
export const PlatformTokenActivityPageSchema = z.object({
  items: z.array(ExternalActionSchema.extend({ source: z.literal("platform") })).max(50),
  nextBefore: z.string().nullable(),
});
export type PlatformTokenActivityPage = z.infer<typeof PlatformTokenActivityPageSchema>;

export function scopeTitle(scope: string): string {
  return (APP_OS_SCOPES as Record<string, { title: string }>)[scope]?.title ?? scope;
}
