import { useEffect, useState } from "react";
import {
  Activity, BookOpen, Bug, Eye, FileText, Folder, Gauge, Gift, GitPullRequest, Globe, ListChecks, Mail, MessageCircle, Package,
  Receipt, RefreshCw, Search, Shield, Sparkles, Sun, TriangleAlert, Users, type LucideIcon,
} from "lucide-react";
import type { RabbitTemplateSummary } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "../RabbitAvatar.js";
import { LoadError } from "../LoadError.js";
import { RabbitsClientError, type RabbitsClient } from "../rabbits-client.js";

/** 34.1 line icons, keyed by the catalog's `icon`. An unknown key falls back to the template's rabbit. */
const TEMPLATE_ICONS: Readonly<Record<string, LucideIcon>> = {
  activity: Activity, "book-open": BookOpen, bug: Bug, eye: Eye, "file-text": FileText, folder: Folder, gauge: Gauge, gift: Gift,
  "git-pull-request": GitPullRequest, globe: Globe, "list-checks": ListChecks, mail: Mail, "message-circle": MessageCircle,
  package: Package, receipt: Receipt, "refresh-cw": RefreshCw, search: Search, shield: Shield, sun: Sun, "triangle-alert": TriangleAlert,
  users: Users,
};

function TemplateIcon({ entry }: { entry: RabbitTemplateSummary }) {
  const Icon = Object.hasOwn(TEMPLATE_ICONS, entry.icon) ? TEMPLATE_ICONS[entry.icon] : undefined;
  return Icon ? <Icon aria-hidden="true" size={16} data-template-icon={entry.icon} /> : <RabbitAvatar look={entry.look} size={20} />;
}

export const TEMPLATE_GROUP_LABEL: Record<RabbitTemplateSummary["group"], string> = {
  coding: "Coding", planning: "Planning", releases: "Releases", support: "Support", ops: "Ops and personal", everyday: "Everyday",
};
type Filter = "all" | RabbitTemplateSummary["group"];

/** 34.1 Template gallery: start from a template; schedules start off. */
export function TemplateGallery({ client, onPick, onScratch, onClose }: {
  client: RabbitsClient;
  onPick: (template: RabbitTemplateSummary) => void;
  onScratch: () => void;
  onClose: () => void;
}) {
  const [templates, setTemplates] = useState<RabbitTemplateSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    client.templates().then(
      (list) => { if (!cancelled) setTemplates(list); },
      (error: unknown) => {
        console.warn("[rabbits] templates unavailable", error instanceof RabbitsClientError ? error.code : "UnknownError");
        if (!cancelled) setFailed(true);
      },
    );
    return () => { cancelled = true; };
  }, [client, attempt]);
  const groups = (Object.keys(TEMPLATE_GROUP_LABEL) as Array<RabbitTemplateSummary["group"]>).filter((group) => templates?.some((entry) => entry.group === group));
  const shown = (templates ?? []).filter((entry) => filter === "all" || entry.group === filter);
  return (
    <div className="matrix-rabbit-templates">
      <header className="matrix-rabbits-header">
        <h1>New rabbit</h1>
        <span className="matrix-rabbits-count">Start from a template; schedules start off</span>
        <span className="matrix-rabbits-header-spacer" />
        <button type="button" className="matrix-rabbit-back" onClick={onClose}>Back to rabbits</button>
      </header>
      <div className="matrix-rabbit-tabs" role="tablist" aria-label="Template groups">
        <button type="button" role="tab" aria-selected={filter === "all"} onClick={() => setFilter("all")}>All {templates?.length ?? ""}</button>
        {groups.map((group) => <button key={group} type="button" role="tab" aria-selected={filter === group} onClick={() => setFilter(group)}>{TEMPLATE_GROUP_LABEL[group]}</button>)}
        <span className="matrix-rabbits-header-spacer" />
        <button type="button" className="matrix-rabbits-primary" onClick={onScratch}><Sparkles aria-hidden="true" size={13} />Start from scratch</button>
      </div>
      {failed ? <LoadError message="Templates couldn't load." onRetry={() => setAttempt((value) => value + 1)} /> : null}
      {groups.filter((group) => filter === "all" || filter === group).map((group) => (
        <section key={group} aria-labelledby={`rabbit-templates-${group}`}>
          <h2 id={`rabbit-templates-${group}`} className="matrix-rabbits-sidebar-heading">{TEMPLATE_GROUP_LABEL[group]}</h2>
          <ul className="matrix-rabbit-template-grid">
            {shown.filter((entry) => entry.group === group).map((entry) => (
              <li key={entry.templateId}>
                <button type="button" className="matrix-rabbit-template" onClick={() => onPick(entry)} aria-label={`${entry.name}: ${entry.description}`}>
                  <span className="matrix-rabbit-template-head"><TemplateIcon entry={entry} />{entry.name}</span>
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
