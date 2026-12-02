/**
 * Calls the Matrix Factory GitHub App makes as itself (spec 2730): its bot
 * login from the app slug (`GET /app`, cached), the installations owners may
 * link repos from (`GET /app/installations`, operator-allowlisted accounts
 * only), one installation's repos, and which installation can reach a repo
 * (`GET /repos/{owner}/{repo}/installation`). Every call has a 10 s deadline,
 * refuses redirects and reads at most 1 MiB; failures throw
 * `FactoryGithubUnavailableError` and never echo GitHub's message.
 */
import { FACTORY_GITHUB_LISTING_LIMITS, FACTORY_LIMITS, GithubRepoSchema } from "@matrix-os/contracts/factory";
import { createGitHubAppJwt } from "../core-repo/github.js";
import { DEFAULT_FACTORY_BOT_LOGIN, FACTORY_BOT_LOGIN_PATTERN, type FactoryGithubConfig } from "./config.js";
import { FactoryGithubUnavailableError } from "./github-token.js";
import { readCappedText } from "./read-capped.js";

const API = "https://api.github.com";
const MAX_RESPONSE_BYTES = 1024 * 1024;
/** After a failed `GET /app`, the default login is used and the slug is asked for again after this long. */
export const BOT_LOGIN_RETRY_MS = 60_000;

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json | undefined => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined);

export interface FactoryGithubInstallationSummary {
  installationId: number;
  account: string;
  accountType: "User" | "Organization";
}

export interface FactoryGithubApp {
  /** `<app slug>[bot]` (or the env override); the default login while GitHub cannot be reached. */
  botLogin(): Promise<string>;
  /** The login known right now, without a network call. */
  currentBotLogin(): string;
  /** Installations on allowlisted accounts, at most `FACTORY_GITHUB_LISTING_LIMITS.installations`. */
  listInstallations(): Promise<FactoryGithubInstallationSummary[]>;
  /** True when owners may link repos from installations on this GitHub account (the operator allowlist). */
  allowsAccount(login: string): boolean;
  /** The first page of an installation's repos. */
  installationRepositories(installationId: number): Promise<{ repos: Array<{ repo: string; private: boolean }>; truncated: boolean }>;
  /** The installation that can reach `repo`, or null when the app is not installed there. */
  repoInstallation(repo: string): Promise<FactoryGithubInstallationSummary | null>;
}

export function createFactoryGithubApp(options: {
  config: FactoryGithubConfig;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  log?: (message: string) => void;
}): FactoryGithubApp {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message: string) => console.warn(`[platform-factory-github] ${message}`));
  const { config } = options;
  let slugLogin: string | null = null;
  let slugRetryAt = 0;
  let slugInFlight: Promise<string> | null = null;

  async function call(path: string, init: { method?: string; bearer?: string; body?: unknown; notFound?: true }): Promise<Json | unknown[] | null> {
    let response: Response;
    try {
      response = await fetchImpl(`${API}${path}`, {
        method: init.method ?? "GET",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${init.bearer ?? createGitHubAppJwt(config.appId, config.privateKey, now())}`,
          "x-github-api-version": "2022-11-28",
          "user-agent": "matrix-os-factory",
          ...(init.body ? { "content-type": "application/json" } : {}),
        },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(FACTORY_LIMITS.providerApiTimeoutMs),
      });
    } catch (error: unknown) {
      log(`GitHub app request failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      throw new FactoryGithubUnavailableError();
    }
    if (response.status === 404 && init.notFound) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel();
      log(`GitHub app request answered ${response.status}`);
      throw new FactoryGithubUnavailableError();
    }
    // Counted while it streams, so an oversized or endless body never sits in memory.
    const text = await readCappedText(response, MAX_RESPONSE_BYTES);
    if (text === null) throw new FactoryGithubUnavailableError();
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed;
      const object = asObject(parsed);
      if (!object) throw new FactoryGithubUnavailableError();
      return object;
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new FactoryGithubUnavailableError();
    }
  }

  function summary(value: unknown): FactoryGithubInstallationSummary | null {
    const installation = asObject(value);
    const account = asObject(installation?.account);
    const id = installation?.id;
    const login = account?.login;
    const type = account?.type;
    if (!Number.isSafeInteger(id) || (id as number) <= 0 || typeof login !== "string" || login.length > 39
      || (type !== "User" && type !== "Organization")) return null;
    return { installationId: id as number, account: login, accountType: type };
  }

  const allowsAccount = (login: string) => config.allowedAccounts.has(login.toLowerCase());

  async function fetchSlugLogin(): Promise<string> {
    try {
      const app = await call("/app", {});
      const slug = asObject(app)?.slug;
      const login = typeof slug === "string" ? `${slug}[bot]` : "";
      if (!FACTORY_BOT_LOGIN_PATTERN.test(login)) throw new FactoryGithubUnavailableError();
      slugLogin = login;
      return login;
    } catch (error: unknown) {
      if (!(error instanceof FactoryGithubUnavailableError)) throw error;
      slugRetryAt = now().getTime() + BOT_LOGIN_RETRY_MS;
      return DEFAULT_FACTORY_BOT_LOGIN;
    } finally {
      slugInFlight = null;
    }
  }

  return {
    async botLogin() {
      if (config.botLoginOverride) return config.botLoginOverride;
      if (slugLogin) return slugLogin;
      if (now().getTime() < slugRetryAt) return DEFAULT_FACTORY_BOT_LOGIN;
      slugInFlight ??= fetchSlugLogin();
      return slugInFlight;
    },
    currentBotLogin() {
      return config.botLoginOverride ?? slugLogin ?? DEFAULT_FACTORY_BOT_LOGIN;
    },
    allowsAccount,
    async listInstallations() {
      const body = await call(`/app/installations?per_page=100`, {});
      if (!Array.isArray(body)) throw new FactoryGithubUnavailableError();
      return body.map(summary).filter((entry): entry is FactoryGithubInstallationSummary => entry !== null && allowsAccount(entry.account))
        .slice(0, FACTORY_GITHUB_LISTING_LIMITS.installations);
    },
    async installationRepositories(installationId) {
      const minted = asObject(await call(`/app/installations/${installationId}/access_tokens`, {
        method: "POST", body: { permissions: { metadata: "read" } },
      }));
      const token = minted?.token;
      if (typeof token !== "string" || token.length < 8 || token.length > 512) throw new FactoryGithubUnavailableError();
      const limit = FACTORY_GITHUB_LISTING_LIMITS.reposPerInstallation;
      const page = asObject(await call(`/installation/repositories?per_page=${limit}`, { bearer: token }));
      const list = Array.isArray(page?.repositories) ? page.repositories : [];
      const repos = list.slice(0, limit).flatMap((entry) => {
        const repo = asObject(entry);
        const parsed = GithubRepoSchema.safeParse(repo?.full_name);
        return parsed.success ? [{ repo: parsed.data, private: repo?.private === true }] : [];
      });
      const total = Number.isSafeInteger(page?.total_count) ? page!.total_count as number : repos.length;
      return { repos, truncated: total > repos.length };
    },
    async repoInstallation(repo) {
      const [owner, name] = GithubRepoSchema.parse(repo).split("/");
      const body = await call(`/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(name!)}/installation`, { notFound: true });
      if (body === null) return null;
      const found = summary(body);
      if (!found) throw new FactoryGithubUnavailableError();
      return found;
    },
  };
}
