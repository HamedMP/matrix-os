"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../Button.js";
import { Switch } from "../studio/primitives/Switch.js";
import type { PrivateNetworkClient, PrivateNetworkStatus } from "../private-network/client.js";
import { isSafeLinkUrl } from "../private-network/presentation.js";
import {
  HarnessHomeSchema, STUDIO_HARNESS_HOME_PATH, UpdateHarnessHomeSchema, type HarnessHome, type UpdateHarnessHome,
} from "@matrix-os/contracts/lifecycle";
import type { ComputerBinding } from "../computers/computer-binding.js";
import { useComputerIdentityDetails } from "../studio/computers/computer-identity-store.js";

export class HarnessHomeConflictError extends Error {
  constructor() { super("revision_conflict"); this.name = "HarnessHomeConflictError"; }
}

export interface HarnessHomeClient {
  get(signal?: AbortSignal): Promise<HarnessHome>;
  set(input: UpdateHarnessHome): Promise<HarnessHome>;
}

/**
 * WS-15 harness-home (requests/ws15-93.6-native-harness-home.md) on the bound computer: the binding adds the D69
 * expected target on the PUT. A 409 is a stale revision.
 */
export function createHarnessHomeClient(binding: Pick<ComputerBinding, "request">): HarnessHomeClient {
  const read = async (response: Response) => {
    if (response.status === 409) throw new HarnessHomeConflictError();
    if (!response.ok) throw new Error(`harness_home_failed_${response.status}`);
    return HarnessHomeSchema.parse(await response.json());
  };
  return {
    get: async (signal) => read(await binding.request(STUDIO_HARNESS_HOME_PATH, signal ? { signal } : {})),
    set: async (input) => read(await binding.request(STUDIO_HARNESS_HOME_PATH, { method: "PUT", body: UpdateHarnessHomeSchema.parse(input) })),
  };
}

/**
 * Use my home folder: disabled until the computer reports support (t14m), then a live switch. A hosted Main computer
 * doesn't support it by design (WS-15), so it reads 'Not available on this computer'; elsewhere support is pending.
 */
function HomeFolderRow({ client, hosted }: { client: HarnessHomeClient | null; hosted: boolean }) {
  const [home, setHome] = useState<HarnessHome | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    if (!client) return;
    const controller = new AbortController();
    client.get(controller.signal).then(
      (next) => { if (!controller.signal.aborted) setHome(next); },
      (failure: unknown) => { if (!controller.signal.aborted) console.warn("[this-computer] harness home read failed", failure instanceof Error ? failure.name : typeof failure); },
    );
    return () => { live.current = false; controller.abort(); };
  }, [client]);

  async function change(on: boolean) {
    if (!client || !home) return;
    setBusy(true);
    setNotice(null);
    try {
      const saved = await client.set({ baseRevision: home.revision, useMyHomeFolder: on });
      if (live.current) setHome(saved);
    } catch (failure: unknown) {
      console.warn("[this-computer] harness home save failed", failure instanceof Error ? failure.name : typeof failure);
      if (failure instanceof HarnessHomeConflictError) {
        try {
          const current = await client.get();
          if (live.current) { setHome(current); setNotice("Changed elsewhere. Showing the current setting."); }
        } catch (reread: unknown) {
          console.warn("[this-computer] harness home re-read failed", reread instanceof Error ? reread.name : typeof reread);
          if (live.current) setNotice("Couldn't save. Try again.");
        }
      } else if (live.current) setNotice("Couldn't save. Try again.");
    } finally {
      if (live.current) setBusy(false);
    }
  }

  const supported = home?.supported === true;
  return (
    <div className="mx-pool__toggle">
      <div>
        <span>Use my home folder</span>
        <small>Keeps ~/.claude and ~/.codex logins working</small>
        {notice ? <small role="status">{notice}</small> : null}
      </div>
      {supported ? null : <span className="mx-this-computer__tag">{hosted ? "Not available on this computer" : "Not available yet"}</span>}
      <Switch label="Use my home folder" checked={home?.useMyHomeFolder === true} disabled={!supported || busy}
        onCheckedChange={(on) => { void change(on); }} />
    </div>
  );
}

/**
 * The card's default title (t14m: the computer's name): 'This computer' only for the machine the app runs on, on every
 * OS (Hamed 15:2x); the hosted primary is 'Main computer'; any other computer its inventory label (lead #14d: a remote
 * owned computer is never 'This computer'). The card shows the identity-store name over it (computerCardId).
 */
export function computerCardName({ local, runtimeSlot, label }: { local: boolean; runtimeSlot: string; label?: string | null; platform?: string }): string {
  if (local) return "This computer";
  if (runtimeSlot === "primary") return "Main computer";
  return label?.trim() || "Own Computer";
}

