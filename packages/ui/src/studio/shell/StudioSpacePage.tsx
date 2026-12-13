import { EditPlaceIcon } from "./LibraryAppearance.js";
import {useLibrary} from "./LibraryContext.js";
import {PlaceNavigation} from "./LibraryPlace.js";
import type { ReactNode } from "react";
import { Bookmark, GitBranch, Layers, MessageSquare, Monitor, Plus, SquareTerminal, SquarePlus, Terminal } from "lucide-react";
import { useRef, useState, type MouseEvent } from "react";
import { Button } from "../../Button.js";
import { scopePlural as plural, type SpacePageModel, type SpaceIntakeRule } from "../model/scope-pages.js";
import { EmptyState } from "./EmptyState.js";
import { ScopeCard, ScopeCrumbs, ScopeFact, ScopeHeader } from "./ScopePageChrome.js";
import { ScopePageRows, type ScopeRowsActions } from "./ScopePageRows.js";
import { SidebarInlineCreate } from "./SidebarInlineCreate.js";
import type { InlineCreateMode, InlineCreatePlace } from "./inline-create.js";

/**
 * Figma 97.3 Space page (`3603:280788`): a space's items across computers under the Then by Status shelves (computer
 * chips at 2+ computers, "+N" for items in other spaces), its linked project, how items get in, and its settings. The
 * model comes from the sidebar's own sources (`buildSpacePageModel`); rows open through the host's sidebar opener.
 */

export interface StudioSpacePageProps extends ScopeRowsActions {
  model: SpacePageModel | null;
  renameSpace?: import("./PlaceTitle.js").RenamePlace;
  settingsControls?: ReactNode;
  saveHerdrSpace?: ReactNode;
  /** Opens the linked project's folder page; without it the project shows no Open (no dead button). */
  onOpenFolder?: (target: { computerId: string; path: string }) => void;
  /** ENG-767: Share… for the linked project's folder (never home); absent while team sharing or folder share is off. */
  onShareFolder?: (target: { computerId: string; path: string }) => void;
  /** New terminal in this space (its project's folder); hidden when the host can't start one here. */
  onNewTerminal?: () => void;
  createActions?: SpacePageCreateActions;
}

type SpacePageCreateKind = "space" | "folder";

export interface SpacePageCreateAction {
  /** Changes whenever the target, owner, or connection authority changes. */
  bindingKey: string;
  place: InlineCreatePlace;
  computerLabel: string;
  mode: InlineCreateMode;
}

export type SpacePageCreateActions = Partial<Record<SpacePageCreateKind, SpacePageCreateAction>>;

const INTAKE_ICONS: Record<SpaceIntakeRule["id"], typeof GitBranch> = { "repo-rule": GitBranch, herdr: Layers, "by-hand": Plus };

const colorName = (color: string) => `${color.charAt(0).toUpperCase()}${color.slice(1)}`;

function spaceSubline(model: SpacePageModel): string {
  const where = model.facts.computers > 0 ? ` on ${plural(model.facts.computers, "computer")}` : "";
  return ["Space", `${plural(model.facts.items, "item")}${where}`, model.facts.boundTo ? `bound to ${model.facts.boundTo}` : ""].filter(Boolean).join(" · ");
}

type FolderTarget = { computerId: string; path: string };

/** The linked project's Share… (ENG-767; never home) and Open, or nothing when neither applies. */
function linkedProjectActions(name: string, folder: FolderTarget | undefined, onOpen?: (target: FolderTarget) => void, onShare?: (target: FolderTarget) => void) {
  if (!folder) return undefined;
  const share = onShare && folder.path ? <Button tone="studio" variant="ghost" size="sm" aria-label={`Share project ${name}`} onClick={() => onShare(folder)}>Share…</Button> : null;
  const open = onOpen ? <Button tone="studio" variant="ghost" size="sm" aria-label={`Open project ${name}`} onClick={() => onOpen(folder)}>Open</Button> : null;
  return share || open ? <>{share}{open}</> : undefined;
}

