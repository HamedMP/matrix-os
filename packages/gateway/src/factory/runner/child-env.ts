/**
 * Environments for processes that run agent-written code (spec 2730
 * "Security"): the checks command and stage tabs never see the gateway's
 * platform credentials (runtime and relay tokens, auth and sync tokens,
 * database URLs). Agent-written code could otherwise call the platform relay
 * as this employee and forge stage events.
 */

/** Variables the checks command inherits; everything else is dropped. */
const CHECKS_ENV_ALLOW = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TZ", "TMPDIR", "TERM",
  "PNPM_HOME", "BUN_INSTALL", "NVM_DIR", "COREPACK_HOME", "npm_config_cache", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
]);

/** Names always removed from a stage tab, in addition to the pattern below. */
const ALWAYS_SECRET = ["UPGRADE_TOKEN", "DATABASE_URL", "PLATFORM_DATABASE_URL", "POSTGRES_URL", "MATRIX_DATABASE_URL"];

const MATRIX_CREDENTIAL = /^MATRIX_[A-Z0-9_]*(TOKEN|SECRET|PASSWORD|KEY|DATABASE_URL)$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isPlatformCredentialName(name: string): boolean {
  return ALWAYS_SECRET.includes(name) || MATRIX_CREDENTIAL.test(name);
}

/** The parent's environment without platform credentials (runner-side git, whose hooks may be repo-provided). */
export function withoutPlatformCredentials(parent: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value !== undefined && !isPlatformCredentialName(name)) env[name] = value;
  }
  return env;
}

/** The checks child's environment: an allowlist of the parent's, then the caller's, then `CI=1`. */
export function checksChildEnv(parent: NodeJS.ProcessEnv, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    if (CHECKS_ENV_ALLOW.has(name) || name.startsWith("LC_")) env[name] = value;
  }
  for (const [name, value] of Object.entries(extra)) {
    if (!isPlatformCredentialName(name)) env[name] = value;
  }
  env.CI = "1";
  return env;
}

/** Names a stage tab must unset (`env -u`): the fixed list plus any credential the parent holds. */
export function stageEnvUnsets(parent: NodeJS.ProcessEnv): string[] {
  const names = new Set(ALWAYS_SECRET);
  for (const name of Object.keys(parent)) {
    if (ENV_NAME.test(name) && isPlatformCredentialName(name)) names.add(name);
  }
  for (const name of ["MATRIX_FACTORY_RUNTIME_TOKEN", "MATRIX_FACTORY_RELAY_SECRET", "MATRIX_AUTH_TOKEN", "MATRIX_SYNC_RUNTIME_TOKEN", "MATRIX_FUNDED_AI_RUNTIME_TOKEN"]) names.add(name);
  return [...names].sort();
}
