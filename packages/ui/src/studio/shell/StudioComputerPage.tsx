import {useState} from "react";
import {useLibrary} from "./LibraryContext.js";
import {PlaceNavigation, PlaceStat as Stat} from "./LibraryPlace.js";
import { KeyRound, Plug, MessageSquare, SquareTerminal, Terminal } from "lucide-react";
import { Button } from "../../Button.js";
import { ComputerIdentityMarkButton } from "../computers/ComputerIdentityMarkButton.js";
import { STUDIO_COMPUTER_ICONS, type StudioComputerIconKind } from "../icon-map.js";
import type { MachineConnection } from "../primitives/primitive-model.js";
import { scopePlural as plural, type ComputerPageModel } from "../model/scope-pages.js";
import { sidebarFolderLabel } from "../model/sidebar-lens.js";
import { EmptyState } from "./EmptyState.js";
import { ScopeCard, ScopeCrumbs, ScopeFact, ScopeHeader } from "./ScopePageChrome.js";
import { ScopePageRows, type ScopeRowsActions } from "./ScopePageRows.js";

/**
 * Figma 97.5 Computer page (`3603:281325`): a computer's health facts, what runs on it under the Then by Status shelves
 * (with "↳" swarm and space links), projects checked out, spaces with items here, ports and access. The header is
 * fid-settings' identity mark (it opens the Icon and color picker). The model comes from the sidebar's own sources
 * (`buildComputerPageModel`); stats and ports no host reports stay "Not reported yet".
 */

export interface StudioComputerPageProps extends ScopeRowsActions {
  model: ComputerPageModel | null;
  onOpenSpace?: (spaceId: string) => void;
  onOpenFolder?: (target: { computerId: string; path: string }) => void;
  /** ENG-767: Share… for a project's folder (never home); absent while team sharing or folder share is off. */
  onShareFolder?: (target: { computerId: string; path: string }) => void;
  onNewTerminal?: () => void;
}

const KIND_LABEL: Record<StudioComputerIconKind, string> = { local: "this computer", ssh: "ssh", matrix: "Matrix computer", owned: "owned machine" };
const ACCESS: Record<StudioComputerIconKind, { label: string; detail: string }> = {
  local: { label: "This computer", detail: "Runs here, on this device" },
  ssh: { label: "SSH", detail: "Reached over SSH" },
  matrix: { label: "Matrix computer", detail: "Reached through your Matrix account" },
  owned: { label: "Owned machine", detail: "Enrolled through your Matrix account" },
};

function connectionWord(connection: MachineConnection, lastSeen: string | undefined): string {
  switch (connection) {
    case "connected": return "Online";
    case "reconnecting": return "Reconnecting";
    case "signed-out": return "Signed out";
    default: return lastSeen ? `Offline · seen ${lastSeen} ago` : "Offline";
  }
}

