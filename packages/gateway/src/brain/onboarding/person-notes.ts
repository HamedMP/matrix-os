import { BRAIN_SEGMENT_MAX_BYTES, type BrainNotedChip } from "@matrix-os/contracts/brain";
import { BrainError } from "../errors.js";
import { BrainNoteConflict, type VaultService } from "../vault-service.js";

/** A file name for a person: letters, digits, spaces and a few marks; never a path. */
export function personFileName(name: string): string | null {
  const clean = name.normalize("NFC").replace(/[^\p{L}\p{N} .'-]/gu, "").replace(/\s+/g, " ").trim().replace(/^[.\s]+/, "");
  if (clean.length < 2 || Buffer.byteLength(`${clean}.md`) > BRAIN_SEGMENT_MAX_BYTES) return null;
  return `${clean}.md`;
}

/**
 * O-4: one `People/<Name>.md` per Noted person, created only when missing (never overwriting the
 * person's own note). Brain-written lines sit in a derived block so Forget can remove them later.
 *
 * One note failing (a disk error) does not stop the others: it is counted in `failed`, and because
 * every write is create-only the whole call can be repeated until `failed` is zero.
 */
export async function writePersonNotes(vault: VaultService, noted: readonly BrainNotedChip[], sourceId = "onboarding"): Promise<{ created: number; failed: number }> {
  let created = 0;
  let failed = 0;
  for (const chip of noted.filter((entry) => entry.kind === "person").slice(0, 50)) {
    const file = personFileName(chip.label);
    if (!file) continue;
    const content = [
      `# ${chip.label}`, "",
      `<!-- matrix:derived source=${sourceId} -->`,
      ...(chip.detail ? [`- Relation: ${chip.detail}`] : []),
      "- Noted while meeting your brain",
      "<!-- /matrix:derived -->", "",
      "## Notes", "",
    ].join("\n");
    try {
      await vault.write({ path: `People/${file}`, content, baseEtag: null });
      created++;
    } catch (error: unknown) {
      if (error instanceof BrainNoteConflict) continue; // the person already has a note: keep theirs
      if (error instanceof BrainError && error.code === "invalid") continue;
      failed++;
      console.warn("[brain] onboarding person note was not written:", error instanceof Error ? error.name : typeof error);
    }
  }
  return { created, failed };
}
