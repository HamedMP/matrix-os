import { useCallback, useId, type ReactNode } from "react";
import { Sparkles } from "lucide-react";
import type { SimpleHome as SimpleHomeData, SimpleItemKind, SimpleModeClient } from "@matrix-os/contracts/simple-mode";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { SIMPLE_ITEM_ICONS } from "./icons.js";
import { useSimpleData } from "./use-simple-data.js";

export function greetingFor(now: Date): string {
  const hour = now.getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

function savedLabel(minutes: number): string {
  const hours = Math.round((minutes / 60) * 2) / 2;
  return hours >= 1 ? `Saved about ${hours} ${hours === 1 ? "hour" : "hours"}` : `Saved about ${minutes} min`;
}

function Row({ kind, title, detail, end }: { kind: SimpleItemKind; title: string; detail: string; end: ReactNode }) {
  const Icon = SIMPLE_ITEM_ICONS[kind];
  return (
    <li className="sm-row">
      <Icon aria-hidden strokeWidth={1.75} />
      <span className="sm-row-text"><strong>{title}</strong><span>{detail}</span></span>
      <span className="sm-row-end">{end}</span>
    </li>
  );
}

function Card({ title, empty, children }: { title: string; empty: string; children: ReactNode[] }) {
  const id = useId();
  return (
    <section className="sm-card" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {children.length ? <ul className="sm-rows">{children}</ul> : <p className="sm-empty">{empty}</p>}
    </section>
  );
}

function HomeCards({ data, onReview }: { data: SimpleHomeData; onReview: (id: string) => void }) {
  return (
    <div className="sm-cards">
      <Card title="Needs your OK" empty="Nothing needs your OK.">
        {data.needsYourOk.map((item, index) => (
          <Row key={item.id} kind={item.kind} title={item.title} detail={item.detail}
            end={<Button tone="studio" size="sm" variant={index === 0 ? "primary" : "outline"} aria-label={`Review: ${item.title}`} onClick={() => onReview(item.id)}>Review</Button>} />
        ))}
      </Card>
      <Card title="Running for you" empty="Nothing running right now.">
        {data.running.map((item) => (
          <Row key={item.id} kind={item.kind} title={item.title} detail={item.detail}
            end={item.state === "running" ? <Pill tone="working">Running</Pill> : <Pill tone="info">Scheduled</Pill>} />
        ))}
      </Card>
      <Card title="Done today" empty="Nothing done yet today.">
        {data.doneToday.map((item) => (
          <Row key={item.id} kind={item.kind} title={item.title} detail={savedLabel(item.savedMinutes)} end={<Pill tone="done">Done</Pill>} />
        ))}
      </Card>
    </div>
  );
}

/** Figma 31.1 Simple mode Home. The composer is the host's Chat composer (WS-5), passed in. */
export function SimpleHome({ client, now = () => new Date(), composer, onSuggest, onReview }: {
  client: SimpleModeClient;
  now?: () => Date;
  composer: ReactNode;
  onSuggest: (text: string) => void;
  onReview: (id: string) => void;
}) {
  const home = useSimpleData(useCallback((signal: AbortSignal) => client.home(signal), [client]));
  if (home.kind === "error") return <div className="sm-page"><p className="sm-empty">Home could not load. Try again in a moment.</p></div>;
  if (home.kind === "loading") return <div className="sm-page" aria-busy="true" />;
  const data = home.data;
  return (
    <div className="sm-page">
      <header className="sm-greeting">
        <h2>{greetingFor(now())}, {data.firstName}</h2>
        <p>{data.needApproval} need approval · {data.doneYesterday} done yesterday.</p>
      </header>
      {composer}
      {data.suggestions.length ? (
        <div className="sm-suggestions">
          {data.suggestions.map((text) => (
            <button key={text} type="button" className="sm-chip" onClick={() => onSuggest(text)}>
              <Sparkles aria-hidden strokeWidth={1.75} />{text}
            </button>
          ))}
        </div>
      ) : null}
      <HomeCards data={data} onReview={onReview} />
    </div>
  );
}
