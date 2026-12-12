import { useEffect, useState } from "react";
import type { RabbitTemplateSummary } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "../RabbitAvatar.js";
import { Button } from "../../Button.js";
import { RabbitsClientError, type RabbitsClient } from "../rabbits-client.js";

const GROUP_LABEL: Record<RabbitTemplateSummary["group"], string> = {
  coding: "Coding", planning: "Planning", releases: "Releases", support: "Support", ops: "Ops and personal", everyday: "Everyday",
};
type Filter = "all" | RabbitTemplateSummary["group"];

/** 34.1 Template gallery: start from a template; schedules start off. */
export function TemplateGallery({ client, onPick, onCreateAgent, onResumeDraft, onClose }: {
  client: RabbitsClient;
  onPick: (template: RabbitTemplateSummary) => void;
  onCreateAgent?: () => void;
  onResumeDraft(): void;
  onClose: () => void;
}) {
  const [templates, setTemplates] = useState<RabbitTemplateSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  useEffect(() => {
    let cancelled = false;
    client.templates().then(
      (list) => { if (!cancelled) setTemplates(list); },
      (error: unknown) => {
        console.warn("[rabbits] templates unavailable", error instanceof RabbitsClientError ? error.code : "UnknownError");
        if (!cancelled) setFailed(true);
      },
    );
    return () => { cancelled = true; };
  }, [client]);
  const groups = (Object.keys(GROUP_LABEL) as Array<RabbitTemplateSummary["group"]>).filter((group) => templates?.some((entry) => entry.group === group));
  const shown = (templates ?? []).filter((entry) => filter === "all" || entry.group === filter);
  return (
    <div className="matrix-rabbit-templates">
      <header className="matrix-rabbits-header">
        <h1>Rabbit templates</h1>
        <span className="matrix-rabbits-count">Start from a template; schedules start off</span>
        <span className="matrix-rabbits-header-spacer" />
        <button type="button" className="matrix-rabbit-back" onClick={onClose}>Back to rabbits</button>
      </header>
      <div className="matrix-rabbit-tabs" role="tablist" aria-label="Template groups">
        <button type="button" role="tab" aria-selected={filter === "all"} onClick={() => setFilter("all")}>All {templates?.length ?? ""}</button>
        {groups.map((group) => <button key={group} type="button" role="tab" aria-selected={filter === group} onClick={() => setFilter(group)}>{GROUP_LABEL[group]}</button>)}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={onResumeDraft}>Resume Hatch draft</Button>
        {onCreateAgent ? <Button size="sm" onClick={onCreateAgent}>Create in Chat</Button> : null}
      </div>
      {failed ? <div className="matrix-rabbits-error" role="alert"><p>Templates couldn't load.</p></div> : null}
      {groups.filter((group) => filter === "all" || filter === group).map((group) => (
        <section key={group} aria-labelledby={`rabbit-templates-${group}`}>
          <h2 id={`rabbit-templates-${group}`} className="matrix-rabbits-sidebar-heading">{GROUP_LABEL[group]}</h2>
          <ul className="matrix-rabbit-template-grid">
            {shown.filter((entry) => entry.group === group).map((entry) => (
              <li key={entry.templateId}>
                <button type="button" className="matrix-rabbit-template" onClick={() => onPick(entry)} aria-label={`${entry.name}: ${entry.description}`}>
                  <span className="matrix-rabbit-template-head"><RabbitAvatar look={entry.look} size={20} />{entry.name}</span>
                  <span className="matrix-rabbit-template-description">{entry.description}</span>
                  <span className="matrix-rabbit-pill">{entry.trigger}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
