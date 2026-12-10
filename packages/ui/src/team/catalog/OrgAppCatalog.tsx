import { useState } from "react";
import { KeyRound, Lock, Plus } from "lucide-react";
import { Button } from "../../Button.js";
import { SidebarSearch } from "../../studio/primitives/SidebarSearch.js";
import { Pill } from "../../studio/primitives/Pill.js";
import { orgApps, type OrgAppPreview } from "./catalog-fixtures.js";
import { OrgAppCover } from "./OrgAppCover.js";
import { OrgAppDetail } from "./OrgAppDetail.js";
import "./org-app-catalog.css";

export function OrgAppCatalog({ onSelect, onNew }: { onSelect: (app: OrgAppPreview) => void; onNew: () => void }) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const visible = orgApps.filter(app => [app.name, app.group, app.owner].some(value => value.toLowerCase().includes(search)));
  return <section className="org-app-catalog" aria-label="Org apps">
    <header className="org-app-toolbar"><h1>Org apps</h1><span>Acme Studio · {orgApps.length} apps</span>
      <div className="org-app-search"><SidebarSearch placeholder="Search org apps" shortcut="" value={query} onChange={setQuery} /></div>
      <Button tone="studio" size="sm" onClick={onNew}><Plus />New app</Button>
    </header>
    <div className="org-app-groups">{(["Finance", "Ops"] as const).map(group => {
      const apps = visible.filter(app => app.group === group);
      if (!apps.length) return null;
      return <section key={group} aria-label={group}><h2>{group}</h2><div className="org-app-cards">{apps.map(app =>
        <article className="org-app-card" key={app.id} aria-label={app.name}>
          <OrgAppCover app={app} />
          <div className="org-app-pair"><strong>{app.name}</strong>{app.role ? <Pill tone="info">{app.role}</Pill> : <Lock size={14} aria-label="Access required" />}</div>
          <span>Owner: {app.owner}</span>
          <div className="org-app-pair"><span className="org-app-audience"><span aria-hidden="true" className="org-app-avatars"><i>Y</i><i>N</i><i>A</i></span>{app.audience}</span><Pill>{app.release}</Pill></div>
          <Button tone="studio" size="sm" variant={app.role ? "primary" : "outline"} onClick={() => onSelect(app)}>
            {app.role ? "Open" : <><KeyRound />Request access</>}
          </Button>
        </article>)}</div></section>;
    })}{!visible.length && <p role="status">No matching apps</p>}</div>
  </section>;
}

export function OrgAppCatalogGallery() {
  const [selection, setSelection] = useState<OrgAppPreview | "new" | null>(null);
  const [requestSent, setRequestSent] = useState(false);
  if (!selection) return <OrgAppCatalog onSelect={setSelection} onNew={() => setSelection("new")} />;
  if (selection !== "new" && selection.id === "budget") {
    return <OrgAppDetail app={selection} sent={requestSent} onSend={() => setRequestSent(true)} onBack={() => setSelection(null)} />;
  }
  return <section className="org-app-catalog org-app-groups"><h2>{selection === "new" ? "New app" : selection.name}</h2>
    <Button tone="studio" size="sm" variant="outline" onClick={() => setSelection(null)}>Back to org apps</Button>
  </section>;
}