/** The Studio id whose identity-store name titles the card; null for the local machine, always 'This computer'. */
export function computerCardId({ local, runtimeSlot }: { local: boolean; runtimeSlot: string }): string | null {
  return local ? null : `computer:${runtimeSlot}`;
}

/** The identity-store name (t14m (a): the one display name), defaulting to the card's name. */
function IdentityTitle({ computerId, name }: { computerId: string; name: string }) {
  return <>{useComputerIdentityDetails(computerId, name).name}</>;
}

/** The hosted primary computer: the home folder is unsupported there by design (WS-15 93.6). */
export function isHostedMainComputer({ local, runtimeSlot }: { local: boolean; runtimeSlot: string }): boolean {
  return !local && runtimeSlot === "primary";
}

/** Why the private network can't be switched here, or null when it can. */
function unavailableReason(status: PrivateNetworkStatus): string | null {
  if (!status.supported || status.state === "unsupported") return "Not available on this computer.";
  if (status.state === "not-installed") return "Tailscale isn't installed on this computer.";
  if (status.state === "unavailable") return "The private network isn't answering. Try again later.";
  return null;
}

/**
 * Figma 93.6 'This computer' card (t14m; Figma's 'This Mac', renamed by Hamed 15:2x): the selected computer's own settings above Defaults. 'Reach from my devices' is the
 * private network (spec 2701): on = connected; turning it on starts the connect flow (which may ask to sign in), off
 * disconnects after a confirm. 'Use my home folder' waits for WS-15's per-computer contract.
 */
export function ThisComputerCard({ name, computerId = null, privateNetwork, harnessHome = null, hosted = false }: {
  name: string; privateNetwork: PrivateNetworkClient | null; harnessHome?: HarnessHomeClient | null;
  /** computerCardId: titles the card with this computer's identity-store name. */
  computerId?: string | null;
  /** The hosted Main computer (see isHostedMainComputer). */
  hosted?: boolean;
}) {
  const titleId = useId();
  const [status, setStatus] = useState<PrivateNetworkStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    if (!privateNetwork) return;
    const controller = new AbortController();
    privateNetwork.status(controller.signal).then(
      (next) => { if (!controller.signal.aborted) setStatus(next); },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[this-computer] private network status failed", failure instanceof Error ? failure.name : typeof failure);
        // A status read that fails is a reason, not a failed action.
        setStatus({ supported: true, accessMode: null, state: "unavailable", loginUrl: null, tailnet: null, machine: null, viaPrivateNetwork: false });
      },
    );
    return () => { mounted.current = false; controller.abort(); };
  }, [privateNetwork]);

  async function change(on: boolean) {
    if (!privateNetwork) return;
    setBusy(true);
    setFailed(false);
    setConfirmOff(false);
    try {
      const controller = new AbortController();
      const next = await (on ? privateNetwork.connect(controller.signal) : privateNetwork.disconnect(controller.signal));
      if (mounted.current) setStatus(next);
    } catch (failure: unknown) {
      console.warn("[this-computer] private network change failed", failure instanceof Error ? failure.name : typeof failure);
      if (mounted.current) setFailed(true);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const reason = status ? unavailableReason(status) : privateNetwork ? null : "Not available on this computer.";
  const connected = status?.state === "connected";
  const loginUrl = status?.state === "needs-login" && isSafeLinkUrl(status.loginUrl) ? status.loginUrl : null;
  return (
    <section aria-labelledby={titleId} className="mx-this-computer">
      <h3 id={titleId} className="mx-pool__section-title">{computerId ? <IdentityTitle computerId={computerId} name={name} /> : name}</h3>
      <div className="mx-settings-card mx-pool__behavior-card">
        <HomeFolderRow client={harnessHome} hosted={hosted} />
        <div className="mx-pool__toggle">
          <div>
            <span>Reach from my devices</span>
            <small>Private network only. Never the open LAN.</small>
            {reason ? <small>{reason}</small> : null}
            {loginUrl ? <small><a href={loginUrl} target="_blank" rel="noopener noreferrer">Finish signing in</a></small> : null}
            {failed ? <small role="alert" className="mx-this-computer__error">Couldn't reach the private network. Try again.</small> : null}
          </div>
          <Switch label="Reach from my devices" checked={connected} disabled={!status || reason !== null || busy}
            onCheckedChange={(on) => { if (on) void change(true); else setConfirmOff(true); }} />
        </div>
        {confirmOff ? (
          <div className="mx-this-computer__confirm" role="group" aria-label="Turn off reach from my devices">
            <small>Your other devices lose access to this computer.</small>
            <Button tone="studio" size="sm" variant="ghost" onClick={() => setConfirmOff(false)}>Cancel</Button>
            <Button tone="studio" size="sm" variant="primary" onClick={() => { void change(false); }}>Turn off</Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
