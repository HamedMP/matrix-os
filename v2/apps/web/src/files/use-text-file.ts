import type { FileEntry, FileErrorCode, FileVersion } from "@mos/contracts";
import { useState } from "react";

import { clearDraft, editDraft, useDraft, type Saved } from "./drafts";
import { folderOf, refreshFolders } from "./file-ops";
import { useDelayed, useFileQuery, useFiles } from "./use-files";

export type SaveStatus =
  | { readonly state: "idle" | "saving" }
  | { readonly state: "error"; readonly code: FileErrorCode };

export const useTextFile = (entry: FileEntry) => {
  const files = useFiles();
  const doc = useFileQuery(`text:${entry.path}`, () => files.readText({ path: entry.path }));
  const slow = useDelayed(doc.result === undefined, 200);
  const draft = useDraft(entry.path);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [status, setStatus] = useState<SaveStatus>({ state: "idle" });

  const loaded = doc.result?.ok ? { text: doc.result.value.text, version: doc.result.value.version } : null;
  const base = draft?.base ?? saved ?? loaded;
  const text = draft?.text ?? base?.text ?? "";
  const dirty = draft !== undefined && draft.text !== draft.base.text;

  const edit = (value: string) => {
    if (base) editDraft(entry.path, value, base);
  };

  const saveAgainst = async (expected: FileVersion) => {
    if (draft === undefined) return true;
    setStatus({ state: "saving" });
    const result = await files.writeText({ path: entry.path, text: draft.text, expected });
    if (!result.ok) {
      setStatus({ state: "error", code: result.error });
      return false;
    }
    setSaved({ text: draft.text, version: result.value.version });
    clearDraft(entry.path);
    refreshFolders([folderOf(entry.path)]);
    setStatus({ state: "idle" });
    return true;
  };

  const save = () => (draft ? saveAgainst(draft.base.version) : Promise.resolve(true));

  const overwrite = async () => {
    const fresh = await files.readText({ path: entry.path });
    if (!fresh.ok) {
      setStatus({ state: "error", code: fresh.error });
      return false;
    }
    return saveAgainst(fresh.value.version);
  };

  const reload = () => {
    clearDraft(entry.path);
    setSaved(null);
    setStatus({ state: "idle" });
    doc.reload();
  };

  return {
    loading: doc.result === undefined,
    slow,
    problem: doc.result?.ok === false ? doc.result.error : null,
    retry: doc.reload,
    text,
    dirty,
    status,
    edit,
    save,
    overwrite,
    reload,
  };
};

export type TextFile = ReturnType<typeof useTextFile>;
