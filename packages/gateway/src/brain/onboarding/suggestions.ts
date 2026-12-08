import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { sql, type Kysely } from "kysely";
import {
  BRAIN_UNDO_WINDOW_MS, type BrainNotedChip, type BrainOnboardingState, type BrainOnboardingSummary, type BrainSuggestion, type BrainSuggestionsResponse,
  BrainOnboardingStateSchema, BrainSuggestableAppSchema,
} from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "../database.js";
import { BrainError } from "../errors.js";
import { seedPeopleApp } from "./seed-apps.js";
import { BrainOnboardingConflict } from "./session-repository.js";

type App = BrainSuggestion["app"];
const APP_TITLES: Readonly<Record<App, string>> = {
  "brain-people": "People", "brain-subscriptions": "Subscriptions", events: "Events", birthdays: "Birthdays & dates", chores: "Chores",
};
/** Server-side grace on top of the 5 s Undo the UI shows. */
const UNDO_GRACE_MS = 3_000;

// desktop.icons.placeNew from WS-9 (createNewAppPlacer, cf555f3034), read through the Studio v2 port
// `desktop.icons.placeNew` (D20). Defined here with the same id and shape until WS-9 exports its token.
export type BrainAppPlacementResult = "added" | "already-present" | "desktop-full" | "not-found" | "failed";
export interface BrainAppPlacer {
  placeNew(slug: string): Promise<BrainAppPlacementResult>;
}

export class BrainSuggestionConflict extends BrainError {
  constructor(readonly current: BrainSuggestion | null) {
    super("conflict");
  }
}

/** Which apps fit what was Noted, each with one line on why. Deterministic; no model call. */
export function suggestApps(noted: readonly BrainNotedChip[]): Array<{ app: App; why: string }> {
  const people = noted.filter((chip) => chip.kind === "person");
  const family = people.filter((chip) => chip.detail && /wife|husband|partner|son|daughter|kid|child|mother|mom|mum|father|dad|brother|sister/.test(chip.detail));
  const out: Array<{ app: App; why: string }> = [];
  if (people.length > 0) out.push({ app: "brain-people", why: `Keep in touch with ${people.slice(0, 2).map((chip) => chip.label).join(" and ")}${people.length > 2 ? ` and ${people.length - 2} more` : ""}.` });
  if (people.length > 0 || noted.some((chip) => chip.kind === "date")) out.push({ app: "birthdays", why: "Never miss a birthday or an important date." });
  if (family.length > 0 || noted.some((chip) => chip.kind === "routine" || /flatmate|roommate/.test(chip.detail ?? ""))) {
    out.push({ app: "chores", why: "Share the chores fairly at home." });
  }
  if (noted.some((chip) => chip.kind === "place" || chip.kind === "interest")) out.push({ app: "events", why: "Keep trips, tickets and plans in one place." });
  out.push({ app: "brain-subscriptions", why: "See what you pay for every month, and what renews soon." });
  // Names are up to 80 characters each; keep every explanation within the contract's 160.
  return out.map((entry) => ({ ...entry, why: entry.why.length <= 160 ? entry.why : `${entry.why.slice(0, 159).trimEnd()}…` }));
}

function toSuggestion(row: { id: string; payload: unknown; status: string; revision: number; undo_until: Date | null }): BrainSuggestion {
  const payload = row.payload as { app: App; why: string };
  return {
    id: row.id, kind: "app", app: payload.app, title: APP_TITLES[payload.app], why: payload.why,
    status: row.status as BrainSuggestion["status"], revision: Number(row.revision),
    undoUntil: row.undo_until ? new Date(row.undo_until).toISOString() : null,
  };
}

export class BrainSuggestionService {
  /** `placer` is read at decision time (WS-9 provides it as a Studio v2 port); null leaves apps in the launcher. */
  constructor(
    private readonly db: Kysely<BrainDatabase>,
    private readonly placer: () => BrainAppPlacer | null = () => null,
    private readonly now: () => Date = () => new Date(),
    /** Whether the app is in the owner's ~/apps; only installed apps are offered or accepted. */
    private readonly installed: (app: string) => Promise<boolean> = async () => true,
  ) {}

  /** Creates the session's suggestions once (ON CONFLICT DO NOTHING), then lists them with exact counts. */
  async ensure(ownerId: string, session: BrainOnboardingState): Promise<BrainSuggestionsResponse> {
    if (session.stage !== "suggestions") throw new BrainOnboardingConflict(session);
    const offered: Array<{ app: App; why: string }> = [];
    for (const entry of suggestApps(session.noted)) if (await this.installed(entry.app)) offered.push(entry);
    const rows = offered.map((entry) => ({ session_id: session.id, owner_id: ownerId, kind: "app" as const, key: entry.app, payload: JSON.stringify(entry) }));
    return this.db.transaction().execute(async (trx) => {
      const current = await trx.selectFrom("brain_onboarding_sessions").select("id")
        .where("id", "=", session.id).where("owner_id", "=", ownerId).where("revision", "=", session.revision)
        .where("stage", "=", "suggestions").where("status", "=", "active").where("expires_at", ">", this.now())
        .forUpdate().executeTakeFirst();
      if (!current) throw new BrainOnboardingConflict(null);
      if (rows.length > 0) {
        await trx.insertInto("brain_suggestions").values(rows).onConflict((oc) => oc.columns(["session_id", "kind", "key"]).doNothing()).execute();
      }
      return this.list(ownerId, session.id, trx);
    });
  }

