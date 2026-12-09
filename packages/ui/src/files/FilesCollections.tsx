"use client";

import { Clock, File as FileGlyph } from "lucide-react";
import { useEffect, useState } from "react";
import { FILE_TAGS, type FileTag } from "@matrix-os/contracts";
import { formatModified, parentFilePath } from "./file-presentation";
import type { FilesComputer } from "./files-provider";

export const TAG_COLORS: Readonly<Record<FileTag, string>> = {
  red: "#ef4444", orange: "#f97316", yellow: "#eab308", green: "#22c55e", blue: "#3b82f6", purple: "#a855f7", gray: "#9ca3af",
};
export const TAG_LABELS: Readonly<Record<FileTag, string>> = {
  red: "Red", orange: "Orange", yellow: "Yellow", green: "Green", blue: "Blue", purple: "Purple", gray: "Gray",
};

export type FilesCollection = { kind: "recents" } | { kind: "tag"; tag: FileTag } | { kind: "trash" };

export function TagDot({ tag, size = 8 }: { tag: FileTag; size?: number }) {
  return <span aria-hidden="true" className="inline-block shrink-0 rounded-full" style={{ width: size, height: size, background: TAG_COLORS[tag] }} />;
}

/** Tags of the entries in the shown folder, keyed by name; reloads with the listing. */
/** No inherited keys: a file named `constructor` or `__proto__` is just a name. */
const NO_TAGS: Record<string, FileTag[]> = Object.freeze(Object.create(null)) as Record<string, FileTag[]>;

export function useFolderTags(computer: FilesComputer | undefined, folder: string, reloadKey: number): Record<string, FileTag[]> {
  const [state, setState] = useState<{ key: string; tags: Record<string, FileTag[]> }>({ key: "", tags: NO_TAGS });
  const key = `${computer?.id ?? ""}\u0000${folder}\u0000${reloadKey}`;
  useEffect(() => {
    const tags = computer?.provider?.tags;
    if (!tags || computer?.status === "offline") return;
    let cancelled = false;
    void tags.inDir(folder).then((response) => {
      if (cancelled) return;
      const byName = Object.create(null) as Record<string, FileTag[]>;
      for (const { path, tag } of response.tags) {
        const name = path.slice(folder ? folder.length + 1 : 0);
        if (!name || name.includes("/")) continue;
        (byName[name] ??= []).push(tag);
      }
      setState({ key, tags: byName });
    }, (error: unknown) => {
      console.warn("[files] Tags didn't load:", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { cancelled = true; };
  }, [computer, folder, key]);
  return state.key === key ? state.tags : NO_TAGS;
}

/** F-1 Recent files and a colour tag's files on the selected computer. */
export function FilesCollectionView({ computer, collection, onOpen, revision = 0 }: {
  computer: FilesComputer;
  /** Trash has its own view (`FilesTrashView`). */
  collection: Exclude<FilesCollection, { kind: "trash" }>;
  /** Bumps after an open or tag change, so the list reloads. */
  revision?: number;
  onOpen: (folder: string, name: string) => void;
}) {
  const [items, setItems] = useState<{ key: string; rows: Array<{ path: string; detail: string }> | null; failed: boolean }>({ key: "", rows: null, failed: false });
  const key = `${computer.id}\u0000${collection.kind === "tag" ? collection.tag : "recents"}\u0000${revision}`;
  useEffect(() => {
    let cancelled = false;
    const load = collection.kind === "recents"
      ? computer.provider?.recents?.list().then((response) => response.recents.map((entry) => ({ path: entry.path, detail: formatModified(entry.openedAt) })))
      : computer.provider?.tags?.withTag(collection.tag).then((response) => response.tags.map((entry) => ({ path: entry.path, detail: "" })));
    if (!load) { setItems({ key, rows: [], failed: false }); return; }
    void load.then((rows) => { if (!cancelled) setItems({ key, rows, failed: false }); }, (error: unknown) => {
      console.warn("[files] Collection didn't load:", error instanceof Error ? error.name : "UnknownError");
      if (!cancelled) setItems({ key, rows: null, failed: true });
    });
    return () => { cancelled = true; };
  }, [collection, computer, key]);
  const current = items.key === key ? items : { rows: null, failed: false };
  const title = collection.kind === "recents" ? "Recent files" : `${TAG_LABELS[collection.tag]} tag`;
  return (
    <section aria-label={title} className="min-h-0 flex-1 overflow-y-auto p-2" data-files-collection={collection.kind === "tag" ? collection.tag : "recents"}>
      <p className="flex items-center gap-2 px-2 pb-2 text-[13px] font-medium">
        {collection.kind === "recents" ? <Clock size={14} aria-hidden="true" /> : <TagDot tag={collection.tag} size={10} />}
        {title} · {computer.name}
      </p>
      {current.failed ? <p role="status" className="px-2 text-[12px] opacity-60">This list didn't load.</p> : null}
      {current.rows && current.rows.length === 0 ? (
        <p role="status" className="px-2 text-[12px] opacity-60">{collection.kind === "recents" ? "Files you open appear here." : "Nothing has this tag yet. Right-click a file → Tags."}</p>
      ) : null}
      <ul>
        {(current.rows ?? []).map((row) => {
          const name = row.path.split("/").at(-1) ?? row.path;
          return (
            <li key={row.path}>
              <button type="button" data-collection-item={row.path} className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-[var(--bg-hover,rgba(0,0,0,.05))]"
                onClick={() => onOpen(parentFilePath(row.path), name)}>
                <FileGlyph size={14} aria-hidden="true" className="opacity-60" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px]">{name}</span>
                  <span className="block truncate text-[11px] opacity-55">{row.path}</span>
                </span>
                {row.detail ? <span className="text-[11px] opacity-55">{row.detail}</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export { FILE_TAGS };
