import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import type { BrainDatabase } from "../../../packages/gateway/src/brain/database.js";
import type { BrainFeatureGate } from "../../../packages/gateway/src/brain/flags.js";
import { startBrain, type BrainHandle } from "../../../packages/gateway/src/startup/brain.js";
import type { BrainGoogleSourcesPort } from "../../../packages/gateway/src/brain/sources/google.js";
import type { BrainPorts, FreeOnboardingAllowance } from "../../../packages/gateway/src/brain/ports.js";
import type { BrainAnswerPort } from "../../../packages/gateway/src/brain/ask/service.js";
import type { BrainGoogleAskPolicy } from "../../../packages/gateway/src/brain/ask/google-policy.js";
import type { BrainAppPlacer } from "../../../packages/gateway/src/brain/onboarding/suggestions.js";
import type { HerVoicePorts } from "../../../packages/gateway/src/brain/onboarding/her-voice.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

export const OWNER = "user_owner";
export const testAllowance: FreeOnboardingAllowance = {
  reserve: async () => "ok",
  release: async () => undefined,
};

export function flagsOn(on = true): BrainFeatureGate & { set(value: boolean): void; off: Set<string> } {
  let enabled = on;
  const off = new Set<string>();
  return { isEnabled: async (flag: string) => enabled && !off.has(flag), set(value) { enabled = value; }, off };
}

export async function createBrainDb(): Promise<{ db: Kysely<BrainDatabase>; destroy(): Promise<void> }> {
  const instance = await createTestPGlite();
  const db = new Kysely<BrainDatabase>({ dialect: instance.dialect });
  return { db, destroy: () => db.destroy() };
}

export interface BrainHarness {
  home: string;
  app: Hono;
  brain: BrainHandle;
  flags: ReturnType<typeof flagsOn>;
  db: Kysely<BrainDatabase>;
  request(path: string, init?: RequestInit & { as?: string | null }): Promise<Response>;
  close(): Promise<void>;
}

/** A gateway-shaped app: auth middleware sets the principal, then the real Brain startup mounts its routes. */
export async function createBrainHarness(options: { db?: "none"; principal?: string | null; answer?: BrainAnswerPort | null; ports?: BrainPorts; googleSources?: BrainGoogleSourcesPort; googleAskPolicy?: BrainGoogleAskPolicy; sourceNow?: () => Date; appPlacer?: BrainAppPlacer | null; watchVault?: boolean; voicePorts?: () => HerVoicePorts | null; env?: Record<string, string | undefined>; installApps?: boolean; analytics?: (event: string, props: Record<string, string | number | boolean>) => void } = {}): Promise<BrainHarness> {
  const home = await mkdtemp(join(tmpdir(), "brain-home-"));
  // The five suggestable apps ship in home/apps, so a real home has them; tests can opt out.
  if (options.installApps !== false) {
    const { mkdir: makeDir, writeFile: write } = await import("node:fs/promises");
    for (const slug of ["brain-people", "brain-subscriptions", "events", "birthdays", "chores"]) {
      await makeDir(join(home, "apps", slug), { recursive: true });
      await write(join(home, "apps", slug, "matrix.json"), JSON.stringify({ name: slug }));
    }
  }
  const store = options.db === "none" ? null : await createBrainDb();
  const app = new Hono();
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    const as = c.req.header("x-test-principal");
    if (as) setPlatformVerifiedPrincipal(c, as);
    await next();
  });
  const flags = flagsOn();
  const brain = await startBrain({
    app, homePath: home, db: store?.db ?? null, ownerIds: [OWNER], flags,
    env: { MATRIX_COMPUTER_NAME: "Test Mac", ...(options.env ?? {}) },
    answer: options.answer ?? null, onboardingAnswer: options.answer ?? null,
    ports: options.ports, googleSources: options.googleSources, googleAskPolicy: options.googleAskPolicy, sourceNow: options.sourceNow,
    appPlacer: () => options.appPlacer ?? null, watchVault: options.watchVault ?? true,
    analytics: () => options.analytics ?? null, voicePorts: options.voicePorts,
  });
  return {
    home, app, brain, flags, db: store?.db as Kysely<BrainDatabase>,
    request(path, init = {}) {
      const headers = new Headers(init.headers);
      const as = init.as === undefined ? OWNER : init.as;
      if (as) headers.set("x-test-principal", as);
      if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
      return Promise.resolve(app.request(`/api/brain${path}`, { ...init, headers }));
    },
    async close() {
      await brain.close();
      await store?.destroy();
      await rm(home, { recursive: true, force: true });
    },
  };
}
