import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  GITHUB_PR_FILES_ENDPOINT_MAX_FILES, SLACK_PR_REVIEW_GITHUB_PAGE_BYTES, SLACK_PR_REVIEW_GITHUB_PAGE_SIZES,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { githubOwnerEnvironment } from "../github-owner-environment.js";
import type { GithubDeveloperCommand } from "./github-developer-service.js";
import { BotIntegrationError, type BotIntegrationClient } from "./integration-client.js";
import { GithubReviewRepositorySchema, isGithubDeveloperReviewConnection } from "./resource-grant-scope.js";

const exec = promisify(execFile);
const OUTPUT_LIMIT_BYTES = 64 * 1024;
const TOKEN_LIMIT_BYTES = 2048;
const REQUEST_TIMEOUT_MS = 10_000;
const login = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/);
const account = z.object({ id: z.number().int().positive().safe(), login });
const credential = z.string().min(16).max(TOKEN_LIMIT_BYTES).regex(/^[A-Za-z0-9._~-]+$/);
const repositoryResult = z.object({
  id: z.number().int().positive().safe(),
  full_name: GithubReviewRepositorySchema.shape.fullName,
  permissions: z.object({ pull: z.literal(true) }),
});
const pullParams = z.strictObject({
  repo: GithubReviewRepositorySchema.shape.fullName,
  pullNumber: z.number().int().min(1).max(2147483647),
});
const filesParams = pullParams.extend({
  page: z.number().int().min(1).max(GITHUB_PR_FILES_ENDPOINT_MAX_FILES),
  perPage: z.literal(SLACK_PR_REVIEW_GITHUB_PAGE_SIZES),
}).refine(({ page, perPage }) => (page - 1) * perPage < GITHUB_PR_FILES_ENDPOINT_MAX_FILES);
const repoParams = z.strictObject({ page: z.literal(1), per_page: z.literal(30) });

type ReviewClient = Pick<BotIntegrationClient, "inventory" | "call">;

/** Safe to retry with a finer page only when the bounded file-result stdout overflows. */
export class GithubReviewFilePageTooLarge extends BotIntegrationError {
  constructor() {
    super("unavailable");
    this.name = "GithubReviewFilePageTooLarge";
  }
}

