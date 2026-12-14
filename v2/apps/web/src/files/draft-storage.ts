import { FilePath, FileVersion, filesLimits } from "@mos/contracts";
import { z } from "zod";

export const draftStorageKey = "mos.files.drafts";
export const draftStorageChars = 4_000_000;

const Text = z.string().max(filesLimits.editableBytes);
const Stored = z.array(
  z.tuple([FilePath, z.object({ text: Text, base: z.object({ text: Text, version: FileVersion }) })]),
);

export type StoredDraft = {
  readonly text: string;
  readonly base: { readonly text: string; readonly version: FileVersion };
};

export const encodeDrafts = (drafts: ReadonlyMap<string, StoredDraft>, budget = draftStorageChars) => {
  const kept: [string, StoredDraft][] = [];
  let used = 0;
  for (const [path, draft] of [...drafts].toReversed()) {
    const cost = path.length + draft.text.length + draft.base.text.length;
    if (draft.text.length > filesLimits.editableBytes || used + cost > budget) continue;
    used += cost;
    kept.unshift([path, draft]);
  }
  return JSON.stringify(kept);
};

export const decodeDrafts = (raw: string | null): Map<string, StoredDraft> => {
  if (raw === null) return new Map();
  try {
    const parsed = Stored.safeParse(JSON.parse(raw));
    return new Map(parsed.success ? parsed.data : []);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return new Map();
  }
};
