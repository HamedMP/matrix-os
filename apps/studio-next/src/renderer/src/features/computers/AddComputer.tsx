import { Check, ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { SurfaceProps } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { useWorkspace } from "@/platform/workspace";
import mascot from "@/assets/mascot-rabbit-flat.svg";
import { Button, Checkbox, cx, ErrorBanner, Icon, InfoTip, Pill } from "@matrix-os/studio-ui";
import type { ComputeOs, InstallOptions } from "./api";
import { FixIssues } from "./FixIssues";
import { openSshDialog, type AddStep } from "./open";
import { Card, CardTitle, Chip, PageHeader } from "./parts";
import { PairingView } from "./PairingView";
import { SshDialogSlot } from "./SshDialog";
import { usePairing, type PairingController } from "./use-pairing";

/** The "Add a computer" tab: 87.1 choose and run, 87.2 pair and check, 87.4 fix. */
export function AddComputerSurface({ tab }: SurfaceProps) {
  const step: AddStep = tab.params.step === "pair" || tab.params.step === "fix" ? tab.params.step : "add";
  const initialCode = typeof tab.params.userCode === "string" ? tab.params.userCode : null;
  const [options, setOptions] = useState<InstallOptions>({ os: "linux", footprint: "lightweight", transport: "tailscale", browserSidecar: false, keepAwake: true });
  const pairing = usePairing(options, initialCode);
  const go = (next: AddStep) => useWorkspace.getState().updateTab(tab.id, { params: { ...tab.params, step: next } });
  // The computer started enrolling with our code: show who is asking (87.2).
  const phase = pairing.state.phase;
  const showPairing = step === "pair" || (!fixtureActive("figma") && step === "add" && phase !== "idle" && phase !== "waiting" && phase !== "error");

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-7 pr-[38px] pb-10 pl-[52px]">
      {step === "fix" ? <FixIssues /> : showPairing ? <PairingView pairing={pairing} onBack={() => go("add")} /> : <AddComputer options={options} onOptions={setOptions} pairing={pairing} onPair={() => go("pair")} />}
      <SshDialogSlot />
    </div>
  );
}

const OS_CARDS: Array<{ os: ComputeOs; title: string; sub: string }> = [
  { os: "linux", title: "Linux", sub: "x86_64 · arm64" },
  { os: "macos", title: "macOS", sub: "macOS 13+" },
  { os: "windows_wsl", title: "Windows", sub: "WSL2" },
  { os: "raspberry_pi", title: "Raspberry Pi", sub: "arm64 / armv7 · 512 MB+" },
];

const PREFLIGHT = ["OS and arch (static musl)", "Read-only /usr safe", "Init detection", "RAM and disk", "No system writes without confirmation"];

