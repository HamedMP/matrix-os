import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  BrainOnboardingAdvanceSchema, BrainOnboardingAnswerSchema, BrainOnboardingCompleteSchema, BrainOnboardingLearnedConfirmSchema, BrainOnboardingNotedUpdateSchema,
  BrainSuggestionDecisionSchema, type BrainOnboardingStage,
} from "@matrix-os/contracts/brain";
import { BrainError, brainErrorResponse } from "../errors.js";
import type { BrainFeatureGate } from "../flags.js";
import { BrainOnboardingConflict, type BrainOnboardingService } from "./session-repository.js";
import type { BrainSuggestionService } from "./suggestions.js";
import { HER_BRIEF_ID, type HerVoiceBridge } from "./her-voice.js";
import type { VaultService } from "../vault-service.js";
import { writePersonNotes } from "./person-notes.js";
import type { BrainSourcesService } from "../sources/service.js";
import type { BrainEntityRepository } from "../entities/repository.js";

export interface BrainOnboardingRuntime {
  voice: HerVoiceBridge | null;
  sessions: BrainOnboardingService;
  suggestions: BrainSuggestionService;
  vault: VaultService;
  entities: BrainEntityRepository | null;
  sources: BrainSourcesService | null;
}

const LIMIT = 16 * 1024;
/** Up to 2,000 reviewed `{id, revision}` entries (about 70 bytes each). */
const LEARNED_CONFIRM_LIMIT = 256 * 1024;
/** Stages after C5 was confirmed: person notes exist, or are owed, from here on. */
const BRAIN_ONBOARDING_NOTES_FROM: readonly BrainOnboardingStage[] = ["suggestions", "hatch", "done"];
const tooLarge =(c: Context) => c.json(brainErrorResponse("too_large").body, 413);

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
  app.get("/onboarding", async (c) => {
    const ownerId = owner(c);
    const session = await service().latest(ownerId);
    const sources = runtime().sources;
    const progress = session?.stage === "analysing" && sources && await flags.isEnabled("brain_personal_apps")
      ? await sources.progress(ownerId) : null;
    return c.json({ session, ...(progress ? { progress } : {}) });
  });
  // Whether Her can be talked to: voice is up and Her's interview brief is registered.
  app.get("/onboarding/voice", (c) => {
    const available = runtime().voice?.ensure() ?? false;
    return c.json({ available, briefId: available ? HER_BRIEF_ID : null });
  });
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
  // C5 "Looks right": nothing is written before this; then the learned entities and the move to suggestions, then person notes.
  app.post("/onboarding/learned/confirm", bodyLimit({ maxSize: LEARNED_CONFIRM_LIMIT, onError: tooLarge }), async (c) => {
    const input = BrainOnboardingLearnedConfirmSchema.parse(await c.req.json());
    // One entry per id: the owner reviewed each candidate once.
    const reviewed = [...new Map(input.reviewed.map((entry) => [entry.id, entry])).values()];
    // Learned entities belong to personal apps: with that flag off they stay candidates.
    const repository = runtime().entities;
    const learn = repository && (await flags.isEnabled("brain_personal_apps")) ? repository : null;
    // One transaction: the session move is claimed first (revision, stage `learned`, not expired),
    // then only the reviewed candidates, at the revisions the owner saw, are confirmed (each with
    // its app row). A stale, wrong-stage or failed attempt changes nothing, so it can be retried.
    const { session, confirmed } = learn
      ? await learn.transaction(async (trx) => {
        const moved = await service().confirmLearned(owner(c), input.sessionId, input.baseRevision, trx);
        const confirmed = await learn.confirmReviewedIn(trx, owner(c), reviewed);
        const peopleIds = confirmed.confirmed.filter(({ kind }) => kind === "person").map(({ id }) => id);
        await service().snapshotEntityPeople(trx, owner(c), moved, peopleIds);
        return { session: moved, confirmed };
      })
      : { session: await service().confirmLearned(owner(c), input.sessionId, input.baseRevision), confirmed: null };
    await service().reportStage(owner(c), session, { trackAnalytics: true });
    // After the commit: notes are files (not transactional) and create-only. A note that could not be
    // written does not fail the request (the move is already committed and a replay would conflict):
    // it is reported as pending, and `POST /onboarding/learned/notes` writes what is still missing.
    const notes = await writePersonNotes(runtime().vault, session.noted);
    const entityNotes = learn && confirmed ? await learn.afterConfirmed(owner(c), confirmed) : null;
    const notesFailed = notes.failed + (entityNotes?.failed ?? 0);
    // `unconfirmed`: reviewed entries left as they were (changed since, already decided, or gone).
    return c.json({
      session, people: notes.created + (entityNotes?.created ?? 0), notesFailed, notesPending: notesFailed > 0,
      entities: confirmed?.counts ?? null, unconfirmed: reviewed.length - (confirmed?.confirmed.length ?? 0),
    });
  });
  // Retry for person notes a "Looks right" could not write. Create-only, so it is safe to repeat and
  // never touches a note that exists; only for a session whose C5 was confirmed (suggestions or later).
  app.post("/onboarding/learned/notes", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    await c.req.arrayBuffer();
    const session = await service().latest(owner(c));
    if (!session) throw new BrainError("not_found");
    if (!BRAIN_ONBOARDING_NOTES_FROM.includes(session.stage)) throw new BrainOnboardingConflict(session);
    const people = await service().confirmedPeople(owner(c), session);
    const notes = await writePersonNotes(runtime().vault, people);
    const repository = runtime().entities;
    const entityNotes = repository && await flags.isEnabled("brain_personal_apps")
      ? await repository.retryPersonNotes(owner(c), await service().confirmedEntityPeople(owner(c), session)) : null;
    const notesFailed = notes.failed + (entityNotes?.failed ?? 0);
    return c.json({ people: notes.created + (entityNotes?.created ?? 0), notesFailed, notesPending: notesFailed > 0 });
  });
  app.post("/onboarding/complete", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    const input = BrainOnboardingCompleteSchema.parse(await c.req.json());
    const session = await service().complete(owner(c), input.sessionId, input.baseRevision);
    // After the session is final: person notes are created only when missing, so a retry is harmless.
    await writePersonNotes(runtime().vault, session.noted);
    return c.json({ session });
  });
  app.get("/onboarding/suggestions", async (c) => {
    const session = await service().get(owner(c));
    if (!session) throw new BrainError("not_found");
    return c.json(await runtime().suggestions.ensure(owner(c), session));
  });
  app.post("/onboarding/suggestions/:id/decision", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    const id = z.string().uuid().parse(c.req.param("id"));
    const input = BrainSuggestionDecisionSchema.parse(await c.req.json());
    const decided = await runtime().suggestions.decide(owner(c), id, input.decision, input.baseRevision);
    if (decided.status === "accepted" && decided.app === "brain-people") {
      // After the decision committed; idempotent, so an Undo + Accept never duplicates anyone.
      const session = await service().latest(owner(c));
      if (session) await runtime().suggestions.seedPeople(session.noted);
    }
    return c.json(decided);
  });
  app.get("/onboarding/summary", async (c) => {
    const session = await service().latest(owner(c));
    if (!session) throw new BrainError("not_found");
    const paths = (await runtime().vault.walkNotes()).paths;
    const people = paths.filter((path) => path.startsWith("People/")).length;
    return c.json(await runtime().suggestions.summary(owner(c), session.id, paths.length, session.noted.length, people));
  });
  return app;
}
