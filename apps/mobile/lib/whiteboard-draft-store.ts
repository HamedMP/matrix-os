import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import {
  MAX_WHITEBOARD_DRAFT_BYTES, MAX_WHITEBOARD_DRAFTS,
  WhiteboardDraftHeaderSchema, type WhiteboardDraftHeader, type WhiteboardDraftRequest,
} from "@matrix-os/contracts/whiteboard-drafts";

const RECORD = /^([a-f0-9-]{36})~([0-9]{16})~[a-f0-9-]{36}\.draft$/i;
const STAGING = /^staging-[a-f0-9-]{36}$/i;
const HEADER_BYTES = 4096;
const MAX_PENDING = 12;
const STAGING_TTL_MS = 60 * 60 * 1000;
let pending = 0;
let tail = Promise.resolve();

function files(directory: Directory): File[] {
  return directory.list().filter((entry): entry is File => entry instanceof File).slice(0, 128);
}

async function header(file: File): Promise<WhiteboardDraftHeader | null> {
  if (file.size > MAX_WHITEBOARD_DRAFT_BYTES + HEADER_BYTES) return null;
  const handle = file.open();
  try {
    const bytes = await handle.readBytes(Math.min(HEADER_BYTES, file.size));
    const end = bytes.indexOf(10);
    if (end < 0) return null;
    const json = new TextDecoder().decode(bytes.subarray(0, end));
    const result = WhiteboardDraftHeaderSchema.safeParse(JSON.parse(json));
    return result.success ? result.data : null;
  } finally {
    handle.close();
  }
}

function sweepStaging(entries: File[]) {
  for (const file of entries.filter((entry) => STAGING.test(entry.name)).slice(0, MAX_PENDING)) {
    try {
      if (file.modificationTime !== null && Date.now() - file.modificationTime > STAGING_TTL_MS) file.delete();
    } catch (error: unknown) {
      console.warn("[whiteboard] mobile staging cleanup unavailable", error instanceof Error ? error.name : "UnknownError");
    }
  }
}

export async function requestMobileWhiteboardDraft(scope: string, request: WhiteboardDraftRequest): Promise<unknown> {
  if (pending >= MAX_PENDING) throw new Error("Draft storage busy");
  const before = tail;
  let complete!: () => void;
  tail = new Promise<void>((resolve) => { complete = resolve; });
  pending++;
  try {
    await before;
    const directory = new Directory(Paths.document, "whiteboard-drafts", await digestStringAsync(CryptoDigestAlgorithm.SHA256, scope));
    directory.create({ intermediates: true, idempotent: true });
    const entries = files(directory);
    const records = entries.filter((file) => RECORD.test(file.name)).sort((a, b) => b.name.localeCompare(a.name));

    if (request.action === "list") {
      sweepStaging(entries);
      const seen = new Set<string>();
      const latest = records.filter((file) => {
        const id = file.name.slice(0, 36);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      }).slice(0, MAX_WHITEBOARD_DRAFTS);
      const drafts = (await Promise.all(latest.map(header))).filter((item): item is WhiteboardDraftHeader => item !== null);
      return { drafts: drafts.sort((a, b) => b.updatedAt - a.updatedAt) };
    }

    const id = request.action === "put" ? request.draft.draftId : request.draftId;
    const versions = records.filter((file) => file.name.startsWith(`${id}~`));
    const current = versions[0] ? await header(versions[0]) : null;
    if (request.action === "read") {
      if (!current) return { draft: null };
      const contents = await versions[0].text();
      return { draft: { ...current, payload: contents.slice(contents.indexOf("\n") + 1) } };
    }
    if (request.action === "remove") {
      if (current?.revision !== request.revision) return { ok: false };
      // Keep the latest version until every older version is gone.
      for (const file of versions.reverse()) file.delete();
      return { ok: true };
    }

    const count = new Set(records.map((file) => file.name.slice(0, 36))).size;
    if (!versions.length && count >= MAX_WHITEBOARD_DRAFTS) return { ok: false };
    const { payload, ...metadata } = request.draft;
    const updatedAt = Math.max(Date.now(), (current?.updatedAt ?? 0) + 1);
    const unique = randomUUID();
    const stagingName = `staging-${unique}`;
    const staging = new File(directory, stagingName);
    const final = new File(directory, `${id}~${String(updatedAt).padStart(16, "0")}~${unique}.draft`);
    try {
      staging.create();
      await staging.write(`${JSON.stringify({ ...metadata, updatedAt })}\n${payload}`);
      if (staging.size > MAX_WHITEBOARD_DRAFT_BYTES + HEADER_BYTES) throw new Error("Draft size limit");
      await staging.move(final);
    } finally {
      const leftover = new File(directory, stagingName);
      if (leftover.exists) leftover.delete();
    }
    // Publishing a new immutable filename is the commit. Interrupted cleanup
    // cannot expose an older revision in place of the committed revision.
    for (const file of versions) {
      try { file.delete(); } catch (error) {
        console.warn("[whiteboard] older mobile draft cleanup unavailable", error instanceof Error ? error.name : "UnknownError");
      }
    }
    return { ok: true };
  } finally {
    pending--;
    complete();
  }
}
