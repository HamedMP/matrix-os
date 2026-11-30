"use client";

import { MessageSquareText, Plus } from "lucide-react";
import { Button } from "../Button.js";

/** Open seats along the factory line: who does each stage. Drawn from brand hues, not stock art. */
const SEATS = [
  { x: 60, hue: "green", role: "Engineer", stage: "Implement", kind: "seat" },
  { x: 178, hue: "gold", role: "Reviewer", stage: "Review", kind: "seat" },
  { x: 296, hue: "blue", role: "Checks", stage: "Tests and CI", kind: "machine" },
  { x: 414, hue: "coral", role: "You", stage: "Ship gate", kind: "you" },
] as const;

function SeatMark({ seat }: { seat: (typeof SEATS)[number] }) {
  const { x } = seat;
  if (seat.kind === "machine") {
    return <>
      <rect x={x - 24} y={86} width={48} height={48} rx={14} fill={`var(--ct-${seat.hue}-100)`} />
      <path d={`M${x - 9} ${110} l6 6 l12 -13`} fill="none" stroke={`var(--ct-${seat.hue}-800)`} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
    </>;
  }
  if (seat.kind === "you") {
    return <>
      <circle cx={x} cy={110} r={30} fill={`var(--ct-${seat.hue}-100)`} />
      <circle cx={x} cy={110} r={34} fill="none" stroke="var(--ct-gold-300)" strokeWidth={2} />
      <circle cx={x} cy={102} r={7} fill={`var(--ct-${seat.hue}-800)`} />
      <path d={`M${x - 13} ${124} a13 11 0 0 1 26 0`} fill={`var(--ct-${seat.hue}-800)`} />
    </>;
  }
  return <>
    <circle cx={x} cy={110} r={30} fill={`var(--ct-${seat.hue}-100)`} />
    <circle cx={x} cy={110} r={30} className="ct-line-art__seat" style={{ fill: "none", stroke: `var(--ct-${seat.hue}-800)`, opacity: 0.45 }} />
    {[[-14, -12], [12, -14], [16, 10], [-12, 15], [0, -20], [-20, 2]].map(([dx, dy]) => <circle key={`${dx}:${dy}`} cx={x + dx!} cy={110 + dy!} r={1.8} fill={`var(--ct-${seat.hue}-300)`} />)}
    <path d={`M${x - 7} 110 h14 M${x} ${103} v14`} className="ct-line-art__plus" style={{ stroke: `var(--ct-${seat.hue}-800)` }} />
  </>;
}

export function FactoryLineArt() {
  return <svg className="ct-line-art" viewBox="0 0 480 200" aria-hidden focusable="false">
    <path d="M60 110 H414" className="ct-line-art__track" />
    {SEATS.map((seat, index) => <g key={seat.stage} className="ct-line-art__seat-group" style={{ "--ct-i": index } as React.CSSProperties}>
      <SeatMark seat={seat} />
      <text x={seat.x} y={168} textAnchor="middle" className="ct-line-art__label" style={{ fill: "var(--ct-ink, currentColor)", fontWeight: 600 }}>{seat.role}</text>
      <text x={seat.x} y={186} textAnchor="middle" className="ct-line-art__label" style={{ fontWeight: 400 }}>{seat.stage}</text>
    </g>)}
    <g className="ct-line-art__runner">
      <g transform="translate(43 44)">
        <rect width={34} height={24} rx={6} className="ct-line-art__card" style={{ stroke: "var(--ct-line-strong)", strokeWidth: 1 }} />
        <rect x={6} y={7} width={16} height={3} rx={1.5} className="ct-line-art__card-line" />
        <rect x={6} y={14} width={22} height={3} rx={1.5} className="ct-line-art__card-line" style={{ opacity: 0.6 }} />
      </g>
    </g>
  </svg>;
}

/** First run for the owner: what a factory is, and the two ways to start. */
export function FirstRunHero({ hasFactory, onHire, onDescribe }: { hasFactory: boolean; onHire(): void; onDescribe?(): void }) {
  return <section className="ct-hero" aria-labelledby="ct-hero-title" data-slot="control-tower-first-run">
    <div className="ct-hero__copy">
      <h2 id="ct-hero-title" className="ct-hero__title">Build your AI engineering team</h2>
      <p className="ct-hero__text">
        Hire engineers and reviewers that work on their own computers. Hand them a card; they build it, review it, run the checks,
        and wait for you at the ship gate. You stay in the loop from Chat, Slack or Linear.
      </p>
      <div className="ct-hero__actions">
        <Button onClick={onHire}><Plus size={16} aria-hidden />Hire your first employee</Button>
        {onDescribe ? <Button variant="secondary" onClick={onDescribe}>
          <MessageSquareText size={16} aria-hidden />{hasFactory ? "Change your factory in Chat" : "Describe a factory in Chat"}
        </Button> : null}
      </div>
    </div>
    <div className="ct-hero__art"><FactoryLineArt /></div>
  </section>;
}
