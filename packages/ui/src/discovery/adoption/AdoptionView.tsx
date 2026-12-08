import { useState } from "react";
import type { Programme } from "@matrix-os/contracts/discovery";
import type { DiscoveryClient } from "../client/discovery-client.js";
import { AutomationsLibrary } from "./AutomationsLibrary.js";
import { MaturityPanel } from "./MaturityPanel.js";
import { PlaybooksList } from "./PlaybooksList.js";
import { ProjectsBoard } from "./ProjectsBoard.js";
import { ReadinessForm } from "./ReadinessForm.js";
import { ReportView } from "./ReportView.js";

const TABS = [
  { id: "projects", label: "Projects" },
  { id: "library", label: "Automations library" },
  { id: "readiness", label: "Readiness", adminOnly: true },
  { id: "playbooks", label: "Playbooks" },
  { id: "maturity", label: "Maturity" },
  { id: "report", label: "Report" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** Adoption (R27–R32): projects board, automations library, readiness, playbooks, maturity and the report. */
export function AdoptionView({ client, programme, isAdmin, initialTab = "projects" }: { client: DiscoveryClient; programme: Programme; isAdmin: boolean; initialTab?: "projects" | "report" }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const tabs = TABS.filter((t) => !("adminOnly" in t) || isAdmin);
  return (
    <div className="mdisc-results">
      <div className="mdisc-tabs" role="tablist" aria-label="Adoption">
        {tabs.map((t) => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </div>
      {tab === "projects" ? <ProjectsBoard client={client} programmeId={programme.id} isAdmin={isAdmin} /> : null}
      {tab === "library" ? <AutomationsLibrary client={client} programmeId={programme.id} /> : null}
      {tab === "readiness" ? <ReadinessForm client={client} programmeId={programme.id} onFinished={() => setTab("maturity")} /> : null}
      {tab === "playbooks" ? <PlaybooksList client={client} programmeId={programme.id} isAdmin={isAdmin} /> : null}
      {tab === "report" ? <ReportView client={client} programmeId={programme.id} isAdmin={isAdmin} /> : null}
      {tab === "maturity" ? <MaturityPanel client={client} programmeId={programme.id} onStart={() => setTab(isAdmin ? "readiness" : "playbooks")} /> : null}
    </div>
  );
}