export function StudioSpacePage({ model, renameSpace, settingsControls, saveHerdrSpace, onOpenFolder, onShareFolder, onNewTerminal, createActions, ...actions }: StudioSpacePageProps) {
  const lib = useLibrary();
  const [section, setSection] = useState("Overview");
  const overview = !lib || section === "Overview";
  const [editor, setEditor] = useState<{ kind: SpacePageCreateKind; action: SpacePageCreateAction } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const escape = useRef(false);
  const editorRetired = editor && editor.action.bindingKey !== createActions?.[editor.kind]?.bindingKey;
  if (editorRetired) setEditor(null);
  if (!model) {
    return (
      <div className="st-scope-page">
        <ScopeCrumbs trail={["Home", "Spaces"]} />
        <EmptyState icon={Layers} title="This space is gone" description="Nothing holds it anymore: its project or Herdr space was removed. Close this tab." />
      </div>
    );
  }
  const project = model.linkedProject;
  const folder = project?.folder;
  const activeEditor = editorRetired ? undefined : editor?.action;
  const openInline = (kind: SpacePageCreateKind, event: MouseEvent<HTMLButtonElement>) => {
    const action = createActions?.[kind];
    if (!action) return;
    trigger.current = event.currentTarget;
    escape.current = false;
    if (section === "Settings") setSection("Work");
    setEditor({ kind, action });
  };
  const editableRow = lib?.scopes.Spaces.find(row=>row.scope.id===model.id && model.id.startsWith("user:"));
  const focused = lib?.selection.kind === "space" && lib.selection.id === model.id;
  const startTerminal = focused && (!model.linkedProject || onNewTerminal) ? lib.onNew : onNewTerminal;
  const hasActions = focused || createActions?.space || createActions?.folder || startTerminal || saveHerdrSpace;
  return (
    <div className="st-scope-page" data-place={lib ? "" : undefined}>
      <ScopeCrumbs trail={["Home", "Spaces", model.label]} />
      <ScopeHeader
        lead={editableRow ? <EditPlaceIcon row={editableRow}/> : <span className="st-space-square st-scope-square" data-color={model.color} aria-hidden />}
        title={model.label}
        renameSpace={renameSpace}
        subline={spaceSubline(model)}
        actions={hasActions ? <>
          {saveHerdrSpace}
          {createActions?.space ? <Button tone="studio" variant="outline" size="sm" onClick={(event) => openInline("space", event)}>New space</Button> : null}
          {createActions?.folder ? <Button tone="studio" variant="outline" size="sm" onClick={(event) => openInline("folder", event)}>New folder</Button> : null}
          {focused && <Button tone="studio" variant="outline" size="sm" onClick={lib.onNewChat}><MessageSquare aria-hidden/>New chat</Button>}
          {startTerminal ? <Button tone="studio" variant="primary" size="sm" onClick={startTerminal}><SquareTerminal aria-hidden strokeWidth={1.75} />New terminal</Button> : null}
        </> : undefined}
      />
      {lib && <PlaceNavigation name={model.label} selected={section} onChange={setSection} sections={["Overview","Work","Settings"]}/>}
      <div className={overview ? "st-scope-grid" : "st-scope-main"}>
        {(overview || section === "Work") && <div className="st-scope-main">
          <ScopeCard title="Items" count={model.facts.items} aside="Then by: status">
            {activeEditor ? (
              <div onKeyDownCapture={(event) => { if (event.key === "Escape") escape.current = true; }}>
                <SidebarInlineCreate key={activeEditor.bindingKey}
                  place={activeEditor.place} modes={[activeEditor.mode]} initialMode={activeEditor.mode.id} computerLabel={activeEditor.computerLabel}
                  onClose={() => {
                    if (escape.current) trigger.current?.focus();
                    setEditor(null);
                  }} />
              </div>
            ) : null}
            {model.rows.length === 0 ? (
              <EmptyState icon={Terminal} title={`Nothing live in ${model.label}`} description="Terminals, agents and chats in this space show here, from every computer." />
            ) : (
              <ScopePageRows label={`Items in ${model.label}`} rows={model.rows} attention={model.attention} {...actions} />
            )}
          </ScopeCard>
        </div>}
        {(overview || section === "Settings") && <aside className="st-scope-aside">
          <ScopeCard title="Linked project">
            {project ? (
              <ul className="st-scope-facts">
                <ScopeFact icon={<span className="st-scope-letter">{project.name.charAt(0).toLowerCase()}</span>} label={project.name}
                  detail={[plural(project.computers, "computer"), project.branch].filter(Boolean).join(" · ")}
                  action={linkedProjectActions(project.name, folder, onOpenFolder, onShareFolder)} />
              </ul>
            ) : <p className="st-scope-quiet">No project is linked to this space.</p>}
          </ScopeCard>
          <ScopeCard title="How items get here">
            {model.intake.length > 0 ? (
              <ul className="st-scope-facts">
                {model.intake.map((rule) => {
                  const Icon = INTAKE_ICONS[rule.id];
                  return <ScopeFact key={rule.id} icon={<Icon strokeWidth={1.75} />} label={rule.label} detail={rule.detail} />;
                })}
              </ul>
            ) : <p className="st-scope-quiet">Nothing adds items here on its own yet.</p>}
          </ScopeCard>
          <ScopeCard title="Settings">
            <ul className="st-scope-facts">
              <ScopeFact icon={<SquarePlus strokeWidth={1.75} />} label="Kind" detail={model.settings.kind} />
              {settingsControls ?? <>
              {model.settings.color ? <ScopeFact icon={<span className="st-space-square" data-color={model.settings.color} />} label="Color" detail={colorName(model.settings.color)} /> : null}
              <ScopeFact icon={<Monitor strokeWidth={1.75} />} label="Computers" detail={model.settings.computers} />
              <ScopeFact icon={<Bookmark strokeWidth={1.75} />} label="Pinned" detail={model.settings.pinned ? "In the sidebar" : "Not pinned"} />
              </>}
            </ul>
          </ScopeCard>
        </aside>}
      </div>
    </div>
  );
}
