"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, FileCog, MessageSquareText } from "lucide-react";
import type { FactoryFileKind, FactoryFileSummary, FileVersionSummary } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { controlTowerErrorText, type ControlTowerClient, type FileDiff } from "./client.js";
import { ActionButton, EmptyState, Skeleton, StatusPill } from "./primitives.js";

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

/** Factories or roles: version history with messages, valid or not, Diff, Restore, Edit in Chat (owner only). */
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
  return <div className="ct-files">
    <ul className="ct-files__list" aria-label={kind === "factory" ? "Factories" : "Roles"}>
      {files.map((file) => <li key={file.id}>
        <button type="button" className="ct-file" aria-pressed={file.id === selected.id} onClick={() => onSelect(file.id)}>
          <span>{file.name}</span>
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {!file.valid ? <StatusPill semantic="danger">Invalid</StatusPill> : null}
            {file.version !== null ? <span className="ct-mono ct-muted">v{file.version}</span> : null}
          </span>
        </button>
      </li>)}
    </ul>
    <FileDetail key={`${kind}:${selected.id}`} client={client} file={selected} runAction={runAction} onOpenChat={onOpenChat} />
  </div>;
}

function authorText(author: string): string {
  return author === "file" ? "edited on disk" : author.replace(/^user:/, "");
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
    if (diff?.a === a && diff.b === b) {
      setDiff(null);
      return;
    }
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

  return <section aria-label={`${KIND_LABEL[file.kind]} ${file.id}`} className="ct-file-detail">
    <header className="ct-file-detail__head">
      <h2 className="ct-panel__title">{file.name}</h2>
      {file.origin === "shipped" ? <StatusPill semantic="neutral">Shipped with Matrix</StatusPill> : null}
      <StatusPill semantic={file.valid ? "success" : "danger"}>{file.valid ? "Valid" : "Invalid"}</StatusPill>
      <span style={{ marginLeft: "auto" }}>
        <Button variant="secondary" disabled={!onOpenChat} onClick={onOpenChat ? () => onOpenChat(`Change the ${file.id} ${file.kind}: `) : undefined}>
          <MessageSquareText size={15} aria-hidden />Edit in Chat
        </Button>
      </span>
    </header>
    {!file.valid ? <div role="note" className="ct-question" style={{ background: "var(--ct-danger-tint)" }}>
      <span className="ct-question__prompt" style={{ fontSize: 14 }}><AlertCircle size={16} aria-hidden />The file on disk is not valid; the last valid version keeps serving.</span>
      <ul className="ct-section" style={{ gap: 2, fontSize: 13 }}>
        {file.issues.map((issue) => <li key={`${issue.code}:${issue.path.join(".")}:${issue.message}`}><span className="ct-mono">{issue.path.join(".") || "file"}</span>: {issue.message}</li>)}
      </ul>
    </div> : null}
    {error ? <p role="alert" className="ct-error"><AlertCircle size={14} aria-hidden />{error}</p> : null}
    <h3 className="ct-section__label">History</h3>
    {versions === null ? <div role="status" aria-label="Loading versions" className="ct-section"><Skeleton height={40} /><Skeleton height={40} /></div>
      : <ol className="ct-versions" aria-label="Versions">
        {versions.map((version) => {
          const current = version.version === head;
          const open = diff !== null && diff.b === version.version && diff.a === version.parentVersion;
          return <li key={version.version} className="ct-version" data-current={current ? "" : undefined}>
            <span className="ct-version__dot" aria-hidden>{version.version}</span>
            <span className="ct-section" style={{ gap: 4, minWidth: 0 }}>
              <span className="ct-version__line">
                <span style={{ fontWeight: 600 }}>v{version.version}</span>
                <span>{version.message}</span>
                {current ? <StatusPill semantic="info">Serving</StatusPill> : null}
                <span className="ct-muted" style={{ fontSize: 12 }}>{authorText(version.author)}</span>
              </span>
              <span className="ct-version__actions">
                {version.parentVersion !== null ? <ActionButton onClick={() => void showDiff(version.parentVersion!, version.version)}>
                  {open ? "Hide diff" : `Diff v${version.parentVersion} → v${version.version}`}
                </ActionButton> : null}
                {!current || !file.valid ? <ActionButton onClick={() => void restore(version.version)}>Restore v{version.version}</ActionButton> : null}
              </span>
              {open ? <DiffView diff={diff} /> : null}
            </span>
          </li>;
        })}
      </ol>}
  </section>;
}

/** Lines shown before a long comparison asks to show the rest; the server's file byte limits bound the full diff. */
const DIFF_PREVIEW_LINES = 2000;

export function DiffView({ diff }: { diff: FileDiff }) {
  const [expanded, setExpanded] = useState(false);
  const all = diff.diff.replace(/\n$/, "").split("\n");
  const hidden = expanded ? 0 : Math.max(0, all.length - DIFF_PREVIEW_LINES);
  const lines = hidden > 0 ? all.slice(0, DIFF_PREVIEW_LINES) : all;
  return <>
    <pre aria-label={`Diff v${diff.a} to v${diff.b}`} className="ct-diff">
      {lines.map((line, index) => {
        const op = line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@") ? "@" : line[0] === "+" || line[0] === "-" ? line[0] : " ";
        return <span key={index} data-op={op}>{line || " "}</span>;
      })}
    </pre>
    {hidden > 0 ? <ActionButton onClick={() => setExpanded(true)}>Show {hidden} more line{hidden === 1 ? "" : "s"}</ActionButton> : null}
  </>;
}