export function StudioComputerPage({ model, onOpenSpace, onOpenFolder, onShareFolder, onNewTerminal, ...actions }: StudioComputerPageProps) {
  const lib = useLibrary();
  const [section, setSection] = useState("Overview");
  const overview = !lib || section === "Overview";
  if (!model) {
    return (
      <div className="st-scope-page">
        <ScopeCrumbs trail={["Home", "Computers"]} />
        <EmptyState icon={Terminal} title="This computer was removed" description="Close this tab. Anything that ran there stopped showing here." />
      </div>
    );
  }
  const status = connectionWord(model.connection, model.lastSeen);
  const access = ACCESS[model.kind];
  const AccessIcon = model.kind === "ssh" ? KeyRound : STUDIO_COMPUTER_ICONS[model.kind];
  const spaceLink = (row: { key: string }) => {
    const space = model.spaceOf[row.key];
    if (!space) return null;
    return onOpenSpace
      ? <> · <button type="button" className="st-scope-link" aria-label={`Space ${space.label}`} onClick={() => onOpenSpace(space.id)}>space {space.label}</button></>
      : <> · space {space.label}</>;
  };
  return (
    <div className="st-scope-page" data-place={lib ? "" : undefined} data-dim={model.offline ? "true" : undefined}>
      <ScopeCrumbs trail={["Home", "Computers", model.label]} />
      <ScopeHeader
        lead={<ComputerIdentityMarkButton computerId={model.id} name={model.label} />}
        title={model.label}
        subline={[status, KIND_LABEL[model.kind], model.meta, model.stale ? "data is stale" : ""].filter(Boolean).join(" · ")}
        actions={onNewTerminal && !model.offline ? <>
          {lib?.selection.kind === "computer" && lib.selection.id === model.id &&
            <Button tone="studio" variant="outline" size="sm" onClick={lib.onNewChat}><MessageSquare aria-hidden />New chat</Button>}
          <Button tone="studio" variant="primary" size="sm" onClick={onNewTerminal}><SquareTerminal aria-hidden strokeWidth={1.75} />New terminal</Button></> : undefined}
      />
      {lib && <PlaceNavigation name={model.label} selected={section} onChange={setSection} sections={["Overview","Work","Projects","Spaces"]}/>}
      {overview && <section className="st-scope-stats" aria-label="Health">
        <Stat label="Connection" value={status.split(" · ")[0]!} {...(model.lastSeen ? { detail: `seen ${model.lastSeen} ago` } : {})} />
        <Stat label="Terminals" value={String(model.facts.terminals)} detail={model.facts.working > 0 ? `${model.facts.working} working` : undefined} />
        <Stat label="Agents" value={String(model.facts.agents)} />
        <Stat label="Needs you" value={String(model.facts.needsYou)} />
      </section>}
      <div className={overview ? "st-scope-grid" : "st-scope-main"}>
        <div className="st-scope-main">
          {(overview || section === "Work") && <ScopeCard title={`On ${model.label}`} count={model.rows.filter((row) => row.type === "session" || row.type === "chat").length}>
            {model.rows.length === 0 ? (
              <EmptyState icon={Terminal} title={`Nothing running on ${model.label}`} description="Terminals and agents on this computer show here." />
            ) : (
              <ScopePageRows label={`On ${model.label}`} rows={model.rows} attention={model.attention} extra={spaceLink} {...actions} />
            )}
          </ScopeCard>}
          {(overview || section === "Projects") && <ScopeCard title="Projects checked out here" count={model.projects.length}>
            {model.projects.length === 0 ? <p className="st-scope-quiet">No projects on {model.label} yet.</p> : (
              <ul className="st-scope-facts ph-no-capture">
                {model.projects.map((project) => {
                  const folder = project.folder;
                  const detail = [folder === null ? "" : sidebarFolderLabel(folder), project.branch, ...project.checkouts.map((checkout) => `worktree ${checkout}`)].filter(Boolean).join(" · ");
                  const target = lib?.scopes.Projects.find(({scope}) =>
                    scope.kind === "project" && scope.computerId === model.id && scope.id === project.id);
                  const openPlace = target && lib ? () => lib.choose(target)
                    : folder !== null && onOpenFolder ? () => onOpenFolder({ computerId: model.id, path: folder }) : undefined;
                  const open = openPlace ? <Button tone="studio" variant="ghost" size="sm" aria-label={`Open project ${project.name}`} onClick={openPlace}>Open project</Button> : null;
                  const share = folder && onShareFolder ? <Button tone="studio" variant="ghost" size="sm" aria-label={`Share project ${project.name}`} onClick={() => onShareFolder({ computerId: model.id, path: folder })}>Share…</Button> : null;
                  return (
                    <ScopeFact key={project.id} icon={<span className="st-scope-letter">{project.name.charAt(0).toLowerCase()}</span>} label={project.name} detail={detail}
                      action={open || share ? <>{share}{open}</> : undefined} />
                  );
                })}
              </ul>
            )}
          </ScopeCard>}
          {(overview || section === "Spaces") && <ScopeCard title="Spaces with items here" count={model.spaces.length}>
            {model.spaces.length === 0 ? <p className="st-scope-quiet">No space holds anything on {model.label}.</p> : (
              <ul className="st-scope-facts ph-no-capture">
                {model.spaces.map((space) => {
                  const detail = `${plural(space.here, "item")} here${space.total > space.here ? ` · ${space.total} in total` : ""}`;
                  return (
                    <li key={space.id} className="st-scope-fact">
                      <span className="st-scope-fact-icon" aria-hidden><span className="st-space-square" data-color={space.color} /></span>
                      {onOpenSpace ? (
                        <button type="button" className="st-scope-fact-text st-scope-fact-button" onClick={() => onOpenSpace(space.id)}>
                          <span className="st-scope-fact-label">{space.label}</span><span className="st-scope-fact-detail">{detail}</span>
                        </button>
                      ) : (
                        <span className="st-scope-fact-text"><span className="st-scope-fact-label">{space.label}</span><span className="st-scope-fact-detail">{detail}</span></span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </ScopeCard>}
        </div>
        {overview && <aside className="st-scope-aside">
          <ScopeCard title="Ports">
            <ul className="st-scope-facts">
              <ScopeFact icon={<Plug strokeWidth={1.75} />} label={model.ports === null ? "Not reported yet" : model.ports === 0 ? "No open ports" : plural(model.ports, "open port")}
                {...(model.ports === null ? { detail: "Open ports show here once this computer reports them." } : {})} />
            </ul>
          </ScopeCard>
          <ScopeCard title="Access">
            <ul className="st-scope-facts">
              <ScopeFact icon={<AccessIcon strokeWidth={1.75} />} label={access.label} detail={access.detail} />
            </ul>
          </ScopeCard>
        </aside>}
      </div>
    </div>
  );
}
