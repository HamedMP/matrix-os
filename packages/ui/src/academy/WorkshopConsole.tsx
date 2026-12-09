import { useState } from "react";
import { ArrowRight, Check, CircleDot, Loader2, Pause, Play, Power, Trophy, X } from "lucide-react";
import type { AcademyWorkshopClient } from "@matrix-os/client";
import type { WorkshopAction, WorkshopConsole as WorkshopConsoleData, WorkshopSeat } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { RabbitAvatar } from "../rabbits/RabbitAvatar.js";
import { Pill } from "../studio/primitives/Pill.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { StackBar, type AcademyPage } from "./parts.js";

function elapsed(fromIso: string, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(fromIso).getTime()) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function minutesSince(iso: string, now: Date): number {
  return Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
}

function SeatCard({ seat, now }: { seat: WorkshopSeat; now: Date }) {
  const Status = seat.state === "passed" ? CircleDot : seat.state === "stuck" ? CircleDot : Loader2;
  const statusColor = seat.state === "passed" ? "var(--studio-status-done)" : seat.state === "stuck" ? "var(--studio-status-needs-you)" : "var(--studio-status-info)";
  const StepIcon = seat.stepTone === "ok" ? Check : seat.stepTone === "error" ? X : CircleDot;
  return (
    <li className="sx-card ac-seat" data-state={seat.state} aria-label={`Seat ${seat.seat} · ${seat.nickname}`}>
      <div className="ac-row">
        <Status aria-hidden size={12} style={{ color: statusColor }} />
        <span className="ac-strong ac-grow">Seat {String(seat.seat).padStart(2, "0")} · {seat.nickname}</span>
        {seat.flag ? <Pill tone="needs-you">{seat.flag.kind === "hand_up" ? "Hand up" : "Idle"} · {minutesSince(seat.flag.since, now)}m</Pill> : null}
      </div>
      <span className="sx-meta">{seat.line}</span>
      <span className="ac-seat-step" data-tone={seat.stepTone}><StepIcon aria-hidden size={12} />{seat.step}</span>
    </li>
  );
}

/** Workshop facilitator console (Figma 86.13, dark 86.16): exercise progress, seats, leaderboard and who needs you. */
export function WorkshopConsoleBody({ data, client, onChange, Page, now = new Date() }: {
  data: WorkshopConsoleData; client: AcademyWorkshopClient; onChange: (next: WorkshopConsoleData) => void; Page: AcademyPage; now?: Date;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = (action: WorkshopAction) => {
    setBusy(true);
    setError(null);
    client.act({ workshopId: data.id, action }).then(onChange, (cause: unknown) => {
      console.warn("[academy] workshop action failed", cause instanceof Error ? cause.name : "UnknownError");
      setError("Couldn't reach the seats. Try again.");
    }).finally(() => setBusy(false));
  };
  const { exercise } = data;
  const needsYou = data.seats.filter((seat) => seat.state === "stuck");
  const leftMinutes = Math.max(0, Math.round((new Date(exercise.endsAt).getTime() - now.getTime()) / 60_000));
  const actions = (
    <>
      {data.ended ? null : <Pill tone="failed">● Live {elapsed(data.startedAt, now)}</Pill>}
      <Button tone="studio" variant="secondary" size="sm" disabled={busy || data.ended} onClick={() => act({ type: data.paused ? "resume_all" : "pause_all" })}>
        {data.paused ? <><Play aria-hidden />Resume all</> : <><Pause aria-hidden />Pause all</>}
      </Button>
      <Button tone="studio" variant="secondary" size="sm" disabled={busy || data.ended} onClick={() => act({ type: "end" })}><Power aria-hidden />End workshop</Button>
    </>
  );
  const aside = (
    <>
        <div className="ac-row">
          <Trophy aria-hidden size={16} className="ac-ok" />
          <h2 className="sx-section-title ac-grow">Leaderboard</h2>
          <span className="sx-meta ac-faint">Projector view</span>
          <InfoTip label="Nicknames and Advent points only. Never tokens or cost." />
        </div>
        <ol className="ac-board" aria-label="Leaderboard">
          {data.leaderboard.map((row) => (
            <li key={row.rank}>
              <span className="sx-meta">{row.rank}</span>
              <RabbitAvatar look={row.look} size={24} surface="light" />
              <span>{row.nickname}</span>
              <span className="sx-meta">{row.done} of {row.total} ✓</span>
              <span className="ac-strong ac-num">{row.points}</span>
            </li>
          ))}
        </ol>
        <span className="sx-meta ac-faint">{data.scoring}</span>
        <h2 className="sx-section-title">Needs you · {needsYou.length}</h2>
        {needsYou.map((seat) => (
          <div key={seat.seat} className="ac-need">
            <div className="ac-col ac-grow"><span>{seat.nickname} · seat {String(seat.seat).padStart(2, "0")}</span><span className="sx-meta">{seat.line.replace(/^Exercise \d+ · /, "")} · {seat.step}</span></div>
            <Button tone="studio" variant="secondary" size="sm" disabled title="Opens the seat read-only">Open</Button>
          </div>
        ))}
    </>
  );
  return (
    <Page title={`${data.title} · ${data.ended ? "Ended" : "Live"}`} subtitle={`${data.orgName} · ${data.seatsTotal} seats · ${data.facilitator}`} actions={actions} aside={aside}>
      <div className="ac-col" style={{ gap: "var(--studio-space-4)" }} data-testid="workshop-console">
        {error ? <p role="alert" className="sx-banner" style={{ margin: 0 }}>{error}</p> : null}
        <section className="sx-card ac-row" aria-label="Exercise">
          <div className="ac-col ac-grow" style={{ gap: "var(--studio-space-2)" }}>
            <span className="sx-stat-label">Ex. {exercise.index}/{exercise.total} · {leftMinutes}m left</span>
            <span className="ac-strong">{exercise.title}</span>
            <div style={{ maxWidth: 520 }}>
              <StackBar label={`${exercise.counts.passed} passed, ${exercise.counts.working} working, ${exercise.counts.stuck} stuck`}
                parts={[{ value: exercise.counts.passed, tone: "done" }, { value: exercise.counts.working, tone: "info" }, { value: exercise.counts.stuck, tone: "warn" }]} />
            </div>
            <div className="ac-legend">
              <span><span className="ac-dot" data-tone="done" />{exercise.counts.passed} passed</span>
              <span><span className="ac-dot" data-tone="info" />{exercise.counts.working} working</span>
              <span><span className="ac-dot" data-tone="warn" />{exercise.counts.stuck} stuck</span>
            </div>
          </div>
          <div className="ac-col" style={{ alignItems: "flex-end", gap: "var(--studio-space-2)" }}>
            <Button tone="studio" size="sm" disabled={busy || data.ended || exercise.index >= exercise.total} onClick={() => act({ type: "push_next" })}><ArrowRight aria-hidden />Push next</Button>
            <Button tone="studio" variant="ghost" size="sm" disabled={busy || data.ended} onClick={() => act({ type: "send_hint", text: "Re-read the failing test, then ask your agent for a plan." })}>Send hint</Button>
          </div>
        </section>
        <ul className="ac-seats" style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="Seats">
          {data.seats.map((seat) => <SeatCard key={seat.seat} seat={seat} now={now} />)}
        </ul>
        {data.moreSeats > 0 ? <span className="sx-meta">+ {data.moreSeats} seats · Pool resets post-session. Open read-only.</span> : null}
      </div>
    </Page>
  );
}