  async list(ownerId: string, sessionId: string, db = this.db): Promise<BrainSuggestionsResponse> {
    const rows = await db.selectFrom("brain_suggestions").select(["id", "payload", "status", "revision", "undo_until"])
      .where("owner_id", "=", ownerId).where("session_id", "=", sessionId).orderBy("created_at").orderBy("key").limit(20).execute();
    const suggestions = rows.map(toSuggestion);
    const count = (status: BrainSuggestion["status"]) => suggestions.filter((entry) => entry.status === status).length;
    return { suggestions, counts: { accepted: count("accepted"), declined: count("declined"), pending: count("pending") } };
  }

  /** Accept, Not now, or Undo the last decision within its window: one revision-checked UPDATE each. */
  async decide(ownerId: string, id: string, decision: "accept" | "not_now" | "undo", baseRevision: number): Promise<BrainSuggestion> {
    const now = this.now();
    if (decision === "accept") {
      const target = await this.db.selectFrom("brain_suggestions").select("key").where("id", "=", id).where("owner_id", "=", ownerId).executeTakeFirst();
      // Never report an app as set up when it is not there to open.
      if (!target || !(await this.installed(target.key))) throw new BrainError("not_found");
    }
    const suggestion = await this.db.transaction().execute((trx) => this.recordDecision(trx, ownerId, id, decision, baseRevision, now));
    // Desktop placement is an independent, idempotent effect. The app is available from the launcher even if placement fails.
    const placer = suggestion.status === "accepted" ? this.placer() : null;
    if (placer) {
      const placed = await placer.placeNew(suggestion.app).catch((error: unknown) => {
        console.warn("[brain] app placement failed:", error instanceof Error ? error.name : typeof error);
        return "failed" as const;
      });
      if (placed !== "added" && placed !== "already-present") console.info(`[brain] ${suggestion.app} not placed on the Desktop: ${placed}`);
    }
    return suggestion;
  }

  private async recordDecision(db: Kysely<BrainDatabase>, ownerId: string, id: string, decision: "accept" | "not_now" | "undo", baseRevision: number, now: Date) {
    const query = db.updateTable("brain_suggestions").where("id", "=", id).where("owner_id", "=", ownerId).where("revision", "=", baseRevision)
      .where((eb) => eb.exists(eb.selectFrom("brain_onboarding_sessions").select("id")
        .whereRef("id", "=", "brain_suggestions.session_id").where("owner_id", "=", ownerId)
        .where("stage", "=", "suggestions").where("status", "=", "active").where("expires_at", ">", this.now())
        .forUpdate()));
    const row = decision === "undo"
      ? await query.set({ status: sql`coalesce(previous_status, 'pending')`, previous_status: null, undo_until: null, revision: sql`revision + 1` })
        .where("undo_until", ">", new Date(now.getTime() - UNDO_GRACE_MS)).returningAll().executeTakeFirst()
      : await query.set({ previous_status: sql`status`, status: decision === "accept" ? "accepted" : "declined",
        undo_until: new Date(now.getTime() + BRAIN_UNDO_WINDOW_MS), revision: sql`revision + 1` }).returningAll().executeTakeFirst();
    if (!row) {
      const current = await db.selectFrom("brain_suggestions").select(["id", "payload", "status", "revision", "undo_until"])
        .where("id", "=", id).where("owner_id", "=", ownerId).executeTakeFirst();
      if (!current) throw new BrainError("not_found");
      throw new BrainSuggestionConflict(toSuggestion(current));
    }
    const suggestion = toSuggestion(row);
    if (suggestion.status === "accepted" && suggestion.app === "brain-people") {
      const session = await db.selectFrom("brain_onboarding_sessions").select(["confirmed_people", "noted"])
        .where("id", "=", row.session_id).where("owner_id", "=", ownerId).executeTakeFirstOrThrow();
      // Older completed reviews predate the confirmed_people snapshot.
      const people = BrainOnboardingStateSchema.shape.noted.parse(session.confirmed_people ?? session.noted);
      await seedPeopleApp(db, people);
    }
    return suggestion;
  }

  /** C8: only accepted apps, read back from the database, plus true counts. */
  async summary(ownerId: string, sessionId: string, notes: number, noted: number, people: number): Promise<BrainOnboardingSummary> {
    const accepted = (await this.list(ownerId, sessionId)).suggestions.filter((entry) => entry.status === "accepted");
    return { apps: accepted.map((entry) => ({ app: entry.app, title: entry.title, path: `apps/${entry.app}/index.html` })), notes, noted, people };
  }
}

/** True when ~/apps/<app>/matrix.json is a real file (never followed through a link). */
export async function isOwnerAppInstalled(homePath: string, app: string): Promise<boolean> {
  if (!BrainSuggestableAppSchema.safeParse(app).success) return false;
  try {
    const dir = await lstat(join(homePath, "apps", app));
    if (!dir.isDirectory()) return false;
    return (await lstat(join(homePath, "apps", app, "matrix.json"))).isFile();
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
    throw error;
  }
}
