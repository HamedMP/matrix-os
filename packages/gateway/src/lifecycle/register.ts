import { createComputerDefaultsRoutes } from "./computer-defaults.js";
import { createStudioPreferencesRoutes } from "./studio-preferences.js";
import { createHarnessHomeResource } from "./harness-home.js";
import { readNativeHarnessHomes, type HarnessHomeRuntime, type NativeHarnessHomes } from "./native-harness-homes.js";
import { isInteractiveOwnerPrincipal } from "../request-principal.js";
import type { Context, Hono } from "hono";
import type { StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { createUsageSummaryRoutes, type UsageSummaryRouteOptions } from "../ai-usage/summary-route.js";
import type { Kysely } from "kysely";
import { createSignOutReadinessRoutes, homeMirrorReadinessSource } from "../account/sign-out-readiness.js";
import { AccountPoolRepository } from "../ai-accounts/repository.js";
import { createAccountPoolRoutes, poolCandidatesFromAccounts } from "../ai-accounts/pool-routes.js";
import { removeHarnessProfile } from "../ai-accounts/profile-dirs.js";
import { createCapacityRoutes, type SessionCapacitySource } from "../system/capacity-routes.js";
import { BudgetRepository, createBudgetRoutes } from "../ai-accounts/budgets.js";
import { SwitchEventRepository, createAccountSwitcher, createSwitchRoutes, type AccountSwitchPort } from "../ai-accounts/switch-events.js";
import { ExhaustedPromptRepository, RESET_SWEEP_MS, createExhaustedRoutes, sweepDueResets, type SessionControlPort } from "../ai-accounts/exhausted.js";
import type { StudioV2ModuleContext, StudioV2Port } from "../server/studio-v2-startup.js";
import type { LifecycleFlag } from "@matrix-os/contracts/lifecycle";
import { lifecycleFlagOn, type FlagReader } from "./gate.js";

/** WS-4 calls this at the next turn boundary after a limit (spec 2792 LC-19, decision D20). */
export const ACCOUNT_SWITCH_PORT: StudioV2Port<AccountSwitchPort> = { id: "lifecycle.accountSwitch" };
export const HARNESS_HOME_PORT: StudioV2Port<HarnessHomeRuntime> = { id: "lifecycle.harnessHome" };
/** WS-4 provides session counts and idle sessions for the computer-full dialog (spec 2792 LC-24). */
/** WS-2 provides it (decision D25); same id and shape as its token. */
export const FEATURE_GATE_PORT: StudioV2Port<{ isEnabled(flag: string): Promise<boolean> }> = { id: "public-api.featureGate" };
export const SESSION_CAPACITY_PORT: StudioV2Port<SessionCapacitySource> = { id: "agents.sessionCapacity" };
/** WS-4 continues a paused session after 5.6b (interface gap, D20). */
export const SESSION_CONTROL_PORT: StudioV2Port<SessionControlPort> = { id: "agents.sessionControl" };
/** WS-16's Matrix AI credit state; credit is offered on 5.6b only when it reports a balance. */
export const CREDIT_STATE_PORT: StudioV2Port<{ balanceUsd(): Promise<number | null> }> = { id: "growth.creditState" };
/** The composer's built-in product analytics; same id and shape as its PRODUCT_ANALYTICS_PORT. */
export const PRODUCT_ANALYTICS_PORT: StudioV2Port<{ capture(event: string, properties: Record<string, string | number | boolean>): void }> = { id: "gateway.productAnalytics" };

/**
 * The one composer for WS-15 gateway routes (spec 2792 "Integration
 * wiring"), so server.ts takes a single mount line. Returns a close function
 * for the gateway shutdown path.
 */
export function registerStudioLifecycleRoutes(app: Hono, options: UsageSummaryRouteOptions & {
  isInteractiveOwner?: (c: Context) => boolean;
  /** The home mirror's readiness, as a sign-out readiness source. */
  homeMirrorStatus?: () => { state: string };
  /** The owner's Postgres (account pool tables); absent means the pool answers 503. */
  ownerDb?: Kysely<any>;
  /** WS-2's feature gate (D25), read at request time; absent means the MATRIX_FLAGS stub. */
  flagOn?: FlagReader;
  /** WS-4's session source, read lazily per request. */
  sessionCapacity?: () => SessionCapacitySource | null;
  /** Provider V3 accounts, for the pool's "Add an account" list. */
  providerAccounts?: () => Promise<ReadonlyArray<{ id: string; vendor: string; authMethod: string | null; accountLabel: string | null; state: string }>>;
  /** WS-4's session control and WS-16's credit state, read lazily (E5). */
  sessionControl?: () => SessionControlPort | null;
  creditBalanceUsd?: () => Promise<number | null>;
  /** Product analytics (LC-23): enums, counts and booleans only. */
  capture?: (event: string, properties: Record<string, string | number | boolean>) => void;
  nativeHarnessHomes?: () => Promise<NativeHarnessHomes | null>;
}): { close(): void; switcher: AccountSwitchPort; harnessHome: HarnessHomeRuntime } {
  app.route("/", createComputerDefaultsRoutes(options));
  app.route("/", createStudioPreferencesRoutes(options));
  const runtimeIdentity = () => ({
    machineId: options.env?.MATRIX_MACHINE_ID ?? null, runtimeSlot: options.env?.MATRIX_RUNTIME_SLOT ?? "primary",
  });
  const nodeRuntime = runtimeIdentity().runtimeSlot.startsWith("owned-");
  const installedCapability = Boolean(options.nativeHarnessHomes || (nodeRuntime
    && (options.env?.MATRIX_NATIVE_HARNESS_HOME || options.env?.MATRIX_MANAGED_HARNESS_HOME)));
  const readHomes = options.nativeHarnessHomes ?? (() => nodeRuntime
    ? readNativeHarnessHomes(options.env ?? {}) : Promise.resolve(null));
  const harnessHome = createHarnessHomeResource({ ...options, runtimeIdentity, supportsNativeHome: async () => (await readHomes()) !== null });
  app.route("/", harnessHome.routes);
  const usageSummary = createUsageSummaryRoutes(options);
  app.route("/", usageSummary.routes);
  app.route("/", createSignOutReadinessRoutes({
    runtimeOwnerId: options.runtimeOwnerId,
    getOwnerId: options.getOwnerId,
    sources: options.homeMirrorStatus ? [homeMirrorReadinessSource(options.homeMirrorStatus)] : [],
    ...(options.env ? { env: options.env } : {}),
    ...(options.flagOn ? { flagOn: options.flagOn } : {}),
  }));
  const poolRepository = options.ownerDb ? new AccountPoolRepository(options.ownerDb) : null;
  const poolReady = poolRepository
    ? poolRepository.bootstrap().then(() => poolRepository, (error: unknown) => {
      console.error("[ai-accounts] pool tables unavailable", error instanceof Error ? error.name : typeof error);
      return null;
    })
    : Promise.resolve(null);
  app.route("/", createAccountPoolRoutes({
    repository: () => poolReady,
    isInteractiveOwner: options.isInteractiveOwner,
    onMemberRemoved: (memberId) => removeHarnessProfile(options.homePath, memberId),
    runtimeOwnerId: options.runtimeOwnerId,
    getOwnerId: options.getOwnerId,
    ...(options.providerAccounts ? { candidates: async (harness) => poolCandidatesFromAccounts(await options.providerAccounts!(), harness) } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.flagOn ? { flagOn: options.flagOn } : {}),
  }));
  const budgetRepository = options.ownerDb ? new BudgetRepository(options.ownerDb) : null;
  const budgetsReady = budgetRepository
    ? budgetRepository.bootstrap().then(() => budgetRepository, (error: unknown) => {
      console.error("[budgets] tables unavailable", error instanceof Error ? error.name : typeof error);
      return null;
    })
    : Promise.resolve(null);
  app.route("/", createBudgetRoutes({
    repository: () => budgetsReady,
    readMonthDaily: usageSummary.readMonthDaily,
    runtimeOwnerId: options.runtimeOwnerId,
    getOwnerId: options.getOwnerId,
    ...(options.env ? { env: options.env } : {}),
    ...(options.flagOn ? { flagOn: options.flagOn } : {}),
  }));
  app.route("/", createCapacityRoutes({
    runtimeOwnerId: options.runtimeOwnerId, getOwnerId: options.getOwnerId,
    ...(options.sessionCapacity ? { sessions: options.sessionCapacity } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.flagOn ? { flagOn: options.flagOn } : {}),
  }));
  const switchEvents = options.ownerDb ? new SwitchEventRepository(options.ownerDb) : null;
  const switchesReady = switchEvents
    ? switchEvents.bootstrap().then(() => switchEvents, (error: unknown) => {
      console.error("[ai-accounts] switch events unavailable", error instanceof Error ? error.name : typeof error);
      return null;
    })
    : Promise.resolve(null);
  const exhaustedPrompts = options.ownerDb ? new ExhaustedPromptRepository(options.ownerDb) : null;
  const promptsReady = exhaustedPrompts
    ? switchesReady.then(async switches => {
      if (!switches) return null;
      await exhaustedPrompts.bootstrap();
      return exhaustedPrompts;
    }).catch((error: unknown) => {
      console.error("[ai-accounts] exhausted prompts unavailable", error instanceof Error ? error.name : typeof error);
      return null;
    })
    : Promise.resolve(null);
  app.route("/", createExhaustedRoutes({
    prompts: () => promptsReady, runtimeOwnerId: options.runtimeOwnerId, getOwnerId: options.getOwnerId,
    ...(options.env ? { env: options.env } : {}),
    ...(options.flagOn ? { flagOn: options.flagOn } : {}),
    ...(options.sessionControl ? { control: options.sessionControl } : {}),
    ...(options.creditBalanceUsd ? { creditBalanceUsd: options.creditBalanceUsd } : {}),
  }));
  const switcher = createAccountSwitcher({
    homePath: options.homePath, pool: () => poolReady, events: () => switchesReady, prompts: () => promptsReady, env: options.env ?? process.env,
    ...(options.flagOn ? { flagOn: options.flagOn } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.capture ? { capture: options.capture } : {}),
  });
  app.route("/", createSwitchRoutes({
    events: () => switchesReady, runtimeOwnerId: options.runtimeOwnerId, getOwnerId: options.getOwnerId,
    getResumeOffer: switcher.getResumeOffer,
    resumeExecutor: () => {
      const control = options.sessionControl?.();
      return control?.resumeOnAccount?.bind(control);
    },
    ...(options.env ? { env: options.env } : {}),
    ...(options.flagOn ? { flagOn: options.flagOn } : {}),
    ...(options.now ? { now: options.now } : {}),
  }));
  const sweep = setInterval(() => {
    void Promise.all([switchesReady, promptsReady]).then(([events, prompts]) => Promise.all([events?.sweep(new Date()), prompts?.sweep(new Date())])).catch((error: unknown) => {
      console.warn("[ai-accounts] switch event sweep failed", error instanceof Error ? error.name : typeof error);
    });
  }, 24 * 60 * 60_000);
  sweep.unref?.();
  // The reset watcher (E5): due waits resume at most once a minute, from the table.
  let resetSweepRunning = false;
  const resetSweep = setInterval(() => {
    if (resetSweepRunning || !options.sessionControl) return;
    resetSweepRunning = true;
    void promptsReady
      .then(async (prompts) => {
        if (!prompts) return;
        await sweepDueResets({ prompts, control: options.sessionControl!, now: new Date() });
      })
      .catch((error: unknown) => console.warn("[ai-accounts] reset sweep failed", error instanceof Error ? error.name : typeof error))
      .finally(() => { resetSweepRunning = false; });
  }, RESET_SWEEP_MS);
  resetSweep.unref?.();
  return {
    switcher,
    harnessHome: {
      async resolve() {
        if (!installedCapability || !await lifecycleFlagOn(options.flagOn, options.env, "studio_v2_lifecycle")) {
          return { state: "legacy" };
        }
        try {
          const preference = await harnessHome.read();
          if (!preference.supported) return { state: "unavailable" };
          const homes = await readHomes();
          return homes
            ? { state: "ready", home: preference.useMyHomeFolder ? homes.native : homes.managed, revision: preference.revision }
            : { state: "unavailable" };
        } catch (error: unknown) {
          console.warn("[harness-home] Launch preference unavailable:", error instanceof Error ? error.name : "UnknownError");
          return { state: "unavailable" };
        }
      },
    },
    close() {
      clearInterval(sweep);
      clearInterval(resetSweep);
      usageSummary.close();
    },
  };
}

/**
 * WS-15's Studio v2 gateway module (decision D18): one line in
 * STUDIO_V2_MODULES. The routes still answer 503 while the flag is off.
 */
export async function startLifecycleStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const getOwnerId = (c: Context) => ctx.optionalPrincipal(c)?.userId ?? null;
  const env = ctx.env as NodeJS.ProcessEnv;
  // Read lazily per request: the port may be provided by a module that starts later.
  const flagOn: FlagReader = async (flag) => {
    const gate = ctx.ports.get(FEATURE_GATE_PORT);
    return gate ? gate.isEnabled(flag) : lifecycleFlagOn(undefined, env, flag as LifecycleFlag);
  };
  const registered = registerStudioLifecycleRoutes(ctx.app, {
    flagOn,
    isInteractiveOwner: (c) => isInteractiveOwnerPrincipal(c, ctx.optionalPrincipal(c)),
    homePath: ctx.homePath,
    runtimeOwnerId: ctx.ownerId,
    getOwnerId,
    ...(ctx.usageHistory ? { history: ctx.usageHistory } : {}),
    homeMirrorStatus: () => ctx.homeMirrorReadiness.getStatus(),
    ...(ctx.kysely ? { ownerDb: ctx.kysely } : {}),
    providerAccounts: async () => (await ctx.aiProviders.getSnapshot()).accounts,
    sessionCapacity: () => ctx.ports.get(SESSION_CAPACITY_PORT),
    capture: (event, properties) => ctx.ports.get(PRODUCT_ANALYTICS_PORT)?.capture(event, properties),
    sessionControl: () => ctx.ports.get(SESSION_CONTROL_PORT),
    creditBalanceUsd: async () => (await ctx.ports.get(CREDIT_STATE_PORT)?.balanceUsd()) ?? null,
    env: ctx.env as NodeJS.ProcessEnv,
  });
  ctx.ports.provide(ACCOUNT_SWITCH_PORT, registered.switcher);
  ctx.ports.provide(HARNESS_HOME_PORT, registered.harnessHome);
  return { close: registered.close };
}
