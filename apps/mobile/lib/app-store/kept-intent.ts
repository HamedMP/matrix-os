import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";
import { z } from "zod/v4";

import { releaseAppStoreIntent } from "@/lib/requests/app-store";
import { expectAppStorePurchase } from "./confirm";
import { logAppStore, type AppStoreSession } from "./storekit";

/**
 * How long the server holds a plan intent (APP_STORE_INTENT_LIFETIME_MS);
 * Apple's Ask to Buy waits as long. Older kept intents are dropped.
 */
export const KEPT_INTENT_LIFETIME_MS = 24 * 60 * 60 * 1000;
/** How many replaced intents are kept, as the server follows (MAX_REPLACEMENT_CHAIN). */
const MAX_KEPT_INTENTS = 10;
/**
 * How often 6.1 and the launch give an `unseen` start back again. A start that
 * reaches the platform late does so within seconds; this keeps the retries
 * well inside the platform's 30 releases an hour.
 */
export const UNSEEN_RETRY_MS = 10 * 60 * 1000;
/** Clerk user IDs; the keychain key allows letters, digits, ".", "-" and "_". */
const USER_ID = /^[A-Za-z0-9_]{1,128}$/;

const KeptPlanIntentSchema = z.object({
  intentId: z.uuid(),
  /** Absent for a start the platform never answered: StoreKit never saw it. */
  productId: z.string().min(1).max(128).optional(),
  appAccountToken: z.uuid().optional(),
  keptAt: z.number().int().nonnegative(),
  /** When an `unseen` start was last given back. */
  triedAt: z.number().int().nonnegative().optional(),
  /**
   * - `open`: Apple's sheet had not answered yet. Still open at the next launch,
   *   the app closed before StoreKit answered.
   * - `held`: its purchase may still arrive: pending approval, no answer, an
   *   error that can't tell, a charge not yet applied.
   * - `not_bought`: StoreKit never charged it (the start got no answer, or
   *   StoreKit proved nothing was bought) and giving it back got no answer.
   *   The next purchase gives it back, as do 6.1 and the next launch.
   * - `unseen`: a start that got no answer, which the platform did not hold
   *   when it was given back. The start may still reach it late, so it is
   *   given back with the next purchase, and by 6.1 and the next launch at
   *   most every `UNSEEN_RETRY_MS`; it does not keep the free plan off.
   */
  state: z.enum(["open", "held", "not_bought", "unseen"]),
});
const KeptPlanIntentsSchema = z.array(KeptPlanIntentSchema).max(MAX_KEPT_INTENTS);

/**
 * A plan intent this device holds for an account. The newest is the one the
 * server holds outstanding; the ones it replaced follow, because their
 * purchases can still arrive, and the server holds one again when the newer
 * ends without a purchase (spec 2796, double-billing guards).
 */
export type KeptPlanIntent = z.infer<typeof KeptPlanIntentSchema>;
type KeptState = KeptPlanIntent["state"];

/**
 * Starts this launch is still waiting on: kept as `not_bought` until the
 * platform answers, and given back by nothing but their own purchase. One
 * purchase runs at a time, and each removes its own.
 */
const starting = new Set<string>();

/**
 * Changes to the kept list run one at a time, so a give-back answering late
 * cannot write over a purchase that started meanwhile.
 */
let queue: Promise<void> = Promise.resolve();
function serial<T>(change: () => Promise<T>): Promise<T> {
  const run = queue.then(change);
  // The caller gets the failure; the next change still runs.
  queue = run.then(() => undefined, (error: unknown) => logAppStore("kept_intent_change_failed", error));
  return run;
}

function keyOf(session: AppStoreSession): string | null {
  const userId = session.account?.()?.userId;
  return userId && USER_ID.test(userId) ? `matrix.app-store.plan-intent.${userId}` : null;
}

/** The plan intents kept for the signed-in account, newest first; lapsed ones are dropped. */
export function readKeptPlanIntents(session: AppStoreSession, now = Date.now()): Promise<KeptPlanIntent[]> {
  return serial(() => readKept(session, now));
}

async function readKept(session: AppStoreSession, now = Date.now()): Promise<KeptPlanIntent[]> {
  const key = keyOf(session);
  if (!key) return [];
  try {
    const stored = await getItemAsync(key);
    if (!stored) return [];
    const kept = KeptPlanIntentsSchema.safeParse(JSON.parse(stored));
    const live = kept.success ? kept.data.filter((intent) => now - intent.keptAt < KEPT_INTENT_LIFETIME_MS) : [];
    if (!kept.success || live.length < kept.data.length) await writeKept(session, live);
    return live;
  } catch (error: unknown) {
    logAppStore("kept_intent_unreadable", error);
    return [];
  }
}

