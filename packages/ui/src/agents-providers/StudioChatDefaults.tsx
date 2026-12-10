"use client";

import { AskBeforeCommandsRow, DEFAULTS_UNAVAILABLE_LABEL, StudioDefaultsGroup, NewChatDefaultRow, NewTerminalDefaultRow } from "./StudioDefaultsGroup.js";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CanonicalProviderCatalogSchema, type CanonicalProviderCatalog, type ChatDefaultSelection, type ChatDefaults, type ChatDefaultsWriteTarget } from "@matrix-os/contracts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { canonicalComposerSelectionIsRunnable, completeCanonicalComposerSelection } from "../canonical-composer-selection.js";
import { createChatDefaultsClient } from "../chat/chat-defaults-client.js";
import type { Ws5ChatRequest } from "../chat/ws5-chat-client.js";
import { canonicalChatProviderCatalogPath } from "../provider-projection-paths.js";
import { SettingsRow } from "../settings/SettingsRow.js";
import { StudioProjectDefaults } from "./StudioProjectDefaults.js";

function choicesFor(catalog: CanonicalProviderCatalog) {
  return catalog.instances.filter(instance => instance.supports.rootChat).flatMap(instance =>
    instance.models.flatMap(model => {
      const selection = completeCanonicalComposerSelection(catalog, {
        instanceId: instance.id,
        model: model.id,
        options: instance.defaultSelection?.options ?? [],
      });
      if (!selection || !canonicalComposerSelectionIsRunnable(catalog, selection)) return [];
      return [{ id: JSON.stringify([instance.id, model.id]), label: `${instance.displayName} · ${model.displayName}`, selection }];
    }));
}

function writeFailureCode(error: unknown) {
  if (!error || typeof error !== "object") return undefined;
  const status = "httpStatus" in error ? error.httpStatus : "status" in error ? error.status : undefined;
  const code = "detail" in error ? error.detail : "code" in error ? error.code : undefined;
  if (status === 400 && code === "provider_unavailable") return code;
  if (status === 409 && (code === "chat_conflict" || code === "resource_unavailable")) return code;
  return undefined;
}

