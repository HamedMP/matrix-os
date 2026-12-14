"use client";

import { Folder, Layers, Monitor } from "lucide-react";
import { Choice, Cut, Row, SpaceMark } from "../ui/index.js";
import { changeDraft, chatSpaces, draftSpace, projectHost, type DraftPlaces, type LibraryChatDraft } from "./draft.js";

export interface ChatPlaceNavigation {
  project?(id: string, computerId: string): void;
  computer?(id: string): void;
  space?(id: string): void;
}

export function ChatContext({ draft, places, activeSpace, onChange, navigate, disabled }: {
  draft: LibraryChatDraft;
  places: DraftPlaces;
  activeSpace?: string | null;
  onChange(next: LibraryChatDraft): void;
  navigate?: ChatPlaceNavigation;
  disabled?: boolean;
}) {
  const { projectId, computerId } = draft.placement;
  const project = places.projects.find(item => item.id === projectId);
  const computer = places.computers.find(item => item.id === computerId);
  if (draft.chatId) return <div className="st-lib-chat-links">
    {project && navigate?.project && <Row title={`Open project · ${project.label}`} onClick={() => navigate.project?.(project.id, computerId)}>
      <Folder aria-hidden /><Cut>{project.label}</Cut>
    </Row>}
    {computer && navigate?.computer && <Row title={`Open computer · ${computer.label}`} onClick={() => navigate.computer?.(computer.id)}>
      <Monitor aria-hidden /><Cut>{computer.label}</Cut>
    </Row>}
    {navigate?.space && chatSpaces(places, draft).map(space => <Row key={space.id} title={`Open Space · ${space.label}`}
      onClick={() => navigate.space?.(space.id)}><SpaceMark space={space} /><Cut>{space.label}</Cut></Row>)}
  </div>;

  const apply = (patch: Parameters<typeof changeDraft>[2]) => {
    const next = changeDraft(places, draft, patch, activeSpace);
    if (next !== draft) onChange(next);
  };
  const spaceId = draftSpace(places, draft, activeSpace);
  const projectOptions = [{ id: "", text: "No project" }, ...places.projects.map(({ id, label }) => {
    const host = projectHost(places, id, computerId);
    const hint = host ? (host !== computerId ? places.computers.find(computer => computer.id === host)?.label : undefined) : "Unavailable";
    return { id, text: hint ? `${label} · ${hint}` : label, disabled: !host };
  })];
  const computerOptions = places.computers.map(({ id, label, unavailable, unavailableReason }) => {
    const usable = projectHost(places, projectId, id) === id;
    const hint = unavailable ? unavailableReason ?? "Unavailable" : usable ? undefined : "No linked folder";
    return { id, text: hint ? `${label} · ${hint}` : label, disabled: !usable };
  });
  const space = places.spaces.find(item => item.id === spaceId);
  return <div className="st-lib-draft-context" role="group" aria-label="Chat setup">
    <Choice compact icon={Folder} label="Project" options={projectOptions} value={projectId ?? ""}
      display={project?.label ?? "No project"} disabled={disabled} onChange={id => apply({ projectId: id || null })} />
    <Choice compact icon={computer?.icon ?? Monitor} label="Computer" options={computerOptions} value={computerId}
      display={computer?.label ?? "Choose computer"} disabled={disabled} onChange={id => apply({ computerId: id })} />
    <Choice compact label="Space" options={[{ id: "", text: "No Space" }, ...places.spaces.map(({ id, label }) => ({ id, text: label }))]}
      value={spaceId ?? ""} display={<>{space ? <SpaceMark space={space} /> : <Layers size={14} aria-hidden />}{space?.label ?? "No Space"}</>}
      disabled={disabled} onChange={id => apply({ spaceId: id || null })} />
  </div>;
}
