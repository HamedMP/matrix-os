import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { useEffect, useMemo, useState } from "react";
import { fixtureActive } from "@/platform/launch";
import { RECONNECT_EVENT } from "@/shell/commands";

const RECOVER_MS = 10_000;
import { FIGMA_ACCOUNTS, FIGMA_ROUTES } from "../fixtures";
import { useSettings } from "../store";
import { accountRows, poolRanks, routeRows, type AccountRowView, type RouteRow } from "./model";
import { isPoolHarness, usePools } from "./pools";

export interface ProviderView {
  status: "idle" | "loading" | "ready" | "error";
  refreshing: boolean;
  snapshot: ProviderSettingsSnapshot | null;
  readOnly: boolean;
  routes: RouteRow[];
  accounts: AccountRowView[];
  fixture: boolean;
}

/** A clock that ticks once a minute, so "resets in" captions stay true without re-fetching. */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * The provider snapshot as rows. Loads on mount (cached 30 s); a cold gateway can take a while, so
 * callers render skeleton rows until it lands. `?fixture=figma` returns the Figma sample rows.
 */
export function useProviderView(): ProviderView {
  const fixture = fixtureActive("figma");
  const provider = useSettings((state) => state.provider);
  const load = useSettings((state) => state.loadProviders);
  const pools = usePools((state) => state.pools);
  const loadPool = usePools((state) => state.load);
  const now = useMinuteClock();

  useEffect(() => {
    if (!fixture) void load();
  }, [fixture, load]);

  // A gateway blip leaves a read-only snapshot (or an error) behind. Re-read every 10 s while the page
  // shows one, and at once on window focus or ⌘⇧R, so it recovers without leaving the page.
  const stuck = provider.status === "error" || provider.snapshot?.access.mode === "read_only";
  useEffect(() => {
    if (fixture || !stuck) return;
    const retry = () => { if (document.visibilityState === "visible") void load({ force: true }); };
    const timer = setInterval(retry, RECOVER_MS);
    window.addEventListener("focus", retry);
    window.addEventListener(RECONNECT_EVENT, retry);
    return () => { clearInterval(timer); window.removeEventListener("focus", retry); window.removeEventListener(RECONNECT_EVENT, retry); };
  }, [fixture, stuck, load]);

  // Fallback ranks come from each harness's pool; load pools for harnesses that have accounts.
  const harnesses = useMemo(() => (provider.snapshot?.harnesses ?? []).filter((harness) => harness.accountIds.length > 0).map((harness) => harness.harness), [provider.snapshot]);
  useEffect(() => {
    if (fixture) return;
    for (const harness of harnesses) if (isPoolHarness(harness) && !usePools.getState().pools[harness]) void loadPool(harness);
  }, [fixture, harnesses, loadPool]);

  return useMemo(() => {
    if (fixture) return { status: "ready", refreshing: false, snapshot: null, readOnly: false, routes: FIGMA_ROUTES, accounts: FIGMA_ACCOUNTS, fixture: true };
    const snapshot = provider.snapshot;
    const ranks = Object.assign({}, ...Object.values(pools).map((entry) => poolRanks(entry?.pool))) as Record<string, number>;
    return {
      status: provider.status,
      refreshing: provider.refreshing,
      snapshot,
      readOnly: snapshot?.access.mode === "read_only",
      routes: snapshot ? routeRows(snapshot) : [],
      accounts: snapshot ? accountRows(snapshot, now, ranks) : [],
      fixture: false,
    };
  }, [fixture, provider, pools, now]);
}