/** Figma 87.1 `3381:230845`: OS, install mode, connection, the one-line command and pre-flight checks. */
function AddComputer({ options, onOptions, pairing, onPair }: { options: InstallOptions; onOptions(next: InstallOptions): void; pairing: PairingController; onPair(): void }) {
  const [details, setDetails] = useState(false);
  const set = <K extends keyof InstallOptions>(key: K, value: InstallOptions[K]) => onOptions({ ...options, [key]: value });
  const command = pairing.install?.command ?? "";
  const copy = async () => {
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      notify({ tone: "success", title: "Command copied", body: "Run it on the computer. This page updates when it starts." });
    } catch (error: unknown) {
      console.warn("[computers] clipboard failed", error instanceof Error ? error.name : "unknown");
      notify({ tone: "warning", title: "Couldn't copy", body: "Select the command and copy it." });
    }
  };

  return (
    <div className="flex flex-col">
      <PageHeader crumbs={["Settings", "Computers", "Add"]} title="Add a computer" subtitle="Linux, Mac, Windows, or Pi." aside={<img src={mascot} alt="" width={48} height={62} className="mr-2" />} />

      <div role="radiogroup" aria-label="Operating system" className="mt-5 grid grid-cols-4 gap-[11px]">
        {OS_CARDS.map((card) => {
          const on = options.os === card.os;
          return (
            <button
              key={card.os}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => set("os", card.os)}
              className={cx("flex h-[60px] flex-col items-start justify-center gap-0.5 rounded-lg border px-3.5 text-left transition-colors", on ? "border-tint-text-info bg-tint-info" : "border-border-default bg-surface-base hover:bg-surface-hover")}
            >
              <span className={cx("type-body-medium", on ? "text-tint-text-info" : "text-text-primary")}>{card.title}</span>
              <span className="type-caption text-text-muted">{card.sub}</span>
            </button>
          );
        })}
      </div>

      {/* Figma 87.1: 633 px + the rest at 1440; narrower (right panel open) the columns share, then stack. */}
      <div className="mt-5 flex flex-wrap items-start gap-5">
        <div className="flex min-w-[440px] flex-[633_1_0%] flex-col gap-[15px]">
          <Card>
            <CardTitle title="1. Install mode" pill={<Pill tone="done">Recommended</Pill>} />
            <div role="radiogroup" aria-label="Install mode" className="mt-3 flex flex-col gap-2.5">
              <ModeOption on={options.footprint === "lightweight"} onSelect={() => set("footprint", "lightweight")} title="Compute node" chips={<><Pill tone="done">Free</Pill><Chip>No root</Chip></>}
                tip="Installs matrix-node + herdr-core in ~/.local/bin" sub="Static Rust binary · 512 MB+ RAM." />
              <ModeOption on={options.footprint === "full"} onSelect={() => set("footprint", "full")} title="Full host" chips={<Chip>4 GB+ · root · 3 free</Chip>}
                tip="Runs the whole Matrix OS there: gateway, Postgres and apps. Needs root." sub="Primary OS with gateway and Postgres." />
            </div>
            <div className="mt-3.5 flex items-center gap-5">
              <Checkbox checked={options.browserSidecar} onChange={(next) => set("browserSidecar", next)}>Browser sidecar</Checkbox>
              <Checkbox checked={options.keepAwake} onChange={(next) => set("keepAwake", next)}>Keep awake</Checkbox>
              <InfoTip>Browser sidecar lets agents browse there. Keep awake holds sleep off while on AC.</InfoTip>
            </div>
          </Card>

          <Card>
            <CardTitle title="2. Run command" pill={<Chip>SHA-256 verified</Chip>} tip={pairing.install ? `Installer SHA-256 ${pairing.install.sha256.slice(0, 12)}…` : "The command checks the installer's published SHA-256."} />
            <div className="mt-4 flex flex-col gap-2 px-3.5">
              {pairing.installError ? <ErrorBanner message={pairing.installError} action={<Button size="sm" variant="outline" onClick={pairing.reissue}>Retry</Button>} /> : !pairing.requested ? (
                <span className="flex items-center gap-1.5">
                  <Button size="sm" variant="outline" onClick={pairing.request}>Show install command</Button>
                  <InfoTip>The command carries a one-time pairing code that lasts 10 minutes, so it's made when you ask for it.</InfoTip>
                </span>
              ) : (
                <code className="type-mono block break-all text-tint-text-done" aria-busy={pairing.issuing}>{command ? `$ ${command}` : "$ …"}</code>
              )}
              <span className="type-mono text-text-faint"># Options: --dry-run · --user · --tarball-file</span>
            </div>
            <div className="mt-5 flex items-center gap-2">
              <Button variant="primary" disabled={!command} onClick={() => void copy()}>Copy</Button>
              <Button variant="outline" onClick={() => openSshDialog({})}>Push via SSH</Button>
              <Button variant="outline" disabled={!pairing.install} onClick={onPair}>Show QR</Button>
            </div>
          </Card>
        </div>

        <div className="flex min-w-[280px] flex-[340_1_0%] flex-col gap-[15px]">
          <Card>
            <CardTitle title="3. Connection" />
            <p className="type-small m-0 mt-2.5 text-text-muted">No open ports needed.</p>
            <div role="radiogroup" aria-label="Connection" className="mt-3 flex flex-col gap-2.5">
              <TransportOption on={options.transport === "tailscale"} onSelect={() => set("transport", "tailscale")} title="Tailscale" sub="Works behind NAT and from phones." />
              <TransportOption on={options.transport === "ssh"} onSelect={() => set("transport", "ssh")} title="SSH" sub="Uses ~/.ssh/config · verifies host key." />
            </div>
          </Card>
          <section className="rounded-lg border border-border-default bg-surface-sunken px-3.5 pt-3 pb-3" aria-label="Pre-flight checks">
            <h3 className="type-small-medium m-0 text-text-primary">Pre-flight checks</h3>
            <ul className="m-0 mt-1.5 flex list-none flex-col gap-[9px] p-0">
              {PREFLIGHT.map((check) => (
                <li key={check} className="type-caption flex items-center gap-1 text-text-muted"><Icon icon={Check} size={11} />{check}</li>
              ))}
            </ul>
            <button type="button" aria-expanded={details} onClick={() => setDetails((open) => !open)} className="type-caption mt-2.5 inline-flex items-center gap-0.5 rounded-sm text-text-primary hover:underline">
              Details <Icon icon={ChevronRight} size={10} className={details ? "rotate-90" : ""} />
            </button>
            {details ? <p className="type-caption m-0 mt-1.5 text-text-muted">The installer runs these before it writes anything and stops at the first failure. The computer then shows a code to approve here.</p> : null}
          </section>
        </div>
      </div>
    </div>
  );
}

function Radio({ on }: { on: boolean }) {
  return <span aria-hidden className={cx("inline-block size-2.5 shrink-0 rounded-full", on ? "bg-text-primary" : "border-[1.5px] border-text-primary")} />;
}

function ModeOption({ on, onSelect, title, chips, tip, sub }: { on: boolean; onSelect(): void; title: string; chips: ReactNode; tip: string; sub: string }) {
  return (
    <div className={cx("flex flex-col gap-2 rounded-lg px-3 py-3", on ? "border-2 border-text-primary" : "border border-border-default")}>
      <div className="flex items-center gap-2">
        <button type="button" role="radio" aria-checked={on} onClick={onSelect} className="type-body-medium inline-flex items-center gap-1.5 rounded-sm text-text-primary">
          <Radio on={on} />{title}
        </button>
        {chips}
        <InfoTip>{tip}</InfoTip>
      </div>
      <button type="button" tabIndex={-1} onClick={onSelect} className="type-small text-left text-text-muted">{sub}</button>
    </div>
  );
}

function TransportOption({ on, onSelect, title, sub }: { on: boolean; onSelect(): void; title: string; sub: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onSelect}
      className={cx("flex flex-col items-start gap-1.5 rounded-lg border px-2.5 py-3 text-left transition-colors", on ? "border-status-done bg-tint-done" : "border-border-default bg-surface-base hover:bg-surface-hover")}
    >
      <span className={cx("type-small-medium inline-flex items-center gap-1", on ? "text-tint-text-done" : "text-text-primary")}>
        <span aria-hidden className={cx("inline-block size-2 rounded-full", on ? "bg-status-done" : "border-[1.5px] border-text-primary")} />
        {title}
      </span>
      <span className="type-caption text-text-muted">{sub}</span>
    </button>
  );
}
