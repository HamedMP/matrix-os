"use client";

import { useEffect, useState } from "react";
import { SystemPage, loadSystemSummary, startComputerUpdate, type SystemSummary } from "@matrix-os/ui/settings";
import { getGatewayUrl } from "@/lib/gateway";
import { SystemSection } from "./SystemSection";

const TIMEOUT_MS = 10_000;

async function getJson(path: string): Promise<unknown> {
  const res = await fetch(`${getGatewayUrl()}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!res.ok) throw new Error(`system_${res.status}`);
  return res.json();
}

async function postJson(path: string, body: unknown): Promise<void> {
  const res = await fetch(`${getGatewayUrl()}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`system_${res.status}`);
}

/**
 * Web · Settings · System (spec 2792 LC-26, Figma 3g.18) on the shared page.
 * Today's System section stays under "Details and repair" (releases, repair,
 * private network). Upgrades stay locked until billing is active.
 */
export function SystemStudioPage({ billingActive }: { billingActive: boolean }) {
  const [summary, setSummary] = useState<SystemSummary | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void loadSystemSummary(getJson).then(
      (next) => { if (live) setSummary(next); },
      (error: unknown) => {
        console.warn("[settings] system info unavailable", error instanceof Error ? error.name : typeof error);
        if (live) setFailed(true);
      },
    );
    return () => { live = false; };
  }, []);
  const details = <SystemSection billingActive={billingActive} />;
  if (!summary) {
    return failed
      ? <div className="mx-system"><p role="alert" className="mx-settings-row__description">Could not reach this computer. Details below may still load.</p>{details}</div>
      : <div className="mx-system" aria-busy="true"><p className="mx-settings-row__description">Loading…</p></div>;
  }
  return (
    <SystemPage
      desktop={null}
      computer={summary.computer}
      channel={summary.channel}
      {...(billingActive ? { onUpdateComputer: () => startComputerUpdate(postJson, summary.channel) } : {})}
      details={details}
    />
  );
}