/** The Settings host keys this panel by the signed-in runtime and gates it on Studio Chat. */
export function StudioChatDefaults({ request, expectedTarget, newTerminal, askBeforeCommands }: {
  request: Ws5ChatRequest; expectedTarget?: ChatDefaultsWriteTarget;
  /** Figma 3g.1 rows whose writers are still open (D61): each renders only when its host passes one. */
  newTerminal?: ReactNode;
  askBeforeCommands?: { checked: boolean; onCheckedChange(checked: boolean): void; disabled?: boolean };
}) {
  const client = useMemo(() => createChatDefaultsClient(request), [request]);
  const [generation, setGeneration] = useState(0);
  const [snapshot, setSnapshot] = useState<{ defaults: ChatDefaults; catalog: CanonicalProviderCatalog | null } | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const active = useRef<AbortController | null>(null);
  const readSnapshot = useCallback(async () => {
    const [defaults, catalog] = await Promise.all([client.get(), request(canonicalChatProviderCatalogPath(), "GET")
      .then(data => CanonicalProviderCatalogSchema.parse(data)).catch((error: unknown) => {
        console.warn("[settings] Chat model list unavailable", error instanceof Error ? error.name : "UnknownError");
        return null;
      })]);
    return { defaults, catalog };
  }, [client, request]);

  useEffect(() => {
    const lifetime = new AbortController();
    active.current = lifetime;
    setSnapshot(null);
    setSaving(false);
    setLoadFailed(false);
    readSnapshot()
      .then(result => {
        if (!lifetime.signal.aborted) setSnapshot(result);
      }).catch((error: unknown) => {
        if (!lifetime.signal.aborted) {
          console.warn("[settings] Chat defaults unavailable", error instanceof Error ? error.name : "UnknownError");
          setLoadFailed(true);
          setMessage("");
        }
      });
    return () => lifetime.abort();
  }, [readSnapshot, generation]);

  const catalog = snapshot?.catalog;
  const choices = useMemo(() => catalog ? choicesFor(catalog) : [], [catalog]);
  async function save(id: string, projectId?: string) {
    const lifetime = active.current;
    if (!snapshot || saving || !lifetime || lifetime.signal.aborted) return;
    const choice = choices.find(item => item.id === id);
    if (!choice && id !== "automatic") return;
    setSaving(true);
    setMessage("");
    try {
      const revision = snapshot.defaults.revision;
      const selection = choice?.selection ?? null;
      const defaults = projectId ? await client.setProject(projectId, revision, selection, expectedTarget)
        : await client.setNewChat(revision, selection, expectedTarget);
      if (!lifetime.signal.aborted) setSnapshot({ ...snapshot, defaults });
    } catch (error) {
      if (lifetime.signal.aborted) return;
      const code = writeFailureCode(error);
      if (code === "chat_conflict" || code === "provider_unavailable") {
        try {
          const refreshed = await readSnapshot();
          if (!lifetime.signal.aborted) {
            setSnapshot(refreshed);
            setMessage(code === "provider_unavailable" ? "That model is no longer available. Choose another model."
              : "Defaults changed. Choose the model again to save.");
          }
        } catch (refreshError) {
          if (!lifetime.signal.aborted) {
            console.warn("[settings] Chat defaults refresh failed", refreshError instanceof Error ? refreshError.name : "UnknownError");
            setSnapshot(null);
            setLoadFailed(true);
            setMessage("");
          }
        }
      } else if (projectId && code === "resource_unavailable") {
        setMessage("Clear a saved project model before choosing one for another project.");
      } else {
        setMessage("Could not save your choice. Choose the model again to retry.");
      }
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  }

  function modelSelect(label: string, automaticLabel: string, stored?: ChatDefaultSelection | null, projectId?: string) {
    const savedChoice = stored && catalog && canonicalComposerSelectionIsRunnable(catalog, completeCanonicalComposerSelection(catalog, stored))
      ? choices.find(choice => choice.selection.instanceId === stored.instanceId && choice.selection.model === stored.model) : undefined;
    return <Select value={stored ? savedChoice?.id ?? "unavailable" : "automatic"} onValueChange={id => void save(id, projectId)} disabled={saving}>
      <SelectTrigger tone="studio" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="automatic">{automaticLabel}</SelectItem>
        {stored && !savedChoice && <SelectItem value="unavailable" disabled>Saved model unavailable</SelectItem>}
        {choices.map(choice => <SelectItem key={choice.id} value={choice.id}>{choice.label}</SelectItem>)}
      </SelectContent>
    </Select>;
  }

  return <StudioDefaultsGroup>
    {snapshot && !catalog && <SettingsRow label="Could not load models" control={<button type="button" className="matrix-ap-button"
      disabled={saving} onClick={() => setGeneration(previous => previous + 1)}>Retry</button>} />}
    {/* Lead #14d (c): a load failure is one padded row, worded like the Computers Defaults card. */}
    {!snapshot && loadFailed ? <SettingsRow label={DEFAULTS_UNAVAILABLE_LABEL} description="The computer couldn't be reached. Try again."
      control={<button className="matrix-ap-button" type="button" onClick={() => { setMessage(""); setGeneration(previous => previous + 1); }}>Retry</button>} />
      : <NewChatDefaultRow control={snapshot
        ? modelSelect("New chats use", "Last choice on this device", snapshot.defaults.newChat)
        : <span role="status">Loading…</span>} />}
    {newTerminal ? <NewTerminalDefaultRow control={newTerminal} /> : null}
    {askBeforeCommands ? <AskBeforeCommandsRow {...askBeforeCommands} /> : null}
    {snapshot && <StudioProjectDefaults request={request} saved={snapshot.defaults.projects} renderModel={(project, activeProject) => {
      const entry = snapshot.defaults.projects[project.id];
      if (!activeProject) return <SettingsRow label={project.name} control={
        <button type="button" className="matrix-ap-button" disabled={saving} onClick={() => void save("automatic", project.id)}>Clear saved model</button>
      } />;
      const recalled = catalog && entry?.source === "recall" && canonicalComposerSelectionIsRunnable(catalog, completeCanonicalComposerSelection(catalog, entry.selection)) ? choices.find(choice =>
        choice.selection.instanceId === entry.selection.instanceId && choice.selection.model === entry.selection.model) : undefined;
      const description = entry?.source === "recall" ? (recalled ? `Last used ${recalled.label}` : "The last model used is unavailable.") : undefined;
      const label = `Model for ${project.name}`;
      return <SettingsRow label={label} {...(description && { description })}
        control={modelSelect(label, "Use project recall", entry?.source === "setting" ? entry.selection : null, project.id)} />;
    }} />}
    {message && <p role="status" className="mx-settings-row mx-settings-row__note">{message}</p>}
  </StudioDefaultsGroup>;
}
