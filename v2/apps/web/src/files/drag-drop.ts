import { FilePath, filesLimits, type FileEntry } from "@mos/contracts";
import { useState, type DragEvent } from "react";
import { z } from "zod";

import { plainPath } from "./paths";
import { knownEntry } from "./query-cache";

export const entriesMime = "application/x-matrix-files";

const DraggedPaths = z.array(FilePath).min(1).max(filesLimits.batchPaths);

const parseDragged = (raw: string) => {
  try {
    const parsed = DraggedPaths.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return [];
  }
};

const rowOf = (target: EventTarget) => (target instanceof Element ? target.closest("[data-path]") : null);

export const entryAt = (target: EventTarget): FileEntry | undefined => {
  const path = rowOf(target)?.getAttribute("data-path");
  return path ? knownEntry(path) : undefined;
};

const folderAt = (target: EventTarget, fallback: string) => {
  const entry = entryAt(target);
  if (entry?.kind === "folder") return entry.path;
  const column = target instanceof Element ? target.closest("[data-drop-folder]") : null;
  return column?.getAttribute("data-drop-folder") ?? fallback;
};

const carries = (event: DragEvent) =>
  event.dataTransfer.types.includes(entriesMime) || event.dataTransfer.types.includes("Files");

type DropActions = {
  readonly onTransfer: (paths: readonly string[], folder: string, mode: "copy" | "move") => void;
  readonly onUpload: (files: readonly File[], folder: string) => void;
};

export const useFileDrop = (folder: string, { onTransfer, onUpload }: DropActions) => {
  const [target, setTarget] = useState<string | null>(null);

  const onDragStart = (event: DragEvent<HTMLElement>) => {
    const entry = entryAt(event.target);
    if (!entry) return;
    event.dataTransfer.setData(entriesMime, JSON.stringify([entry.path]));
    event.dataTransfer.setData("text/plain", plainPath(entry.path));
    event.dataTransfer.effectAllowed = "copyMove";
  };
  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!carries(event)) return;
    event.preventDefault();
    const copying = event.altKey || !event.dataTransfer.types.includes(entriesMime);
    event.dataTransfer.dropEffect = copying ? "copy" : "move";
    const next = folderAt(event.target, folder);
    if (next !== target) setTarget(next);
  };
  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !event.currentTarget.contains(next)) setTarget(null);
  };
  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!carries(event)) return;
    event.preventDefault();
    setTarget(null);
    const into = folderAt(event.target, folder);
    const raw = event.dataTransfer.getData(entriesMime);
    if (raw !== "") {
      const paths = parseDragged(raw).filter((path) => path !== into);
      if (paths.length > 0) onTransfer(paths, into, event.altKey ? "copy" : "move");
      return;
    }
    const files = [...event.dataTransfer.files];
    if (files.length > 0) onUpload(files, into);
  };

  return { target, handlers: { onDragStart, onDragOver, onDragLeave, onDrop } };
};
