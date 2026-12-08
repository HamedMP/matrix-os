import { useState } from "react";
import type { Programme } from "@matrix-os/contracts/discovery";
import type { DiscoveryClient } from "../client/discovery-client.js";
import { AutomationsLibrary } from "./AutomationsLibrary.js";
import { ProjectsBoard } from "./ProjectsBoard.js";

/** Adoption (R27, R28): the projects board and the automations library. */
export function AdoptionView({ client, programme, isAdmin }: { client: DiscoveryClient; programme: Programme; isAdmin: boolean }) {
  const [tab, setTab] = useState<"projects" | "library">("projects");
  return (
    <div className="mdisc-results">
      <div className="mdisc-tabs" role="tablist" aria-label="Adoption">
        <button type="button" role="tab" aria-selected={tab === "projects"} onClick={() => setTab("projects")}>Projects</button>
        <button type="button" role="tab" aria-selected={tab === "library"} onClick={() => setTab("library")}>Automations library</button>
      </div>
      {tab === "projects" ? <ProjectsBoard client={client} programmeId={programme.id} isAdmin={isAdmin} /> : <AutomationsLibrary client={client} programmeId={programme.id} />}
    </div>
  );
}
