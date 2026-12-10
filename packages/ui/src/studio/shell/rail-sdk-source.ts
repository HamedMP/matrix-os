import { useMemo } from "react";
import { DEFAULT_STUDIO_RAIL_PREFS, StudioRailPrefsV1Schema, type StudioRailPrefsV1, type StudioRailSetInput } from "@matrix-os/contracts/studio";
import { useRailPreferences, type RailCustomizeController, type RailPreferencesSource, type RailSetResult } from "./rail-preferences.js";

/** The root SDK calls D66 names (`client.studio.rail.get|set`), on the authenticated platform transport. */
export interface RailSdkClient {
  studio: { rail: { get(input: Record<string, never>): Promise<unknown>; set(input: StudioRailSetInput): Promise<unknown> } };
}

export interface RailSdkSourceOptions {
  /**
   * `client.subscribe("studio.rail.events")` on the account stream (A4/S5): call `onEvent` for each
   * committed revision and after a resync. Until the platform stream exists, hosts omit it and
   * the rail rereads when the window regains focus.
   */
  events?: (onEvent: () => void) => () => void;
  /** Where focus and visibility come from; `window` in both hosts. */
  target?: Pick<Window, "addEventListener" | "removeEventListener"> & { document?: Pick<Document, "visibilityState"> };
}

function errorCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : undefined;
}

/** A rail preferences source over the root SDK. One per signed-in account: build a new one on account change. */
export function createSdkRailPreferencesSource(client: RailSdkClient, options: RailSdkSourceOptions = {}): RailPreferencesSource {
  return {
    async get() {
      return StudioRailPrefsV1Schema.parse(await client.studio.rail.get({}));
    },
    async set(input): Promise<RailSetResult> {
      try {
        return { ok: true, prefs: StudioRailPrefsV1Schema.parse(await client.studio.rail.set(input)) };
      } catch (err: unknown) {
        if (errorCode(err) === "conflict") return { ok: false, reason: "conflict" };
        console.warn("[studio] rail preferences write failed", errorCode(err) ?? "unknown");
        return { ok: false, reason: "failed" };
      }
    },
    subscribe(onInvalidate) {
      let active = true;
      const fire = () => { if (active) onInvalidate(); };
      queueMicrotask(fire);
      const stopEvents = options.events?.(fire);
      const target = options.target ?? (typeof window === "undefined" ? undefined : window);
      const onVisible = () => { if (target?.document?.visibilityState !== "hidden") fire(); };
      target?.addEventListener("focus", fire);
      target?.addEventListener("visibilitychange", onVisible);
      return () => {
        active = false;
        stopEvents?.();
        target?.removeEventListener("focus", fire);
        target?.removeEventListener("visibilitychange", onVisible);
      };
    },
  };
}

class RailClientUnavailable extends Error {
  readonly code = "unavailable";
  constructor() { super("Rail client unavailable"); this.name = "RailClientUnavailable"; }
}

/**
 * A rail kept in memory for one session, seeded with the defaults: never read from or written to
 * the account. Revision-checked like the platform writer, so the store behaves the same.
 */
export function createSessionRailPreferencesSource(initial: StudioRailPrefsV1 = DEFAULT_STUDIO_RAIL_PREFS): RailPreferencesSource {
  let row = initial;
  return {
    async get() { return row; },
    async set(input): Promise<RailSetResult> {
      if (input.baseRevision !== row.revision) return { ok: false, reason: "conflict" };
      row = { version: 1, order: input.order, hidden: input.hidden, revision: row.revision + 1 };
      return { ok: true, prefs: row };
    },
    subscribe(onInvalidate) {
      let active = true;
      queueMicrotask(() => { if (active) onInvalidate(); });
      return () => { active = false; };
    },
  };
}

export interface AccountRailPreferencesOptions extends Omit<RailSdkSourceOptions, "target"> {
  /**
   * Dev builds only: with no signed-in owner id (the dev/stub owner), More still opens the picker
   * on a session-only rail, so it can be checked without saved settings. Production leaves it off.
   */
  sessionFallback?: boolean;
}

/**
 * Both hosts' rail (D66): keyed on the signed-in account only, so a computer switch keeps the
 * same store and an account switch starts a new one. `getClient` is read on every call, so it may
 * return whichever account-scoped client the host currently holds. `null` account = signed out.
 */
export function useAccountRailPreferences(
  accountId: string | null,
  getClient: () => RailSdkClient | null,
  options: AccountRailPreferencesOptions = {},
): RailCustomizeController | null {
  const { events, sessionFallback = false } = options;
  const source = useMemo(() => {
    if (!accountId) return sessionFallback ? createSessionRailPreferencesSource() : null;
    const rail = () => {
      const client = getClient();
      if (!client) throw new RailClientUnavailable();
      return client.studio.rail;
    };
    return createSdkRailPreferencesSource({ studio: { rail: { get: (input) => rail().get(input), set: (input) => rail().set(input) } } }, { events });
    // getClient is read lazily on purpose; only the account (and its event stream) defines the source.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, events, sessionFallback]);
  return useRailPreferences(source);
}
