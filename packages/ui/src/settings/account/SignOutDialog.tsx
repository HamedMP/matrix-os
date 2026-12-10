import { useEffect, useState } from "react";
import { Check, LogOut } from "lucide-react";
import { SignOutReadinessSchema, type SignOutReadiness } from "@matrix-os/contracts/lifecycle";
import { Button } from "../../Button.js";
import { Dialog } from "../../Dialog.js";

type Readiness = { status: "checking" } | { status: "ready"; value: SignOutReadiness } | { status: "unknown" };

/**
 * Sign out (spec 2792 LC-21, Figma L13.1 3187:145629). Says what keeps
 * running, lists anything still on its way (Wait / Sign out anyway), and
 * never says "all synced" when nothing was checked. Signing out is never
 * optimistic: the button shows progress until the host confirms.
 */
export function SignOutDialog({ deviceLabel, loadReadiness, onSignOut, onClose }: {
  deviceLabel: string;
  loadReadiness(signal: AbortSignal): Promise<unknown>;
  onSignOut(): Promise<void>;
  onClose(): void;
}) {
  const [readiness, setReadiness] = useState<Readiness>({ status: "checking" });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    loadReadiness(AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]))
      .then((value) => {
        const parsed = SignOutReadinessSchema.safeParse(value);
        if (!controller.signal.aborted) setReadiness(parsed.success ? { status: "ready", value: parsed.data } : { status: "unknown" });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[account] sign-out readiness unavailable", error instanceof Error ? error.name : typeof error);
        setReadiness({ status: "unknown" });
      });
    return () => controller.abort();
  }, [loadReadiness]);

  const pending = readiness.status === "ready" ? readiness.value.items : [];
  const signOut = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await onSignOut();
    } catch (error: unknown) {
      console.warn("[account] sign-out failed", error instanceof Error ? error.name : typeof error);
      setFailed(true);
      setBusy(false);
    }
  };

  return (
    <Dialog open tone="studio" aria-label="Sign out of Matrix?" className="mx-signout" onClose={() => { if (!busy) onClose(); }}>
      <h2 className="st-dialog-title">Sign out of Matrix?</h2>
      <p className="st-dialog-desc">You can sign back in any time.</p>
      <ul className="mx-signout__facts">
        <li><Check aria-hidden size={14} />Agents keep running on your Matrix computers.</li>
        <li><Check aria-hidden size={14} />{deviceLabel} stays usable as a local terminal.</li>
      </ul>
      {readiness.status === "checking" ? <p className="mx-signout__note" aria-live="polite">Checking for work still on its way…</p> : null}
      {readiness.status === "unknown" ? <p className="mx-signout__note">Matrix couldn’t check for unsynced work.</p> : null}
      {pending.length > 0 ? (
        <div className="mx-dialog__pending">
          <p>Still on its way:</p>
          <ul>{pending.map((item, index) => <li key={`${item.kind}-${index}`}>{item.label}</li>)}</ul>
        </div>
      ) : null}
      {failed ? <p className="mx-settings-error" role="alert">Sign-out didn’t finish. Try again.</p> : null}
      <div className="st-dialog-footer">
        <Button tone="studio" variant="ghost" size="md" onClick={onClose} disabled={busy}>{pending.length > 0 ? "Wait" : "Cancel"}</Button>
        <Button tone="studio" variant="primary" size="md" onClick={() => void signOut()} disabled={busy || readiness.status === "checking"}>
          <LogOut aria-hidden />{busy ? "Signing out…" : pending.length > 0 ? "Sign out anyway" : "Sign out"}
        </Button>
      </div>
    </Dialog>
  );
}
