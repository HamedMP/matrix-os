import { useRef, useState } from "react";
import { Check, Copy, Link2 } from "lucide-react";
import { Button } from "../../Button.js";
import { Pill } from "../../studio/primitives/Pill.js";
import { TriggerMark } from "./FactoryTriggers.js";
import { triggers } from "./trigger-fixtures.js";
import "./factory.css";

export function FactoryTriggeredRun({ triggerId }: { triggerId: string }) {
  const trigger = triggers.find(row => row.id === triggerId);
  const card = useRef<HTMLElement>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  if (!trigger) return <p className="fx-padding">Run unavailable</p>;
  const linear = trigger.id === "linear";
  const id = linear ? "ENG-812" : trigger.source;
  const title = linear ? id + " · Add CSV export to reports" : trigger.name;
  const summary = linear
    ? "Picked up ENG-812. I will add an export service, a CSV writer and an Export button in Reports, then run the verification gate."
    : "Picked up " + trigger.name + ". The run is linked to its source.";
  async function copySummary() {
    try {
      await navigator.clipboard.writeText(summary);
      setCopyState("copied");
    } catch (error) {
      console.warn("[factory-preview] Copy unavailable", error instanceof Error ? error.name : "UnknownError");
      setCopyState("failed");
    }
  }
  return <section className="fx-frame fx-linked" aria-label="Triggered run">
    <a className="fx-origin" href={"#ticket-" + id} onClick={event => {
      event.preventDefault();
      card.current?.focus();
      card.current?.scrollIntoView?.({ block: "nearest" });
    }}><Link2 size={14} />Started from <TriggerMark source={trigger.source} /><strong>{id}</strong> · {linear ? "Yuhan assigned it to Matrix" : trigger.context}</a>
    <p className="fx-summary">{summary}</p>
    <div className="fx-model"><Button tone="studio" variant="ghost" size="sm" aria-label="Copy response" onClick={copySummary}>{copyState === "copied" ? <Check /> : <Copy />}</Button>
      <span>Opus 5 · 14s</span>{copyState !== "idle" && <span role="status">{copyState === "copied" ? "Copied" : "Copy unavailable"}</span>}
    </div>
    <article ref={card} tabIndex={-1} id={"ticket-" + id} className="fx-origin-card">
      <header><TriggerMark source={trigger.source} /><h2>{title}</h2><Pill tone="working">In progress</Pill></header>
      <p>{linear ? "Assigned to Matrix by Yuhan · 09:14. Matrix posts progress and the PR link back to this ticket." : trigger.context}</p>
      <ol>{(linear ? ["Started on cloud worker 3. Plan: export service, CSV writer, button in Reports.", "Verification passed. PR #4133 is ready: preview and screenshots attached."] : ["Started on " + trigger.computer + "."]).map((message, index) => (
        <li key={message}><span className="fx-matrix-avatar" aria-hidden>M</span>Matrix · {index ? "09:41" : "09:15"} <span>{message}</span></li>
      ))}</ol>
    </article>
  </section>;
}
