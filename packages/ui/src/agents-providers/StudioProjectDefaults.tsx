"use client";

import { useEffect, useEffectEvent, useMemo, useState, type ReactNode } from "react";
import { listChatDefaultProjects, type ChatDefaultProject } from "@matrix-os/client";
import type { ChatDefaults } from "@matrix-os/contracts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import type { Ws5ChatRequest } from "../chat/ws5-chat-client.js";
import { SettingsRow } from "../settings/SettingsRow.js";

export function StudioProjectDefaults({ request, saved, renderModel }: {
  request: Ws5ChatRequest; saved: ChatDefaults["projects"]; renderModel: (project: ChatDefaultProject, active: boolean) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [inventory, setInventory] = useState<{ active: ChatDefaultProject[]; archived: ChatDefaultProject[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState("");
  const savedIds = useEffectEvent(() => Object.keys(saved));

  useEffect(() => {
    if (!open) return;
    let active = true;
    setInventory(null);
    setFailed(false);
    listChatDefaultProjects(request).then(async projects => {
      if (!active) return;
      const activeIds = new Set(projects.map(project => project.id));
      if (active) setInventory({ active: projects, archived: [] });
      if (savedIds().some(id => !activeIds.has(id))) {
        const archived = await listChatDefaultProjects(request, "archived");
        if (active) setInventory({ active: projects, archived });
      }
    }).catch((error: unknown) => {
      if (active) {
        console.warn("[settings] Project list unavailable", error instanceof Error ? error.name : "UnknownError");
        setFailed(true);
        setInventory(previous => previous ?? { active: [], archived: [] });
      }
    });
    return () => { active = false; };
  }, [open, request, attempt]);

  const projects = useMemo(() => {
    if (!inventory) return null;
    const activeIds = new Set(inventory.active.map(project => project.id));
    const archived = new Map(inventory.archived.map(project => [project.id, project.name]));
    const unavailable = Object.keys(saved).filter(id => !activeIds.has(id)).map(id => ({
      id, name: archived.has(id) ? `${archived.get(id)} (archived)` : `Unavailable project (${id})`, active: false,
    }));
    return [...inventory.active.map(project => ({ ...project, active: true })), ...unavailable];
  }, [inventory, saved]);
  const selected = projects?.find(project => project.id === selectedId);
  return <>
    <SettingsRow label="Remember model per project" description="New project chats recall the last model used. You can also choose a fixed model."
      control={<button type="button" className="matrix-ap-button" aria-label="Manage project models" aria-expanded={open}
        onClick={() => setOpen(previous => !previous)}>Manage</button>} />
    {open && failed && <SettingsRow label="Could not load projects" control={<button type="button" className="matrix-ap-button"
      onClick={() => setAttempt(previous => previous + 1)}>Retry</button>} />}
    {open && (projects === null ? <p role="status">Loading projects…</p>
      : !projects.length ? !failed && <p role="status">No projects on this computer.</p>
      : <SettingsRow label="Project" control={
        <Select value={selected?.id ?? ""} onValueChange={setSelectedId}>
          <SelectTrigger aria-label="Project" tone="studio"><SelectValue placeholder="Choose a project" /></SelectTrigger>
          <SelectContent>{projects.map(project => <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>)}</SelectContent>
        </Select>} />)}
    {open && selected && renderModel(selected, selected.active)}
  </>;
}
