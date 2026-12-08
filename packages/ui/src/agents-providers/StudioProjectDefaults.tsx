"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ChatDefaultsProjectIdSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import type { Ws5ChatRequest } from "../chat/ws5-chat-client.js";
import { SettingsRow } from "../settings/SettingsRow.js";

const Projects = z.object({ projects: z.array(z.object({ id: ChatDefaultsProjectIdSchema, name: z.string().min(1) })) });
type Project = z.infer<typeof Projects>["projects"][number];

export function StudioProjectDefaults({ request, renderModel }: {
  request: Ws5ChatRequest; renderModel: (project: Project) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState("");

  useEffect(() => {
    if (!open) return;
    let active = true;
    setProjects(null);
    setFailed(false);
    request("/api/workspace/projects", "GET").then(data => {
      const result = Projects.parse(data);
      if (active) setProjects(result.projects);
    }).catch((error: unknown) => {
      if (active) {
        console.warn("[settings] Project list unavailable", error instanceof Error ? error.name : "UnknownError");
        setFailed(true);
      }
    });
    return () => { active = false; };
  }, [open, request, attempt]);

  const selected = projects?.find(project => project.id === selectedId);
  return <>
    <SettingsRow label="Remember model per project" description="New project chats recall the last model used. You can also choose a fixed model."
      control={<button type="button" className="matrix-ap-button" aria-label="Manage project models" aria-expanded={open}
        onClick={() => setOpen(previous => !previous)}>Manage</button>} />
    {open && (failed ? <SettingsRow label="Could not load projects" control={<button type="button" className="matrix-ap-button"
      onClick={() => setAttempt(previous => previous + 1)}>Retry</button>} />
      : projects === null ? <p role="status">Loading projects…</p>
      : !projects.length ? <p role="status">No projects on this computer.</p>
      : <SettingsRow label="Project" control={
        <Select value={selected?.id ?? ""} onValueChange={setSelectedId}>
          <SelectTrigger aria-label="Project" tone="studio"><SelectValue placeholder="Choose a project" /></SelectTrigger>
          <SelectContent>{projects.map(project => <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>)}</SelectContent>
        </Select>} />)}
    {open && selected && renderModel(selected)}
  </>;
}
