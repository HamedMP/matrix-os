"use client";

import { useEffect, useState } from "react";
import { ChartNoAxesColumn, X } from "lucide-react";
import { Flyout, Icon, Row, Cut } from "../ui/index.js";
import { SessionMark } from "./SessionMark.js";
import { compact, formatElapsed, type SessionUsage } from "./usage-model.js";
import "./sessions.css";

export function Elapsed({ usage }: { usage: SessionUsage }) {
  const { elapsedMs, startedAt } = usage;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (startedAt == null) return;
    const interval = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(interval);
  }, [startedAt]);
  const duration = startedAt == null ? elapsedMs : (elapsedMs ?? 0) + Math.max(0, now - startedAt);
  return formatElapsed(duration);
}

export function Usage({ title, driver, harness, usage, onClose, hasTurns }: {
  title: string; driver?: string | null; harness: string; usage: SessionUsage; onClose: () => void; hasTurns?: boolean;
}) {
  const tokens = [usage.inputTokens, usage.outputTokens, usage.cachedInputTokens];
  const fields = [
    ["Input", usage.inputTokens], ["Output", usage.outputTokens],
    ["Cache reads", usage.cachedInputTokens], ["Total tokens", usage.totalTokens],
  ] as const;
  const known = fields.some(([, count]) => count != null);
  const showBar = tokens.every(count => count != null) && tokens.some(count => (count ?? 0) > 0);
  return <div className="st-lib-usage-panel">
    <header>
      <SessionMark driver={driver} label={harness} />
      <strong>{harness}</strong>
      <Icon icon={X} label="Close menu" action={onClose} />
    </header>
    <Cut>{title}</Cut>
    <dl>
      <div><dt>{usage.startedAt == null ? "Active time" : "Running"}</dt><dd><Elapsed usage={usage} /></dd></div>
      {showBar && <div className="st-lib-usage-bar" aria-hidden>{tokens.map((count, index) => <span key={index} style={{ flex: count ?? 0 }} />)}</div>}
      {known && fields.map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count?.toLocaleString() ?? "—"}</dd></div>)}
    </dl>
    {!known && <small>{hasTurns ? "The provider did not report token counts." : "No token usage recorded."}</small>}
  </div>;
}

export function UsageButton({ usage, title, harness, driver, hasTurns }: {
  usage: SessionUsage; title: string; harness: string; driver?: string | null; hasTurns?: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <>
    <Row className="st-lib-usage-link" title="Session usage" aria-label="Session usage" aria-haspopup="dialog"
      aria-expanded={open} onClick={event => { setAnchor(event.currentTarget); setOpen(!open); }}>
      <ChartNoAxesColumn size={14} aria-hidden />
      <Elapsed usage={usage} />
      <span>· {compact(usage.totalTokens)} tokens</span>
    </Row>
    {anchor && <Flyout anchor={anchor} open={open} label="Session usage" onClose={close}>
      <Usage title={title} driver={driver} harness={harness} usage={usage} onClose={close} hasTurns={hasTurns} />
    </Flyout>}
  </>;
}
