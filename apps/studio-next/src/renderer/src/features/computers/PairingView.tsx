import { notify } from "@/platform/notifications";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { fixtureActive } from "@/platform/launch";
import mascot from "@/assets/mascot-rabbit-flat.svg";
import { Button, cx, Dot, ErrorBanner, Icon, InfoTip, Input, Pill } from "@matrix-os/studio-ui";
import { PAIR_CODE, type PendingEnrollment } from "./api";
import { formatBytes, OS_NAME, readinessRows, READINESS_DONE } from "./model";
import { openComputerTab } from "./open";
import { countdown, normaliseCode } from "./pairing";
import { PageHeader } from "./parts";
import type { PairingController } from "./use-pairing";

const WAITING_ROWS = [
  { id: "transport", label: "Transport" }, { id: "identity", label: "Non-root identity" }, { id: "engine", label: "Terminal engine" },
  { id: "capacity", label: "Capacity stream" }, { id: "power", label: "Power guard" },
] as const;

/** Figma 87.2 `3381:231414`: the code, who is asking, Approve / Deny, then the five readiness checks. */
export function PairingView({ pairing, onBack }: { pairing: PairingController; onBack(): void }) {
  const { state, now } = pairing;
  const enrollment: PendingEnrollment | null = state.phase === "pending" || state.phase === "deciding" || state.phase === "approved" || state.phase === "denied" ? state.enrollment : null;
  const code = enrollment?.userCode ?? (state.phase === "waiting" || state.phase === "expired" ? state.userCode : pairing.install?.userCode ?? "");
  const expiresAt = enrollment?.expiresAt ?? (state.phase === "waiting" ? state.expiresAt : pairing.install?.expiresAt ?? null);
  const readiness = pairing.previewReadiness;
  const ready = READINESS_DONE(readiness);
  const name = enrollment?.hostname ?? "your computer";
  const title = state.phase === "approved" && ready ? `${name} is ready` : state.phase === "denied" ? `Denied ${name}` : state.phase === "expired" ? "Code expired" : enrollment ? `Pairing ${name}…` : "Waiting for your computer…";
  const subtitle = state.phase === "approved" ? (ready ? "Open it, or start an agent there." : "Approved. Running the checks.") : enrollment ? "Verify the code matches your terminal." : "Run the command there. This page updates when it starts.";

  return (
    <div className="flex flex-col">
      <PageHeader crumbs={["Settings", "Computers", "Pair"]} title={title} subtitle={subtitle}
        aside={<img src={mascot} alt="" width={48} height={62} className="mr-2" />} />

      <div className="mt-5 flex items-start gap-5">
        <section className="flex min-h-[520px] w-[439px] shrink-0 flex-col rounded-lg border border-border-default bg-surface-base px-5 pt-5 pb-5" aria-label="Pairing request">
          <div className="flex items-center gap-2">
            {enrollment ? (
              enrollment.handshakeVerified === false
                ? <Pill tone="failed">Handshake failed</Pill>
                : <Pill tone="done"><span className="inline-flex items-center gap-1.5"><Dot tone="done" />{enrollment.handshakeVerified ? "Handshake verified" : "Key received"}</span></Pill>
            ) : <Pill tone="neutral">{state.phase === "expired" ? "Expired" : "Waiting"}</Pill>}
            {expiresAt && state.phase !== "approved" ? <span className="type-caption text-text-muted">Expires in {countdown(expiresAt, now)}</span> : null}
          </div>

          <div className="mt-3.5 flex flex-col items-center rounded-lg border border-border-default bg-surface-sunken pt-4 pb-3">
            <span className="type-overline text-text-muted">PAIRING CODE</span>
            <span className="mt-1 font-mono text-[28px] leading-9 tracking-[0.06em] text-text-primary" aria-label={`Pairing code ${code.split("").join(" ")}`}>{code || "…"}</span>
          </div>

          <div className="mt-3.5 flex items-center gap-3.5">
            <span aria-hidden className="flex size-24 shrink-0 items-center justify-center rounded-lg border border-border-default bg-surface-base font-mono text-[12px] leading-4 whitespace-pre text-text-muted">{code ? code.replace("-", "\n") : "…"}</span>
            <div className="flex flex-col gap-1">
              <span className="type-body-medium text-text-primary">Approve on phone</span>
              <span className="type-small text-text-muted">Enter the code in Matrix mobile.</span>
            </div>
          </div>

          {enrollment ? <HostIdentity enrollment={enrollment} /> : <CodeEntry onLookUp={pairing.lookUp} />}

          {state.phase === "error" ? <ErrorBanner className="mt-3" message={state.message} /> : null}

          <div className="mt-3.5 flex items-center gap-2">
            {state.phase === "approved" ? (
              <>
                <Button variant="primary" disabled={!state.nodeId} onClick={() => openComputerTab({ id: `node:${state.nodeId ?? ""}`, name, slot: null, node: null })}>Open {name}</Button>
                <Button variant="outline" onClick={onBack}>Add another</Button>
              </>
            ) : state.phase === "denied" || state.phase === "expired" ? (
              <Button variant="primary" onClick={() => { pairing.reissue(); onBack(); }}>New code</Button>
            ) : (
              <>
                <Button variant="primary" disabled={!enrollment} loading={state.phase === "deciding" && state.decision === "approve"} onClick={() => pairing.decide("approve")}>Approve</Button>
                <Button variant="outline" disabled={!enrollment} loading={state.phase === "deciding" && state.decision === "deny"} onClick={() => pairing.decide("deny")}>Deny</Button>
                <div className="flex-1" />
                <Button variant="ghost" icon={ArrowLeft} onClick={onBack}>Command</Button>
              </>
            )}
          </div>
        </section>

        <ReadinessPanel readiness={readiness} />
      </div>
    </div>
  );
}

