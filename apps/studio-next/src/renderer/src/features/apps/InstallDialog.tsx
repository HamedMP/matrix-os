import { ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { STORE_INSTALL_TERMINAL, type StoreInstallPlan, type StoreListingView } from "@matrix-os/contracts/store";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { Button, Dialog, ErrorBanner, PermissionRow, Pill, Step, type StepState } from "@matrix-os/studio-ui";
import { appsApi, AppsApiError, type StoreJob } from "./api";
import { AppIcon } from "./AppIcon";
import { openApp } from "./actions";
import { installError, INSTALL_STEP_LABELS, stepState } from "./install-model";
import { useApps } from "./store";

const POLL_MS = 700;
const POLL_LIMIT = 200;

interface InstallState {
  listing: StoreListingView | null;
  /** Bumped after each finished install so Store views reread their install state. */
  completed: number;
  begin(listing: StoreListingView): void;
  close(): void;
  finished(): void;
}

export const useInstall = create<InstallState>((set) => ({
  listing: null,
  completed: 0,
  begin: (listing) => set({ listing }),
  close: () => set({ listing: null }),
  finished: () => set((state) => ({ completed: state.completed + 1 })),
}));

type Phase = { kind: "planning" } | { kind: "review"; plan: StoreInstallPlan } | { kind: "installing"; job: StoreJob } | { kind: "error"; message: string };

/** Install (79.5 review, 79.6 permissions, 79.7 installing, 79.8 installed) in one dialog. */
export function InstallDialog() {
  const client = useClient();
  const listing = useInstall((state) => state.listing);
  const close = useInstall((state) => state.close);
  const [phase, setPhase] = useState<Phase>({ kind: "planning" });
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (!listing) return;
    let current = true;
    setPhase({ kind: "planning" });
    appsApi.plan(listing.id).then(
      (plan) => { if (current) setPhase({ kind: "review", plan }); },
      (error: unknown) => { if (current) setPhase({ kind: "error", message: installError(error instanceof AppsApiError ? error : null) }); },
    );
    return () => { current = false; };
  }, [listing]);

  const jobId = phase.kind === "installing" ? phase.job.id : null;
  const terminal = phase.kind === "installing" && STORE_INSTALL_TERMINAL.includes(phase.job.state);
  useEffect(() => {
    if (!jobId || terminal) return;
    let polls = 0;
    let current = true;
    const timer = setInterval(() => {
      polls += 1;
      if (polls > POLL_LIMIT) { clearInterval(timer); setPhase({ kind: "error", message: "Installing is taking too long. Check My apps in a minute." }); return; }
      appsApi.job(jobId).then(
        (job) => {
          if (!current) return;
          setPhase({ kind: "installing", job });
          if (job.state === "installed") { useInstall.getState().finished(); void useApps.getState().refresh(); }
        },
        (error: unknown) => console.warn("[apps] install poll failed", error instanceof Error ? error.message : "unknown"),
      );
    }, POLL_MS);
    return () => { current = false; clearInterval(timer); };
  }, [jobId, terminal]);

  if (!listing) return null;

  const start = async (plan: StoreInstallPlan) => {
    setStarting(true);
    try {
      // Optional integrations are skipped; required ones connect later and the app runs in limited mode until then.
      const skipped = plan.integrations.filter((item) => item.optional).map((item) => item.id);
      setPhase({ kind: "installing", job: await appsApi.start(plan, skipped) });
    } catch (error: unknown) {
      setPhase({ kind: "error", message: installError(error instanceof AppsApiError ? error : null) });
    } finally {
      setStarting(false);
    }
  };

  const job = phase.kind === "installing" ? phase.job : null;
  const done = job?.state === "installed";
  const footer = phase.kind === "review" ? (
    <>
      <Button variant="ghost" onClick={close}>Cancel</Button>
      <Button variant="primary" loading={starting} disabled={phase.plan.incompatible !== null} onClick={() => void start(phase.plan)}>{phase.plan.alreadyInstalled ? "Reinstall" : "Install"}</Button>
    </>
  ) : done ? (
    <>
      <Button variant="ghost" onClick={close}>Close</Button>
      <Button variant="primary" onClick={() => { openApp(shellContext(client), { slug: listing.slug, name: listing.name, launchUrl: job.launchPath ?? `/apps/${listing.slug}/` }); close(); }}>Open {listing.name}</Button>
    </>
  ) : <Button variant="ghost" onClick={close}>{phase.kind === "error" || job?.state === "failed" ? "Close" : "Hide"}</Button>;

  return (
    <Dialog open onClose={close} title={done ? `${listing.name} is ready` : `Get ${listing.name}`} description={listing.tagline} width={480} footer={footer}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <AppIcon slug={listing.icon.type === "system" ? listing.icon.slug : undefined} name={listing.name} size={40} />
          <div className="flex min-w-0 flex-col">
            <span className="type-body-medium text-text-primary">{listing.name}</span>
            <span className="type-small text-text-muted">{listing.creator.name} · v{listing.version}</span>
          </div>
          <span className="min-w-0 flex-1" />
          {listing.firstParty ? <Pill tone="done">Made by Matrix</Pill> : null}
        </div>
        {phase.kind === "planning" ? <span className="type-small text-text-muted">Checking what it needs…</span> : null}
        {phase.kind === "error" ? <ErrorBanner message={phase.message} /> : null}
        {phase.kind === "review" ? (
          <>
            {phase.plan.incompatible ? <ErrorBanner message={`Needs Matrix ${phase.plan.incompatible.minVersion} or newer. This computer has ${phase.plan.incompatible.currentVersion}.`} /> : null}
            <PermissionRow icon={ShieldCheck} title={`Installs on ${phase.plan.computer.name}`} detail={phase.plan.permissions.length ? phase.plan.permissions.map((item) => `${item.serviceName}: ${item.actions.join(", ").replaceAll("_", " ")}`).join(" · ") : "Uses only its own tables. Nothing else on your computer."} />
            {phase.plan.integrations.length ? (
              <div className="flex flex-wrap gap-1.5">
                {phase.plan.integrations.map((item) => <Pill key={item.id} tone={item.optional ? "neutral" : "info"}>{item.name}{item.optional ? " · optional" : ""}</Pill>)}
              </div>
            ) : null}
          </>
        ) : null}
        {job ? (
          <div className="flex flex-col gap-2.5">
            {INSTALL_STEP_LABELS.map((label, index) => <Step key={label} index={index + 1} label={label} state={stepState(job, index) as StepState} />)}
            {job.state === "failed" ? <ErrorBanner message={installError(new AppsApiError(500, job.errorCode))} /> : null}
            {done && job.limitedBy.length ? <span className="type-small text-text-muted">Runs in limited mode until you connect {job.limitedBy.join(", ").replaceAll("_", " ")}.</span> : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
