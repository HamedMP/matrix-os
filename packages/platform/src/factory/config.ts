/**
 * Platform factory configuration (spec 2730 "Platform pieces"). Every
 * `MATRIX_FACTORY_*` variable is parsed here once at startup. Each route group
 * is enabled only when its configuration is complete; otherwise its routes
 * answer 503 `factory_unavailable` and the missing group is logged once.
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
const MAX_FACTORY_COMPUTER_LIMIT = 20;
const MAX_INTERNAL_OWNERS = 64;
const MAX_GITHUB_SOURCES = 64;

const ClerkUserIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/** `MATRIX_FACTORY_GITHUB_SOURCES`: `{ "<clerk user id>": [{ "repo": "owner/name", "installationId": 123 }] }`. */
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
  /** The app's bot login (`matrix-factory[bot]`), returned for outcome attribution. */
  botLogin: string;
  /** Lower-cased `owner/name` → source. One repo belongs to exactly one owner. */
  sourcesByRepo: ReadonlyMap<string, FactoryGithubSource>;
}

export interface FactoryProvisioningConfig {
  internalOwners: ReadonlySet<string>;
  computerLimit: number;
  serverType: FactoryServerType;
}

export interface PlatformFactoryConfig {
  /** Relay and per-machine secrets: needs only the platform secret. */
  relay: { platformSecret: string } | null;
  github: FactoryGithubConfig | null;
  provisioning: FactoryProvisioningConfig | null;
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

function parseGithub(env: NodeJS.ProcessEnv, invalid: string[]): FactoryGithubConfig | null {
  const appId = trimmed(env, "MATRIX_FACTORY_GITHUB_APP_ID");
  // Keys stored as one-line secrets use literal "\n".
  const privateKey = trimmed(env, "MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY")?.replace(/\\n/g, "\n");
  const webhookSecret = trimmed(env, "MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET");
  const sourcesText = trimmed(env, "MATRIX_FACTORY_GITHUB_SOURCES");
  const botLogin = trimmed(env, "MATRIX_FACTORY_GITHUB_BOT_LOGIN") ?? "matrix-factory[bot]";
  if (!appId && !privateKey && !webhookSecret && !sourcesText) return null;
  let ok = true;
  if (!appId || !/^[0-9]{1,12}$/.test(appId)) { invalid.push("MATRIX_FACTORY_GITHUB_APP_ID"); ok = false; }
  if (!privateKey || !validPrivateKey(privateKey)) { invalid.push("MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY"); ok = false; }
  if (!webhookSecret || webhookSecret.length < 20 || webhookSecret.length > 256) { invalid.push("MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET"); ok = false; }
  if (!/^[A-Za-z0-9-]{1,39}\[bot\]$/.test(botLogin)) { invalid.push("MATRIX_FACTORY_GITHUB_BOT_LOGIN"); ok = false; }
  const parsedSources = sourcesText ? GithubSourcesSchema.safeParse(parseJson(sourcesText)) : undefined;
  const sourcesByRepo = new Map<string, FactoryGithubSource>();
  if (!parsedSources?.success) {
    invalid.push("MATRIX_FACTORY_GITHUB_SOURCES");
    ok = false;
  } else {
    for (const [ownerClerkUserId, sources] of Object.entries(parsedSources.data)) {
      for (const source of sources) {
        const key = source.repo.toLowerCase();
        const existing = sourcesByRepo.get(key);
        if (existing && existing.ownerClerkUserId !== ownerClerkUserId) {
          invalid.push("MATRIX_FACTORY_GITHUB_SOURCES");
          ok = false;
        }
        sourcesByRepo.set(key, { ownerClerkUserId, repo: source.repo, installationId: source.installationId });
      }
    }
  }
  if (!ok) return null;
  return { appId: appId!, privateKey: privateKey!, webhookSecret: webhookSecret!, botLogin, sourcesByRepo };
}

function parseProvisioning(env: NodeJS.ProcessEnv, invalid: string[]): FactoryProvisioningConfig | null {
  const ownersText = trimmed(env, "MATRIX_FACTORY_INTERNAL_OWNERS");
  if (!ownersText) return null;
  const owners = ownersText.split(",").map((value) => value.trim()).filter(Boolean);
  if (owners.length === 0 || owners.length > MAX_INTERNAL_OWNERS || owners.some((owner) => !ClerkUserIdSchema.safeParse(owner).success)) {
    invalid.push("MATRIX_FACTORY_INTERNAL_OWNERS");
    return null;
  }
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
  return { internalOwners: new Set(owners), computerLimit: limit, serverType: serverType as FactoryServerType };
}

export function parsePlatformFactoryConfig(env: NodeJS.ProcessEnv): PlatformFactoryConfig {
  const invalid: string[] = [];
  const platformSecret = trimmed(env, "PLATFORM_SECRET");
  const relay = platformSecret ? { platformSecret } : null;
  const github = parseGithub(env, invalid);
  const provisioning = parseProvisioning(env, invalid);
  return {
    relay,
    // GitHub and provisioning hand out per-machine material, so they need the relay secret too.
    github: relay ? github : null,
    provisioning: relay ? provisioning : null,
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