function HostIdentity({ enrollment }: { enrollment: PendingEnrollment }) {
  const facts = [enrollment.cpuCores ? `${enrollment.cpuCores} cores` : null, enrollment.ramBytes ? `${formatBytes(enrollment.ramBytes)} RAM` : null, enrollment.diskFreeBytes ? `${formatBytes(enrollment.diskFreeBytes)} free` : null].filter(Boolean);
  const transport = enrollment.transport === "tailscale" ? "Tailscale" : enrollment.transport === "ssh" ? "SSH" : "Direct";
  return (
    <div className="mt-3.5 flex flex-col gap-2 rounded-lg border border-border-default bg-surface-sunken px-3 pt-3 pb-3">
      <div className="flex items-center gap-1.5">
        <span className="type-small-medium text-text-primary">Host identity</span>
        <InfoTip>{`Requested from ${enrollment.ipPrefix}. Approve only if this is your computer.`}</InfoTip>
      </div>
      <div className="flex flex-col gap-[5px] font-mono text-[11px] leading-[15px] text-text-muted">
        <span>{[enrollment.hostname, enrollment.osLabel ?? OS_NAME[enrollment.os], enrollment.arch].join(" · ")}</span>
        {facts.length ? <span>{facts.join(" · ")}</span> : null}
        <span className="truncate" title={enrollment.fingerprint}>{enrollment.fingerprint}</span>
        <span className="text-tint-text-done">{enrollment.reachAddress ? `${transport} · ${enrollment.reachAddress}` : transport}</span>
      </div>
    </div>
  );
}

function CodeEntry({ onLookUp }: { onLookUp(code: string): void }) {
  const [value, setValue] = useState("");
  const valid = PAIR_CODE.test(value);
  return (
    <form className="mt-3.5 flex flex-col gap-1.5" onSubmit={(event) => { event.preventDefault(); if (valid) onLookUp(value); }}>
      <label htmlFor="pair-code" className="type-small-medium text-text-primary">Code shown on the computer</label>
      <div className="flex gap-2">
        <Input id="pair-code" placeholder="K7M4-P9Q2" value={value} onChange={(event) => setValue(normaliseCode(event.target.value))} className="flex-1" inputClassName="font-mono" autoComplete="off" spellCheck={false} />
        <Button type="submit" variant="outline" disabled={!valid}>Look up</Button>
      </div>
    </form>
  );
}

function ReadinessPanel({ readiness }: { readiness: PairingController["previewReadiness"] }) {
  const [details, setDetails] = useState(false);
  const rows = readiness ? readinessRows(readiness) : WAITING_ROWS.map((row, index) => ({ id: row.id, title: `${index + 1}. ${row.label}`, detail: "After you approve", state: "pending" as const, pill: { label: "Waiting", tone: "neutral" as const } }));
  return (
    <section className="flex min-w-0 flex-1 flex-col rounded-lg border border-border-default bg-surface-base px-5 pt-5 pb-5" aria-label="Readiness checks">
      <h2 className="m-0 text-[14px] leading-5 font-semibold text-text-primary">Readiness checks</h2>
      <ol className="m-0 mt-3 flex list-none flex-col gap-[13px] p-0">
        {rows.map((row) => (
          <li key={row.id} className="flex h-16 items-center gap-3 rounded-lg border border-border-default px-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="type-body-medium text-text-primary">{row.title}</span>
              <span className={cx("type-caption truncate", row.state === "failed" ? "text-tint-text-failed" : "text-text-muted")}>{row.detail}</span>
            </div>
            <Pill tone={row.pill.tone}>{row.pill.label}</Pill>
          </li>
        ))}
      </ol>
      {fixtureActive("figma") ? (
        // DESIGN FIXTURE: the platform has no tool detection yet (87.5); live pages omit this callout.
        <div className="mt-[13px] flex h-14 items-center gap-3 rounded-lg border border-tint-text-info bg-tint-info px-3">
          <span className="type-small min-w-0 flex-1 text-tint-text-info">Found Claude Code (312) and tmux (2 live).</span>
          <Button variant="primary" onClick={() => notify({ tone: "info", title: "Design fixture", body: "Tool import (87.5) needs detection from the computer first." })}>Import</Button>
        </div>
      ) : null}
      <button type="button" aria-expanded={details} onClick={() => setDetails((open) => !open)} className="type-caption mt-3.5 inline-flex items-center gap-0.5 self-start rounded-sm text-text-primary hover:underline">
        Details <Icon icon={ChevronRight} size={10} className={details ? "rotate-90" : ""} />
      </button>
      {details ? <p className="type-caption m-0 mt-1.5 text-text-muted">Checks run in order from the computer's signed heartbeats. Each stays Waiting until the platform sees it.</p> : null}
    </section>
  );
}