/** The automatic review lane uses only host GitHub Developer identity and bounded repository GETs. */
export function createGithubDeveloperReviewClient(options: {
  homePath: string;
  ownerId: string;
  repository: z.input<typeof GithubReviewRepositorySchema>;
  status(signal: AbortSignal): Promise<{ ready: boolean; user: string | null }>;
  run?: GithubDeveloperCommand;
}): ReviewClient {
  const repository = GithubReviewRepositorySchema.parse(options.repository);
  // Bind provider reads to the immutable repository ID even if a former slug gets reused.
  const endpointRoot = "repositories/" + repository.repositoryId;
  const env = { ...githubOwnerEnvironment(options.homePath), GH_PROMPT_DISABLED: "1", GH_PAGER: "cat" };
  const run: GithubDeveloperCommand = options.run ?? ((command, args, settings) => exec(command, args, settings));

  const requestSignal = (signal?: AbortSignal) => signal
    ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(REQUEST_TIMEOUT_MS);

  function assertOwner(ownerId: string) {
    if (ownerId !== options.ownerId) throw new BotIntegrationError("denied");
  }

  async function output(args: string[], signal: AbortSignal, commandEnv: NodeJS.ProcessEnv, maxBuffer: number, filePage = false) {
    try {
      signal.throwIfAborted();
      const { stdout } = await run("gh", args, {
        cwd: options.homePath, env: commandEnv, signal, maxBuffer, killSignal: "SIGKILL",
      });
      signal.throwIfAborted();
      if (Buffer.byteLength(stdout) > maxBuffer) {
        throw filePage ? new GithubReviewFilePageTooLarge() : new BotIntegrationError("unavailable");
      }
      return stdout;
    } catch (error: unknown) {
      if (error instanceof BotIntegrationError) throw error;
      if (filePage && !signal.aborted && error instanceof Error && "code" in error
        && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && error.message.startsWith("stdout ")) {
        throw new GithubReviewFilePageTooLarge();
      }
      // Child process errors can include the credential command's raw stdout.
      throw new BotIntegrationError("unavailable");
    }
  }

  async function read(path: string, signal: AbortSignal, commandEnv: NodeJS.ProcessEnv = env, filePage = false): Promise<unknown> {
    const maxBuffer = filePage ? SLACK_PR_REVIEW_GITHUB_PAGE_BYTES : OUTPUT_LIMIT_BYTES;
    const stdout = await output(["api", "--method", "GET", "--hostname", "github.com", path], signal, commandEnv, maxBuffer, filePage);
    try {
      return JSON.parse(stdout);
    } catch (error: unknown) {
      if (error instanceof SyntaxError) throw new BotIntegrationError("unavailable");
      throw error;
    }
  }

  async function activeAccount(signal: AbortSignal, commandEnv?: NodeJS.ProcessEnv) {
    const parsed = account.safeParse(await read("user", signal, commandEnv));
    if (!parsed.success) throw new BotIntegrationError("unavailable");
    return { connectionId: `github-developer:${parsed.data.id}`, service: "github", label: parsed.data.login };
  }

  async function accountEnvironment(user: string, signal: AbortSignal): Promise<NodeJS.ProcessEnv> {
    const stdout = await output(["auth", "token", "--hostname", "github.com", "--user", user], signal, env, TOKEN_LIMIT_BYTES + 2);
    const parsed = credential.safeParse(stdout.replace(/\r?\n$/, ""));
    if (!parsed.success) throw new BotIntegrationError("unavailable");
    // Limit account selection to these subprocesses without modifying the developer's active account.
    return { ...env, GH_TOKEN: parsed.data };
  }

  function endpoint(input: Parameters<ReviewClient["call"]>[1]) {
    if (input.action === "list_repos") {
      if (!repoParams.safeParse(input.params).success) throw new BotIntegrationError("invalid");
      return endpointRoot;
    }
    const files = input.action === "list_pr_files";
    if (!files && input.action !== "get_pr") throw new BotIntegrationError("invalid");
    const pagination = files ? filesParams.safeParse(input.params) : undefined;
    const params = pagination ?? pullParams.safeParse(input.params);
    if (!params.success) throw new BotIntegrationError("invalid");
    if (params.data.repo !== repository.fullName) throw new BotIntegrationError("denied");
    const path = endpointRoot + "/pulls/" + params.data.pullNumber;
    return pagination?.success ? `${path}/files?page=${pagination.data.page}&per_page=${pagination.data.perPage}` : path;
  }

  return {
    async inventory(ownerId, signal) {
      assertOwner(ownerId);
      const bounded = requestSignal(signal);
      if (bounded.aborted) throw new BotIntegrationError("unavailable");
      const readiness = await options.status(bounded).catch((error: unknown) => {
        if (error instanceof BotIntegrationError) throw error;
        throw new BotIntegrationError("unavailable");
      });
      if (bounded.aborted) throw new BotIntegrationError("unavailable");
      if (!readiness.ready || !readiness.user) return [];
      const current = await activeAccount(bounded);
      return current.label.toLowerCase() === readiness.user.toLowerCase() ? [current] : [];
    },

    async call(ownerId, input, signal) {
      assertOwner(ownerId);
      if (input.read !== true || input.service !== "github" || !input.connectionId || !isGithubDeveloperReviewConnection(input.connectionId)
        || !login.safeParse(input.label).success) throw new BotIntegrationError("denied");
      const path = endpoint(input);
      const bounded = requestSignal(signal);
      async function assertAccount(commandEnv?: NodeJS.ProcessEnv) {
        const current = await activeAccount(bounded, commandEnv);
        if (current.connectionId !== input.connectionId
          || current.label.toLowerCase() !== input.label.toLowerCase()) throw new BotIntegrationError("denied");
        return current;
      }
      const current = await assertAccount();
      const pinned = await accountEnvironment(current.label, bounded);
      await assertAccount(pinned);
      // The file response includes metadata in addition to the validated patch text.
      const data = await read(path, bounded, pinned, input.action === "list_pr_files");
      await assertAccount();
      if (input.action !== "list_repos") return { data };
      const result = repositoryResult.safeParse(data);
      if (!result.success || String(result.data.id) !== repository.repositoryId
        || result.data.full_name !== repository.fullName) throw new BotIntegrationError("denied");
      return { data: [data] };
    },
  };
}