/** The newest kept intent the platform may hold for this device, or null: while there is one, 6.1 keeps the free plan off. */
export async function readKeptPlanIntent(session: AppStoreSession, now = Date.now()): Promise<KeptPlanIntent | null> {
  return firstHeldPlanIntent(await readKeptPlanIntents(session, now));
}

/** The newest of `kept` the platform may hold: an `unseen` start does not count. */
export function firstHeldPlanIntent(kept: readonly KeptPlanIntent[]): KeptPlanIntent | null {
  return kept.find((intent) => intent.state !== "unseen") ?? null;
}

/** Whether the keychain took the list. With no account to keep it for, there is nothing to take. */
async function writeKept(session: AppStoreSession, intents: KeptPlanIntent[]): Promise<boolean> {
  const key = keyOf(session);
  if (!key) return true;
  try {
    if (intents.length === 0) await deleteItemAsync(key);
    else await setItemAsync(key, JSON.stringify(intents.slice(0, MAX_KEPT_INTENTS)));
    return true;
  } catch (error: unknown) {
    // The server still holds them; the device just can't name them, and they lapse after a day.
    logAppStore("kept_intent_unwritable", error);
    return false;
  }
}

function change(session: AppStoreSession, edit: (kept: KeptPlanIntent[]) => KeptPlanIntent[] | null): Promise<boolean> {
  return serial(async () => {
    const edited = edit(await readKept(session));
    return edited ? writeKept(session, edited) : true;
  });
}

/**
 * Keeps the id of a plan purchase about to start, before the platform is
 * asked, as `not_bought`: StoreKit has not seen it. When the answer is lost the
 * device can still give it back. Until `endPlanIntentStart`, no give-back but
 * the purchase's own takes it. `false` when the keychain did not take it, so
 * nothing is asked.
 */
export async function keepStartingPlanIntent(session: AppStoreSession, intentId: string, now = Date.now()): Promise<boolean> {
  starting.add(intentId);
  const kept = await change(session, (intents) => [{ intentId, keptAt: now, state: "not_bought" }, ...intents]);
  if (!kept) starting.delete(intentId);
  return kept;
}

/** The purchase is done waiting on its start: from now on a give-back may take it. */
export function endPlanIntentStart(intentId: string): void {
  starting.delete(intentId);
}

/**
 * The platform answered the start: the intent goes to Apple's sheet (`open`),
 * and the intents its request gave back go. `false` when the keychain did not
 * take it, so the sheet does not open.
 */
export function keepPlanIntent(
  session: AppStoreSession,
  intent: { intentId: string; productId: string; appAccountToken: string },
  gaveBack: readonly string[],
  now = Date.now(),
): Promise<boolean> {
  const started: KeptPlanIntent = { ...intent, keptAt: now, state: "open" };
  const given = new Set(gaveBack);
  return change(session, (kept) => {
    const left = kept.filter((entry) => !given.has(entry.intentId));
    const at = left.findIndex((entry) => entry.intentId === intent.intentId);
    return at >= 0 ? left.map((entry, index) => index === at ? started : entry) : [started, ...left];
  });
}

/** Records what StoreKit's answer says about this intent's purchase. */
export async function markKeptPlanIntent(session: AppStoreSession, intentId: string, state: KeptState): Promise<void> {
  await change(session, (kept) => kept.some((intent) => intent.intentId === intentId)
    ? kept.map((intent) => intent.intentId === intentId ? { ...intent, state } : intent)
    : null);
}

/**
 * Its purchase was applied: the server holds neither this intent nor any it
 * replaced, so they are forgotten. Newer ones stay.
 */
export async function forgetKeptPlanIntent(session: AppStoreSession, intentId: string): Promise<void> {
  await change(session, (kept) => {
    const at = kept.findIndex((intent) => intent.intentId === intentId);
    return at >= 0 ? kept.slice(0, at) : null;
  });
}

/**
 * Its purchase was charged and the server could not apply it, so the server
 * closed it and holds the one it replaced again; or the platform refused its
 * start, so it never existed. Returns what this device now holds first.
 */
export async function dropKeptPlanIntent(session: AppStoreSession, intentId: string): Promise<KeptPlanIntent | null> {
  let left: KeptPlanIntent[] = [];
  await change(session, (kept) => {
    left = kept.filter((intent) => intent.intentId !== intentId);
    return left;
  });
  return left[0] ?? null;
}

