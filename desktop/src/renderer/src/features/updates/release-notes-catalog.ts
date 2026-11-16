import type { DesktopReleaseNotes } from "../../../../shared/desktop-update";
import {
  ReleaseNotesSchema,
  compareReleaseVersions,
  type ReleaseNotes,
} from "../../../../shared/release-notes";

export type WhatsNewEntry =
  | { kind: "structured"; version: string; notes: ReleaseNotes }
  | { kind: "markdown"; version: string; date?: string; markdown: string };

type Warn = (message: string, detail: string) => void;

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Validates bundled release-notes modules; invalid files are logged and skipped. */
export function buildReleaseNotesCatalog(
  modules: Record<string, unknown>,
  warn: Warn = console.warn,
): ReleaseNotes[] {
  const byVersion = new Map<string, ReleaseNotes>();
  for (const [path, value] of Object.entries(modules)) {
    const parsed = ReleaseNotesSchema.safeParse(value);
    if (!parsed.success) {
      warn("[whats-new] skipped invalid release notes:", fileName(path));
      continue;
    }
    if (byVersion.has(parsed.data.version)) {
      warn("[whats-new] skipped duplicate release notes:", fileName(path));
      continue;
    }
    byVersion.set(parsed.data.version, parsed.data);
  }
  return [...byVersion.values()].sort((a, b) => compareReleaseVersions(b.version, a.version));
}

/**
 * History shown in What's New, newest first. An installed update without
 * structured notes keeps its markdown release body as its own entry.
 */
export function whatsNewEntries(
  catalog: readonly ReleaseNotes[],
  release: DesktopReleaseNotes | null,
): WhatsNewEntry[] {
  const entries: WhatsNewEntry[] = catalog.map((notes) => ({
    kind: "structured",
    version: notes.version,
    notes,
  }));
  if (release && !catalog.some((notes) => notes.version === release.version)) {
    entries.push({
      kind: "markdown",
      version: release.version,
      ...(release.releaseDate ? { date: release.releaseDate } : {}),
      markdown: release.notes,
    });
    entries.sort((a, b) => compareReleaseVersions(b.version, a.version));
  }
  return entries;
}

// Release notes are bundled at build time so What's New works offline and for
// every past release, not only the one that was just installed.
export const BUNDLED_RELEASE_NOTES: readonly ReleaseNotes[] = buildReleaseNotesCatalog(
  import.meta.glob("../../../../../../release-notes/*.json", { eager: true, import: "default" }),
);

const BUNDLED_MEDIA: Record<string, string> = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>("../../../../../../release-notes/media/*.{webp,png,jpg,jpeg,avif}", {
      eager: true,
      query: "?url",
      import: "default",
    }),
  ).map(([path, url]) => [fileName(path), url]),
);

export function releaseNotesMediaUrl(media: string | undefined): string | null {
  if (!media) return null;
  return BUNDLED_MEDIA[media] ?? null;
}
