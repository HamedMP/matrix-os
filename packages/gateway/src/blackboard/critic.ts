/**
 * The design critic (spec 2797 → Quality loop; Failure modes; Resource
 * limits). After a compose turn commits, the gateway renders the committed
 * view and a vision pass scores it against a short rubric: hierarchy,
 * density, alignment, and whether it answers the request. Below the bar the
 * kernel gets one revision pass before the summary is sent (compose.ts).
 *
 * - Render: `render.ts` draws the spec as static HTML without owner data. A
 *   `ViewScreenshotter` (a headless browser) turns it into a PNG when one is
 *   wired; the gateway runtime ships none today, so the model reads the HTML.
 * - Route: the turn's own route, and only when the snapshot marks its model
 *   `vision` and its runner can take a one-shot request (`CriticScorer`).
 *   Otherwise the critic is skipped and the turn ends as composed.
 * - Limits: one review at a time per owner (a second is skipped, not queued),
 *   at most 64 owners reviewing, and 20 s for render plus score. A review
 *   that fails or runs out of time is skipped and logged; it never fails the
 *   turn. The screenshotter closes its page in `finally`.
 */
import { z } from "zod/v4";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import type { BlackboardView, Theme } from "@matrix-os/contracts/blackboard";
import type { ComposeRoute } from "./compose-routing.js";
import { renderViewHtml } from "./render.js";
import type { BlockCatalog } from "./validate.js";

export const CRITIC_RUBRIC = ["hierarchy", "density", "alignment", "answers"] as const;
export type CriticCriterion = (typeof CRITIC_RUBRIC)[number];

export const CRITIC_LIMITS = Object.freeze({
  timeoutMs: 20_000,
  /** The mean score a view must reach, out of 5. */
  bar: 3.5,
  /** No single criterion may score below this. */
  floor: 3,
  maxOwners: 64,
  notes: 5,
  noteChars: 200,
});

export const CriticScoreSchema = z.object({
  scores: z.strictObject(Object.fromEntries(CRITIC_RUBRIC.map((key) => [key, z.number().min(1).max(5)])) as Record<CriticCriterion, z.ZodNumber>),
  notes: z.array(z.string().trim().min(1).max(1_000)).max(20).default([]),
});
export type CriticScore = { scores: Record<CriticCriterion, number>; notes: string[] };

export interface CriticRequest {
  route: ComposeRoute;
  /** The owner's words in this turn: the "answers the request" criterion reads them. */
  request: string;
  /** The relay's claim key: the review is held and settled with its compose turn. */
  claimKey: string;
  html: string;
  image: { mediaType: "image/png"; data: Uint8Array } | null;
  signal: AbortSignal;
}

/** One model call on the turn's route. Null when that route cannot take it. */
export interface CriticScorer {
  /** Runners it can call; a turn on any other runner is not reviewed. */
  readonly runners: ReadonlyArray<ComposeRoute["runner"]>;
  score(input: CriticRequest): Promise<unknown | null>;
}

/** A headless browser: HTML in, PNG out. Must close its page before returning. */
export interface ViewScreenshotter {
  capture(html: string, options: { width: number; height: number; signal: AbortSignal }): Promise<Uint8Array>;
}

export type CriticVerdict =
  | { status: "pass"; score: CriticScore }
  | { status: "below"; score: CriticScore }
  | { status: "skipped"; reason: "busy" | "no_route" | "timeout" | "failed" };

export interface CriticReview {
  ownerId: string;
  turnId: string;
  route: ComposeRoute;
  view: BlackboardView;
  theme: Theme;
  request: string;
  signal: AbortSignal;
}

/** What compose needs from the critic. */
export interface TurnCritic {
  /** The route a review would use, or null when the snapshot offers no vision route for the turn. */
  routeFor(snapshot: AiProviderSnapshotV3, route: ComposeRoute): ComposeRoute | null;
  review(input: CriticReview): Promise<CriticVerdict>;
}

interface CriticLog {
  warn(message: string, detail?: Record<string, string>): void;
}

export function meetsBar(score: CriticScore, limits: Pick<typeof CRITIC_LIMITS, "bar" | "floor"> = CRITIC_LIMITS): boolean {
  const values = CRITIC_RUBRIC.map((key) => score.scores[key]);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return mean >= limits.bar && values.every((value) => value >= limits.floor);
}

/** The model's answer, bounded: unknown keys dropped, notes capped and one line each. */
export function parseCriticScore(raw: unknown): CriticScore | null {
  const parsed = CriticScoreSchema.safeParse(raw);
  if (!parsed.success) return null;
  const notes = parsed.data.notes.slice(0, CRITIC_LIMITS.notes).map((note) => note.replace(/\s+/g, " ").slice(0, CRITIC_LIMITS.noteChars));
  return { scores: parsed.data.scores, notes };
}

function hasVision(snapshot: AiProviderSnapshotV3, modelId: string): boolean {
  return snapshot.models.some((model) => (model.id === modelId || model.aliases?.includes(modelId)) && model.capabilities.includes("vision"));
}

export class DesignCritic implements TurnCritic {
  private readonly reviewing = new Set<string>();
  private readonly limits: typeof CRITIC_LIMITS;

  constructor(private readonly options: {
    catalog: BlockCatalog;
    scorer: CriticScorer;
    screenshotter?: ViewScreenshotter;
    log: CriticLog;
    limits?: Partial<typeof CRITIC_LIMITS>;
  }) {
    this.limits = { ...CRITIC_LIMITS, ...options.limits };
  }

  get size(): number {
    return this.reviewing.size;
  }

  routeFor(snapshot: AiProviderSnapshotV3, route: ComposeRoute): ComposeRoute | null {
    if (!this.options.scorer.runners.includes(route.runner)) return null;
    return hasVision(snapshot, route.modelId) ? route : null;
  }

  async review(input: CriticReview): Promise<CriticVerdict> {
    if (this.reviewing.has(input.ownerId) || this.reviewing.size >= this.limits.maxOwners) return { status: "skipped", reason: "busy" };
    this.reviewing.add(input.ownerId);
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(this.limits.timeoutMs)]);
    try {
      const { html } = renderViewHtml({ view: input.view, theme: input.theme, catalog: this.options.catalog });
      const image = this.options.screenshotter
        ? { mediaType: "image/png" as const, data: await this.options.screenshotter.capture(html, { width: 1280, height: 800, signal }) }
        : null;
      signal.throwIfAborted();
      const raw = await this.within(this.options.scorer.score({ route: input.route, request: input.request.slice(0, 2_000), claimKey: `compose-${input.turnId}`, html, image, signal }), signal);
      if (raw === null) return { status: "skipped", reason: "no_route" };
      const score = parseCriticScore(raw);
      if (!score) {
        this.options.log.warn("[blackboard/critic] unreadable score");
        return { status: "skipped", reason: "failed" };
      }
      return meetsBar(score, this.limits) ? { status: "pass", score } : { status: "below", score };
    } catch (error) {
      const timedOut = signal.aborted;
      this.options.log.warn("[blackboard/critic] review skipped", { reason: timedOut ? "timeout" : "failed", error: error instanceof Error ? error.name : "unknown" });
      return { status: "skipped", reason: timedOut ? "timeout" : "failed" };
    } finally {
      this.reviewing.delete(input.ownerId);
    }
  }

  /** A scorer that ignores the signal still cannot hold the turn past the time limit. */
  private within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new Error("aborted"));
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      work.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }
}
