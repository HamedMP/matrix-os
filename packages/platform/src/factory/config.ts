/**
 * Platform factory configuration (spec 2730 "Platform pieces"). Every
 * `MATRIX_FACTORY_*` variable is parsed here once at startup. Only secrets
 * are required (bound from Secret Manager by scripts/ci/platform-factory-env.sh);
 * every non-secret setting has a code default and an optional env override.
 * Each route group is enabled only when its secrets are complete; otherwise
 * its routes answer 503 `factory_unavailable` and the missing group is logged once.
 */
import { createPrivateKey } from "node:crypto";
import { z } from "zod/v4";
import { GithubRepoSchema, factoryErrorBody } from "@matrix-os/contracts/factory";
import type { Context, Hono } from "hono";

/** Server types with at least 16 GB of memory (spec: "≥ 16 GB size class"). */
export const FACTORY_SERVER_TYPES = ["cpx41", "cpx42", "cpx51", "cpx52"] as const;
export type FactoryServerType = (typeof FACTORY_SERVER_TYPES)[number];
export const DEFAULT_FACTORY_SERVER_TYPE: FactoryServerType = "cpx42";
export const DEFAULT_FACTORY_COMPUTER_LIMIT = 3;
/**
 * GitHub accounts whose Matrix Factory app installations owners may link repos
 * from. Self-serve proof that a person controls an installation is not built,
 * so linking is limited to installations on accounts the operator controls.
 * `MATRIX_FACTORY_GITHUB_ALLOWED_ACCOUNTS` (comma-separated logins) overrides it.
 */
export const DEFAULT_FACTORY_GITHUB_ALLOWED_ACCOUNTS = ["HamedMP", "FinnaAI"] as const;
/** Used for attribution until the app slug is known (GET /app), and when GitHub cannot be reached. */
export const DEFAULT_FACTORY_BOT_LOGIN = "matrix-factory[bot]";
const MAX_FACTORY_COMPUTER_LIMIT = 20;
const MAX_INTERNAL_OWNERS = 64;
const MAX_GITHUB_SOURCES = 64;
const MAX_ALLOWED_ACCOUNTS = 32;
const GITHUB_ACCOUNT = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
export const FACTORY_BOT_LOGIN_PATTERN = /^[A-Za-z0-9-]{1,39}\[bot\]$/;

const ClerkUserIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/** `MATRIX_FACTORY_GITHUB_SOURCES` (fallback seed): `{ "<clerk user id>": [{ "repo": "owner/name", "installationId": 123 }] }`. */
const GithubSourcesSchema = z.record(
  ClerkUserIdSchema,
  z.array(z.strictObject({ repo: GithubRepoSchema, installationId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }))
    .max(MAX_GITHUB_SOURCES),
).refine((value) => Object.keys(value).length <= MAX_INTERNAL_OWNERS, "Too many owners");

export interface FactoryGithubSource {
  ownerClerkUserId: string;
  repo: string;
  installationId: number;
}

export interface FactoryGithubConfig {
  appId: string;
  privateKey: string;
  webhookSecret: string;
  /** `MATRIX_FACTORY_GITHUB_BOT_LOGIN`; null derives it from the app slug (`<slug>[bot]`). */
  botLoginOverride: string | null;
  /** Lower-cased GitHub account logins whose installations owners may link repos from. */
  allowedAccounts: ReadonlySet<string>;
  /** `MATRIX_FACTORY_GITHUB_SOURCES`: links written to the platform DB at startup when absent. One repo, one owner. */
  seedSources: readonly FactoryGithubSource[];
}

export interface FactoryProvisioningConfig {
  computerLimit: number;
  serverType: FactoryServerType;
}

export interface PlatformFactoryConfig {
  /** Relay and per-machine secrets: needs only the platform secret. */
  relay: { platformSecret: string } | null;
  github: FactoryGithubConfig | null;
  provisioning: FactoryProvisioningConfig | null;
  /** `MATRIX_FACTORY_INTERNAL_OWNERS`: who may use the factory when no PostHog flags key is configured (dev/self-host). */
  fallbackOwners: ReadonlySet<string>;
  /** Variables that were present but invalid (names only, never values). */
  invalid: string[];
}

