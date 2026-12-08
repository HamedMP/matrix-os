import { useEffect, useState } from "react";
import {
  SystemPage, loadSystemSummary, startComputerUpdate,
  type DesktopUpdateState, type SystemDesktopVersion, type SystemSummary,
} from "@matrix-os/ui/settings";
import { invoke } from "../../../lib/operator";
import { useConnection } from "../../../stores/connection";
import SystemSection from "./SystemSection";

const STATES: Readonly<Record<string, DesktopUpdateState>> = {
  "up-to-date": "up-to-date", checking: "checking", downloading: "downloading", ready: "ready",
};

async function readDesktopVersion(): Promise<SystemDesktopVersion | null> {
  try {
    const [app, update] = await Promise.all([invoke("app:get-version", {}), invoke("update:get-state", {})]);
    return { version: app.version, state: STATES[update.status] ?? "unknown", availableVersion: update.version ?? null };
  } catch (error: unknown) {
    console.warn("[settings] desktop version unavailable", error instanceof Error ? error.name : typeof error);
    return null;
  }
}

/**
 * Electron Desktop · Settings · System (spec 2792 LC-26, Figma 3g.18): this
 * app's version and update next to the connected computer's, from the same
 * shared page as Web. Today's System section stays under "Details and repair".
 */
export default function SystemStudioPage() {
  const api = useConnection((state) => state.api);
  const [desktop, setDesktop] = useState<SystemDesktopVersion | null>(null);
  const [summary, setSummary] = useState<SystemSummary | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void readDesktopVersion().then((next) => { if (live) setDesktop(next); });
    if (api) {
      void loadSystemSummary((path) => api.get<unknown>(path, { timeoutMs: 10_000 })).then(
        (next) => { if (live) setSummary(next); },
        (error: unknown) => {
          console.warn("[settings] system info unavailable", error instanceof Error ? error.name : typeof error);
          if (live) setFailed(true);
        },
      );
    }
    return () => { live = false; };
  }, [api]);
  const details = <SystemSection />;
  if (!summary) {
    return failed || !api
      ? <div className="mx-system"><p role="alert" className="mx-settings-row__description">Could not reach this computer. Details below may still load.</p>{details}</div>
      : <div className="mx-system" aria-busy="true"><p className="mx-settings-row__description">Loading…</p></div>;
  }
  return (
    <SystemPage
      desktop={desktop}
      computer={summary.computer}
      channel={summary.channel}
      onUpdateComputer={() => startComputerUpdate(async (path, body) => { await api!.post<unknown>(path, body, { timeoutMs: 10_000 }); }, summary.channel)}
      onRestartDesktop={() => { void invoke("update:install", {}).catch((error: unknown) => console.warn("[settings] desktop install failed", error instanceof Error ? error.name : typeof error)); }}
      details={details}
    />
  );
}
