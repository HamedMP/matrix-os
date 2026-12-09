import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  AccountPoolChoicesSchema,
  AccountPoolUpdateSchema,
  PoolHarnessSchema,
  RUN_POLICY_MEDIA_TYPE,
  type AccountPool,
  isAutoSwitchTarget,
  type PoolCandidate,
  type PoolHarness,
} from "@matrix-os/contracts/ai-accounts";
import { lifecycleFlagOn, type FlagReader } from "../lifecycle/gate.js";
import { PoolFull, PoolRevisionConflict, type AccountPoolRepository } from "./repository.js";

/**
 * Spec 2792 LC-18 routes: owner only, `studio_v2_lifecycle`, Zod at the
 * boundary, 8 KB bodies on every mutation (DELETE included), generic errors.
 */
const BODY_LIMIT = 8 * 1024;
const HarnessQuery = z.strictObject({ harness: PoolHarnessSchema });
const MemberParam = z.strictObject({ memberId: z.uuid() });

export function createAccountPoolRoutes(options: {
  /** Resolves once the owner tables exist; null when the owner database is not configured or bootstrap failed. */
  repository: () => Promise<AccountPoolRepository | null>;
  runtimeOwnerId?: string;
  getOwnerId(c: Context): string | null;
  /** Accounts the owner can add for a harness (Provider V3 plus Matrix AI credit). */
  candidates?: (harness: PoolHarness) => Promise<PoolCandidate[]>;
  /** Deletes the member's harness profile after the row is gone (best effort, logged). */
  onMemberRemoved?: (memberId: string) => Promise<void>;
  /** WS-2 feature gate (D25); falls back to MATRIX_FLAGS when absent. */
  flagOn?: FlagReader;
  env?: NodeJS.ProcessEnv;
}) {
  const routes = new Hono();
  const limit = bodyLimit({ maxSize: BODY_LIMIT, onError: (c) => c.json({ error: "invalid_request" }, 413) });

  routes.use("/api/ai/accounts/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!await lifecycleFlagOn(options.flagOn, options.env, "studio_v2_lifecycle")) return c.json({ error: "unavailable" }, 503);
    const owner = options.getOwnerId(c);
    if (!owner) return c.json({ error: "unauthorized" }, 401);
    if (!options.runtimeOwnerId) return c.json({ error: "unavailable" }, 503);
    if (owner !== options.runtimeOwnerId) return c.json({ error: "forbidden" }, 403);
    const repository = await options.repository();
    if (!repository) return c.json({ error: "unavailable" }, 503);
    c.set("poolRepository" as never, repository as never);
    await next();
  });

  const repo = (c: Context) => c.get("poolRepository" as never) as AccountPoolRepository;
  const respond = (c: Context, pool: AccountPool) => {
    if (c.req.header("accept") === RUN_POLICY_MEDIA_TYPE) return c.json(pool);
    const { harness, members, onLimit, autoContinue, revision } = pool;
    return c.json({ harness, members, onLimit, autoContinue, revision });
  };
  const harnessOf = (c: Context) => HarnessQuery.safeParse(Object.fromEntries(Object.entries(c.req.queries()).map(([key, values]) => [key, values[0]])));
  const fail = (c: Context, error: unknown) => {
    if (error instanceof PoolRevisionConflict) return c.json({ error: "revision_conflict" }, 409);
    if (error instanceof PoolFull) return c.json({ error: "pool_full" }, 409);
    console.error("[ai-accounts] pool request failed", error instanceof Error ? error.name : typeof error);
    return c.json({ error: "unavailable" }, 503);
  };

  routes.get("/api/ai/accounts/pool", async (c) => {
    const query = harnessOf(c);
    if (!query.success) return c.json({ error: "invalid_request" }, 400);
    try { return respond(c, await repo(c).get(query.data.harness)); } catch (error: unknown) { return fail(c, error); }
  });

  routes.put("/api/ai/accounts/pool", limit, async (c) => {
    let body: unknown;
    try { body = await c.req.json(); } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ error: "invalid_request" }, 400);
      throw error;
    }
    const update = AccountPoolUpdateSchema.safeParse(body);
    if (!update.success) return c.json({ error: "invalid_request" }, 400);
    try { return respond(c, await repo(c).update(update.data)); } catch (error: unknown) { return fail(c, error); }
  });

  routes.delete("/api/ai/accounts/pool/:memberId", limit, async (c) => {
    const param = MemberParam.safeParse(c.req.param());
    if (!param.success) return c.json({ error: "invalid_request" }, 400);
    try {
      if (!await repo(c).remove(param.data.memberId)) return c.json({ error: "not_found" }, 404);
      await options.onMemberRemoved?.(param.data.memberId).catch((error: unknown) => {
        console.warn("[ai-accounts] profile cleanup failed", error instanceof Error ? error.name : typeof error);
      });
      return c.json({ removed: true });
    } catch (error: unknown) { return fail(c, error); }
  });

  routes.get("/api/ai/accounts/pool/choices", async (c) => {
    const query = harnessOf(c);
    if (!query.success) return c.json({ error: "invalid_request" }, 400);
    try {
      const pool = await repo(c).get(query.data.harness);
      return c.json(AccountPoolChoicesSchema.parse({
        harness: pool.harness,
        choices: pool.members.filter((member) => member.enabled).map((member) => ({
          memberId: member.id, label: member.label, kind: member.kind, autoSwitchTarget: isAutoSwitchTarget(member.kind),
        })),
      }));
    } catch (error: unknown) { return fail(c, error); }
  });

  routes.get("/api/ai/accounts/pool/candidates", async (c) => {
    const query = harnessOf(c);
    if (!query.success) return c.json({ error: "invalid_request" }, 400);
    try { return c.json({ candidates: options.candidates ? (await options.candidates(query.data.harness)).slice(0, 16) : [] }); }
    catch (error: unknown) { return fail(c, error); }
  });

  return routes;
}

/** Provider V3 accounts a harness can use, plus Matrix AI credit. */
const VENDOR_HARNESSES: Record<string, readonly PoolHarness[]> = {
  anthropic: ["claude", "opencode", "pi", "hermes"],
  openai: ["codex", "opencode", "pi", "hermes"],
  google: ["antigravity", "opencode", "pi"],
  openrouter: ["opencode", "pi", "hermes"],
};

export function poolCandidatesFromAccounts(
  accounts: ReadonlyArray<{ id: string; vendor: string; authMethod: string | null; accountLabel: string | null; state: string }>,
  harness: PoolHarness,
): PoolCandidate[] {
  const fromProviders = accounts
    .filter((account) => account.state === "ready" && (VENDOR_HARNESSES[account.vendor] ?? []).includes(harness))
    .filter((account) => /^[A-Za-z0-9._:-]{1,64}$/.test(account.id) && /^[a-z0-9_-]{1,32}$/.test(account.vendor))
    .map((account): PoolCandidate => ({
      accountRef: account.id,
      label: (account.accountLabel ?? account.vendor).slice(0, 64) || account.vendor,
      provider: account.vendor,
      kind: account.authMethod === "api_key" ? "api_key" : "personal_subscription",
    }));
  return [...fromProviders, { accountRef: "matrix-ai-credit", label: "Matrix AI credit", provider: "matrix", kind: "matrix_credit" }];
}