/**
 * Gives an intent back once StoreKit never charged it. The server answers with
 * the replaced intent it holds again, if any, and the device keeps from that
 * one on; intents kept since, newer than this one, stay. Without an answer the
 * intent is marked `not_bought` for the next try. A start that never got an
 * answer and that the platform does not hold becomes `unseen`, since it may
 * still arrive.
 */
export async function releaseKeptPlanIntent(
  session: AppStoreSession,
  intentId: string,
  now = Date.now(),
): Promise<{ answered: boolean; holder: KeptPlanIntent | null }> {
  const answer = await releaseAppStoreIntent(session.getToken, intentId);
  let left: KeptPlanIntent[] = [];
  const edit = (at: number, kept: KeptPlanIntent[], intent: KeptPlanIntent) =>
    kept.map((entry, index) => index === at ? intent : entry);
  if (!answer.ok) {
    await change(session, (kept) => {
      left = kept;
      const at = kept.findIndex((intent) => intent.intentId === intentId);
      if (at < 0) return null;
      // An unseen start never kept the free plan off, and an unanswered try does not change that.
      const intent = kept[at]!;
      left = edit(at, kept, intent.state === "unseen" ? { ...intent, triedAt: now } : { ...intent, state: "not_bought" });
      return left;
    });
    return { answered: false, holder: firstHeldPlanIntent(left) };
  }
  const { released, reopenedIntentId } = answer.value;
  // Read after the answer: a purchase confirmed meanwhile has already left the chain.
  await change(session, (kept) => {
    left = kept;
    const at = kept.findIndex((intent) => intent.intentId === intentId);
    if (at < 0) return null;
    const intent = kept[at]!;
    if (!released && !intent.productId) {
      left = edit(at, kept, { ...intent, state: "unseen", triedAt: now });
      return left;
    }
    const older = kept.slice(at + 1);
    const reopened = reopenedIntentId ? older.findIndex((entry) => entry.intentId === reopenedIntentId) : -1;
    // Released with nothing reopened: the server holds none of the older ones any more.
    left = [...kept.slice(0, at), ...(reopened >= 0 ? older.slice(reopened) : released ? [] : older)];
    return left;
  });
  return { answered: true, holder: firstHeldPlanIntent(left) };
}

/**
 * Gives back, newest first, the kept intents StoreKit never charged, and any
 * `also` names, until one gets no answer or one whose purchase may still
 * arrive comes next. Returns what this device then holds first: 6.1 keeps the
 * free plan off while there is one.
 */
export async function giveBackUnbought(
  session: AppStoreSession,
  also: (intent: KeptPlanIntent) => boolean = () => false,
  now = Date.now(),
): Promise<KeptPlanIntent | null> {
  const tried = new Set<string>();
  for (let tries = 0; tries < MAX_KEPT_INTENTS; tries += 1) {
    // Picked under the queue, so a start this launch still waits on is never taken for a leftover one.
    const next = await serial(async () => nextToGiveBack(await readKept(session, now), tried, also, now));
    if (!next) break;
    tried.add(next.intentId);
    const { answered, holder } = await releaseKeptPlanIntent(session, next.intentId, now);
    if (!answered) break;
    if (holder) expectKeptPlanIntent(session, holder);
  }
  return readKeptPlanIntent(session, now);
}

/**
 * The next kept intent to give back, newest first. Nothing past a start this
 * launch still waits on, or past one whose purchase may still arrive; an
 * `unseen` start given back in the last `UNSEEN_RETRY_MS` is passed over.
 */
function nextToGiveBack(
  kept: readonly KeptPlanIntent[],
  tried: ReadonlySet<string>,
  also: (intent: KeptPlanIntent) => boolean,
  now: number,
): KeptPlanIntent | null {
  for (const intent of kept) {
    if (starting.has(intent.intentId)) return null;
    if (tried.has(intent.intentId)) continue;
    if (intent.state === "unseen") {
      if (now - (intent.triedAt ?? intent.keptAt) >= UNSEEN_RETRY_MS) return intent;
      continue;
    }
    return intent.state === "not_bought" || also(intent) ? intent : null;
  }
  return null;
}

/** Sends a kept intent with its purchase whenever Apple finishes it, then forgets it. */
export function expectKeptPlanIntent(session: AppStoreSession, intent: KeptPlanIntent): void {
  const { intentId, productId, appAccountToken } = intent;
  // A start the platform never answered never reached Apple: there is nothing to expect.
  if (!productId || !appAccountToken) return;
  expectAppStorePurchase(productId, { intentId, appAccountToken, onConfirmed: () => forgetKeptPlanIntent(session, intentId) });
}
