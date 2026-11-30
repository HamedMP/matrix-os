"use client";

import { useCallback, useEffect, useState } from "react";
import { FileCog } from "lucide-react";
import type { FactoryFileKind, FactoryFileSummary, FileVersionSummary } from "@matrix-os/contracts/factory/client";
import { controlTowerErrorText, type ControlTowerClient, type FileDiff } from "./client.js";
import { ActionButton, EmptyState, StatusPill } from "./primitives.js";
import { focusRing, panelStyle, secondaryButtonClass, tone } from "./style.js";

export interface FilesViewProps {
  client: ControlTowerClient;
  kind: FactoryFileKind;
  files: readonly FactoryFileSummary[];
  selectedId: string | null;
  onSelect(id: string): void;
  runAction<T>(action: () => Promise<T>): Promise<T | null>;
  onOpenChat?(prompt: string): void;
}

const KIND_LABEL: Record<FactoryFileKind, string> = { factory: "Factory", role: "Role" };

/** Factories or roles: versions with messages, valid or not, Diff, Restore, Edit in Chat (owner only). */
export function FilesView({ client, kind, files, selectedId, onSelect, runAction, onOpenChat }: FilesViewProps) {
  if (files.length === 0) {
    return <EmptyState icon={<FileCog size={20} />} title={kind === "factory" ? "Describe your factory in Chat" : "No roles yet"}
      description={kind === "factory"
        ? "Tell Matrix Chat how your team builds: who implements, who reviews, which checks run, and who merges."
        : "Roles are written by the factory designer in Chat, or shipped with Matrix."}
      action={onOpenChat ? "Open Chat" : undefined}
      onAction={onOpenChat ? () => onOpenChat(kind === "factory" ? "Set up a software factory for my project." : "Add a role to my software factory.") : undefined} />;
  }
  const selected = files.find((file) => file.id === selectedId) ?? files[0]!;
  return <div className="grid min-h-0 grid-cols-[minmax(180px,240px)_1fr] gap-3 px-4 pb-4">
    <ul className="flex flex-col gap-1" aria-label={kind === "factory" ? "Factories" : "Roles"}>
      {files.map((file) => <li key={file.id}>
        <button type="button" aria-pressed={file.id === selected.id} onClick={() => onSelect(file.id)}
          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-[var(--bg-hover)] aria-pressed:bg-[var(--bg-hover)] ${focusRing}`}
          style={tone.primary}>
          <span>{file.name}</span>
          <span className="flex items-center gap-1">
            {file.version !== null ? <span className="text-[11.5px]" style={tone.muted}>v{file.version}</span> : null}
            {!file.valid ? <StatusPill semantic="danger">Invalid</StatusPill> : null}
          </span>
        </button>
      </li>)}
    </ul>
    <FileDetail key={`${kind}:${selected.id}`} client={client} file={selected} runAction={runAction} onOpenChat={onOpenChat} />
  </div>;
}

function FileDetail({ client, file, runAction, onOpenChat }: {
  client: ControlTowerClient; file: FactoryFileSummary; runAction<T>(action: () => Promise<T>): Promise<T | null>; onOpenChat?(prompt: string): void;
}) {
  const [versions, setVersions] = useState<readonly FileVersionSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  // After a refused restore, the newest version the reloaded history shows, for the overview version it replaced.
  const [refusedHead, setRefusedHead] = useState<{ from: number | null; head: number } | null>(null);
  const head = refusedHead && refusedHead.from === file.version ? refusedHead.head : file.version;

  const load = useCallback(async (): Promise<readonly FileVersionSummary[] | null> => {
    try {
      const loaded = await client.listVersions(file.kind, file.id);
      setVersions(loaded);
      return loaded;
    } catch (failure: unknown) {
      setError(controlTowerErrorText(failure));
      return null;
    }
  }, [client, file.kind, file.id]);
  useEffect(() => {
    void load();
  }, [load, file.version]);

  const showDiff = async (a: number, b: number) => {
    try {
      setDiff(await client.diff(file.kind, file.id, a, b));
    } catch (failure: unknown) {
      setError(controlTowerErrorText(failure));
    }
  };
  // The base is the version the owner sees. After a refusal (a newer save) the history reloads to show it,
  // and a deliberate retry uses that newest version even before the overview refreshes.
  const restore = async (version: number) => {
    const restored = await runAction(() => client.restore(file.kind, file.id, version, head ?? undefined));
    const loaded = await load();
    if (restored === null && loaded && loaded.length > 0) {
      setRefusedHead({ from: file.version, head: Math.max(...loaded.map((item) => item.version)) });
    }
  };

  return <section aria-label={`${KIND_LABEL[file.kind]} ${file.id}`} className="flex min-w-0 flex-col gap-3 rounded-2xl border p-4" style={panelStyle}>
    <header className="flex flex-wrap items-center gap-2">
      <h2 className="text-[14px] font-semibold" style={tone.primary}>{file.name}</h2>
      {file.origin === "shipped" ? <StatusPill semantic="neutral">Shipped</StatusPill> : null}
      <StatusPill semantic={file.valid ? "success" : "danger"}>{file.valid ? "Valid" : "Invalid"}</StatusPill>
      <span className="ml-auto"><ActionButton onClick={onOpenChat ? () => onOpenChat(`Change the ${file.id} ${file.kind}: `) : undefined}>Edit in Chat</ActionButton></span>
    </header>
    {!file.valid ? <div role="note" className="flex flex-col gap-1 text-[12.5px]" style={tone.secondary}>
      <span>The file on disk is not valid; the last valid version keeps serving.</span>
      <ul className="list-disc pl-5">{file.issues.map((issue) => <li key={`${issue.code}:${issue.path.join(".")}:${issue.message}`}>{issue.path.join(".") || "file"}: {issue.message}</li>)}</ul>
    </div> : null}
    {error ? <p role="alert" className="text-[12.5px]" style={tone.secondary}>{error}</p> : null}
    {versions === null ? <p role="status" className="text-[12.5px]" style={tone.muted}>Loading versions…</p>
      : <ol className="flex flex-col gap-1.5" aria-label="Versions">
        {versions.map((version) => <li key={version.version} className="flex flex-wrap items-center gap-2 text-[13px]" style={tone.primary}>
          <span className="font-semibold">v{version.version}</span>
          <span>{version.message}</span>
          <span className="text-[11.5px]" style={tone.muted}>{version.author === "file" ? "edited on disk" : version.author.replace(/^user:/, "")}</span>
          <span className="ml-auto flex gap-1.5">
            {version.parentVersion !== null ? <button type="button" className={secondaryButtonClass}
              onClick={() => void showDiff(version.parentVersion!, version.version)}>Diff v{version.parentVersion} → v{version.version}</button> : null}
            {version.version !== head || !file.valid ? <button type="button" className={secondaryButtonClass}
              onClick={() => void restore(version.version)}>Restore v{version.version}</button> : null}
          </span>
        </li>)}
      </ol>}
    {diff ? <pre aria-label={`Diff v${diff.a} to v${diff.b}`} className="max-h-[320px] overflow-auto rounded-lg p-3 text-[12px]"
      style={{ ...tone.primary, background: "var(--bg-sunken, var(--muted))" }}>{diff.diff}</pre> : null}
  </section>;
}
