import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  BrainOnboardingAdvanceSchema, BrainOnboardingAnswerSchema, BrainOnboardingCompleteSchema, BrainOnboardingNotedUpdateSchema,
  BrainSuggestionDecisionSchema,
} from "@matrix-os/contracts/brain";
import { BrainError, brainErrorResponse } from "../errors.js";
import type { BrainFeatureGate } from "../flags.js";
import type { BrainOnboardingService } from "./session-repository.js";
import type { BrainSuggestionService } from "./suggestions.js";
import type { VaultService } from "../vault-service.js";

import { writePersonNotes } from "./person-notes.js";
import type { BrainEntityRepository } from "../entities/repository.js";

/** Batches until no candidate is left (bounded); if some remain, the session stays on C5. */
const CONFIRM_MAX_BATCHES = 50;
async function confirmAll(repository: BrainEntityRepository, ownerId: string): Promise<Record<string, number>> {
  const total: Record<string, number> = { person: 0, subscription: 0, important_date: 0, recurring: 0 };
  for (let batch = 0; batch < CONFIRM_MAX_BATCHES; batch++) {
    const counts = await repository.confirmCandidates(ownerId);
    let confirmed = 0;
    for (const [kind, count] of Object.entries(counts)) { total[kind] = (total[kind] ?? 0) + count; confirmed += count; }
    if (confirmed === 0) return total;
  }
  throw new BrainError("capacity");
}

export interface BrainOnboardingRuntime {
  sessions: BrainOnboardingService;
  suggestions: BrainSuggestionService;
  vault: VaultService;
  entities: BrainEntityRepository | null;
}

const LIMIT = 16 * 1024;
const tooLarge = (c: Context) => c.json(brainErrorResponse("too_large").body, 413);

/** Her onboarding (C1–C8), behind `brain_her`. Mounted inside the personal Brain router. */
export function createBrainOnboardingRoutes(runtime: () => BrainOnboardingRuntime, owner: (c: Context) => string, flags: BrainFeatureGate): Hono {
  const app = new Hono();
  const service = () => runtime().sessions;
  app.use("/onboarding/*", async (_c, next) => {
    if (!(await flags.isEnabled("brain_her"))) throw new BrainError("unavailable");
    await next();
  });
  app.use("/onboarding", async (_c, next) => {
    if (!(await flags.isEnabled("brain_her"))) throw new BrainError("unavailable");
    await next();
  });
  app.get("/onboarding", async (c) => c.json({ session: await service().get(owner(c)) }));
  app.post("/onboarding/start", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    await c.req.arrayBuffer();
    return c.json({ session: await service().start(owner(c)) });
  });
  app.post("/onboarding/answers", bodyLimit({ maxSize: LIMIT, onError: tooLarge }), async (c) => {
    const input = BrainOnboardingAnswerSchema.parse(await c.req.json());
    return c.json({ session: await service().answerTurn(owner(c), input.sessionId, input.baseRevision, input.text) });
  });
  app.post("/onboarding/noted", bodyLimit({ maxSize: 32 * 1024, onError: tooLarge }), async (c) => {
    const input = BrainOnboardingNotedUpdateSchema.parse(await c.req.json());
    return c.json({ session: await service().updateNoted(owner(c), input.sessionId, input.baseRevision, input.noted) });
  });
  app.post("/onboarding/stage", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    const input = BrainOnboardingAdvanceSchema.parse(await c.req.json());
    return c.json({ session: await service().advance(owner(c), input.sessionId, input.baseRevision, input.stage) });
  });
  // C5 "Looks right": nothing is written before this; then person notes, the learned entities, and on to suggestions.
  app.post("/onboarding/learned/confirm", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    const input = BrainOnboardingCompleteSchema.parse(await c.req.json());
    const current = await service().get(owner(c));
    if (!current || current.id !== input.sessionId) throw new BrainError("not_found");
    // Idempotent steps first, the session move last: a failure leaves the session on C5, and "Looks
    // right" again is safe (notes are create-only; confirmed entities are not candidates any more).
    const people = await writePersonNotes(runtime().vault, current.noted);
    // Learned entities belong to personal apps: with that flag off they stay candidates.
    const repository = runtime().entities;
    const entities = repository && (await flags.isEnabled("brain_personal_apps")) ? await confirmAll(repository, owner(c)) : null;
    const session = await service().advance(owner(c), input.sessionId, input.baseRevision, "suggestions");
    return c.json({ session, people, entities });
  });
  app.post("/onboarding/complete", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    const input = BrainOnboardingCompleteSchema.parse(await c.req.json());
    return c.json({ session: await service().complete(owner(c), input.sessionId, input.baseRevision) });
  });
  app.get("/onboarding/suggestions", async (c) => {
    const session = await service().get(owner(c));
    if (!session) throw new BrainError("not_found");
    return c.json(await runtime().suggestions.ensure(owner(c), session.id, session.noted));
  });
  app.post("/onboarding/suggestions/:id/decision", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    const id = z.string().uuid().parse(c.req.param("id"));
    const input = BrainSuggestionDecisionSchema.parse(await c.req.json());
    return c.json(await runtime().suggestions.decide(owner(c), id, input.decision, input.baseRevision));
  });
  app.get("/onboarding/summary", async (c) => {
    const session = await service().latest(owner(c));
    if (!session) throw new BrainError("not_found");
    const notes = (await runtime().vault.walkNotes()).paths.length;
    return c.json(await runtime().suggestions.summary(owner(c), session.id, notes, session.noted.length));
  });
  return app;
}