function trimmed(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function validPrivateKey(value: string): boolean {
  try {
    createPrivateKey(value);
    return true;
  } catch (error: unknown) {
    if (error instanceof Error) return false;
    throw error;
  }
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function parseSeedSources(env: NodeJS.ProcessEnv, invalid: string[]): FactoryGithubSource[] {
  const text = trimmed(env, "MATRIX_FACTORY_GITHUB_SOURCES");
  if (!text) return [];
  const parsed = GithubSourcesSchema.safeParse(parseJson(text));
  if (!parsed.success) {
    invalid.push("MATRIX_FACTORY_GITHUB_SOURCES");
    return [];
  }
  const byRepo = new Map<string, FactoryGithubSource>();
  for (const [ownerClerkUserId, sources] of Object.entries(parsed.data)) {
    for (const source of sources) {
      const key = source.repo.toLowerCase();
      const existing = byRepo.get(key);
      if (existing && existing.ownerClerkUserId !== ownerClerkUserId) {
        invalid.push("MATRIX_FACTORY_GITHUB_SOURCES");
        return [];
      }
      byRepo.set(key, { ownerClerkUserId, repo: source.repo, installationId: source.installationId });
    }
  }
  return [...byRepo.values()];
}

function parseAllowedAccounts(env: NodeJS.ProcessEnv, invalid: string[]): ReadonlySet<string> {
  const defaults = new Set(DEFAULT_FACTORY_GITHUB_ALLOWED_ACCOUNTS.map((login) => login.toLowerCase()));
  const text = trimmed(env, "MATRIX_FACTORY_GITHUB_ALLOWED_ACCOUNTS");
  if (!text) return defaults;
  const logins = text.split(",").map((value) => value.trim()).filter(Boolean);
  if (logins.length === 0 || logins.length > MAX_ALLOWED_ACCOUNTS || logins.some((login) => !GITHUB_ACCOUNT.test(login))) {
    invalid.push("MATRIX_FACTORY_GITHUB_ALLOWED_ACCOUNTS");
    return defaults;
  }
  return new Set(logins.map((login) => login.toLowerCase()));
}

function parseGithub(env: NodeJS.ProcessEnv, invalid: string[]): FactoryGithubConfig | null {
  const appId = trimmed(env, "MATRIX_FACTORY_GITHUB_APP_ID");
  // Keys stored as one-line secrets use literal "\n".
  const privateKey = trimmed(env, "MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY")?.replace(/\\n/g, "\n");
  const webhookSecret = trimmed(env, "MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET");
  if (!appId && !privateKey && !webhookSecret) {
    if (trimmed(env, "MATRIX_FACTORY_GITHUB_SOURCES")) invalid.push("MATRIX_FACTORY_GITHUB_APP_ID");
    return null;
  }
  let ok = true;
  if (!appId || !/^[0-9]{1,12}$/.test(appId)) { invalid.push("MATRIX_FACTORY_GITHUB_APP_ID"); ok = false; }
  if (!privateKey || !validPrivateKey(privateKey)) { invalid.push("MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY"); ok = false; }
  if (!webhookSecret || webhookSecret.length < 20 || webhookSecret.length > 256) { invalid.push("MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET"); ok = false; }
  const botLoginOverride = trimmed(env, "MATRIX_FACTORY_GITHUB_BOT_LOGIN") ?? null;
  if (botLoginOverride !== null && !FACTORY_BOT_LOGIN_PATTERN.test(botLoginOverride)) { invalid.push("MATRIX_FACTORY_GITHUB_BOT_LOGIN"); ok = false; }
  // A bad optional seed or allowlist is reported and ignored; it never turns GitHub off.
  const seedSources = parseSeedSources(env, invalid);
  const allowedAccounts = parseAllowedAccounts(env, invalid);
  if (!ok) return null;
  return { appId: appId!, privateKey: privateKey!, webhookSecret: webhookSecret!, botLoginOverride, allowedAccounts, seedSources };
}

function parseProvisioning(env: NodeJS.ProcessEnv, invalid: string[]): FactoryProvisioningConfig | null {
  const limitText = trimmed(env, "MATRIX_FACTORY_INTERNAL_COMPUTER_LIMIT");
  const limit = limitText === undefined ? DEFAULT_FACTORY_COMPUTER_LIMIT : Number(limitText);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_FACTORY_COMPUTER_LIMIT) {
    invalid.push("MATRIX_FACTORY_INTERNAL_COMPUTER_LIMIT");
    return null;
  }
  const serverType = (trimmed(env, "MATRIX_FACTORY_SERVER_TYPE") ?? DEFAULT_FACTORY_SERVER_TYPE).toLowerCase();
  if (!(FACTORY_SERVER_TYPES as readonly string[]).includes(serverType)) {
    invalid.push("MATRIX_FACTORY_SERVER_TYPE");
    return null;
  }
  return { computerLimit: limit, serverType: serverType as FactoryServerType };
}

function parseFallbackOwners(env: NodeJS.ProcessEnv, invalid: string[]): ReadonlySet<string> {
  const ownersText = trimmed(env, "MATRIX_FACTORY_INTERNAL_OWNERS");
  if (!ownersText) return new Set();
  const owners = ownersText.split(",").map((value) => value.trim()).filter(Boolean);
  if (owners.length === 0 || owners.length > MAX_INTERNAL_OWNERS || owners.some((owner) => !ClerkUserIdSchema.safeParse(owner).success)) {
    invalid.push("MATRIX_FACTORY_INTERNAL_OWNERS");
    return new Set();
  }
  return new Set(owners);
}

export function parsePlatformFactoryConfig(env: NodeJS.ProcessEnv): PlatformFactoryConfig {
  const invalid: string[] = [];
  const platformSecret = trimmed(env, "PLATFORM_SECRET");
  const relay = platformSecret ? { platformSecret } : null;
  const github = parseGithub(env, invalid);
  const provisioning = parseProvisioning(env, invalid);
  const fallbackOwners = parseFallbackOwners(env, invalid);
  return {
    relay,
    // GitHub and provisioning hand out per-machine material, so they need the relay secret too.
    github: relay ? github : null,
    provisioning: relay ? provisioning : null,
    fallbackOwners,
    invalid,
  };
}

export type FactoryRouteGroup = "relay" | "github" | "provisioning";

/**
 * Answers every request on `paths` with 503 `factory_unavailable` and logs the
 * missing group once per process (never on each request).
 */
export function createFactoryUnavailableResponder(log: (message: string) => void = (message) => console.warn(message)) {
  const logged = new Set<FactoryRouteGroup>();
  return function mountUnavailable(app: Hono<any>, group: FactoryRouteGroup, paths: readonly string[]): void {
    const respond = (c: Context) => {
      if (!logged.has(group)) {
        logged.add(group);
        log(`[platform-factory] ${group} routes are not configured; answering factory_unavailable`);
      }
      return c.json(factoryErrorBody("factory_unavailable"), 503);
    };
    for (const path of paths) app.all(path, respond);
  };
}
