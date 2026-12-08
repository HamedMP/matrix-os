import { sql, type Kysely } from "kysely";
import type { BrainBacklink, BrainBacklinks, BrainLinkMentionsResult, BrainMoveNoteResult } from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "./database.js";
import { BrainError } from "./errors.js";
import { findUnlinkedMentions, linkMentions, linkTargetsFor, noteNameFromPath, normalizeTarget, parseNote, qualifiedLinkTarget, rewriteLinks } from "./indexer/markdown.js";
import type { VaultIndex } from "./indexer/vault-index.js";
import { snippetAround, toSnippet } from "./search/snippet.js";
import { BrainNoteConflict, type VaultService } from "./vault-service.js";

const MAX_BACKLINKS = 200;
/** Upper bound on notes a single rename rewrites (bounded work; the rest are reported as skipped). */
const MAX_MOVE_REWRITES = 10_000;

export interface LinksServiceOptions {
  db: Kysely<BrainDatabase>;
  vault: VaultService;
  index: VaultIndex;
}

export class BrainLinksService {
  constructor(private readonly options: LinksServiceOptions) {}

  private async targets(path: string): Promise<{ title: string; targets: string[] }> {
    const note = await this.options.vault.read(path);
    const title = parseNote(note.path, note.content).title;
    return { title, targets: linkTargetsFor(path, title) };
  }

  private async ambiguousBareTargets(path: string, targets: string[]): Promise<Set<string>> {
    const bare = targets.filter((target) => !target.includes("/"));
    if (!bare.length) return new Set();
    const sourceId = await this.options.index.sourceId();
    const rows = await this.options.db.selectFrom("brain_items").select(["external_id", "title"])
      .where("source_id", "=", sourceId).where("deleted_at", "is", null).where("external_id", "!=", path)
      .where((eb) => eb.or([
        eb(sql`lower(trim(title))`, "in", bare),
        eb(sql`lower(regexp_replace(external_id, '^.*/|\\.md$', '', 'gi'))`, "in", bare),
      ])).limit(50_000).execute();
    const ambiguous = new Set<string>();
    for (const row of rows) {
      for (const target of linkTargetsFor(row.external_id, row.title)) {
        if (bare.includes(target)) ambiguous.add(target);
      }
    }
    return ambiguous;
  }

  /** Linked mentions from the index, unlinked mentions confirmed against each note's text. */
  async backlinks(path: string): Promise<BrainBacklinks> {
    const { title, targets } = await this.targets(path);
    const sourceId = await this.options.index.sourceId();
    const linkedRows = await this.options.db.selectFrom("brain_links as l")
      .innerJoin("brain_items as i", "i.id", "l.from_item_id")
      .select(["i.path", "i.title", "i.body"])
      .where("i.source_id", "=", sourceId).where("i.deleted_at", "is", null).where("l.kind", "=", "wikilink")
      .where("l.to_target", "in", targets).where("i.external_id", "!=", path)
      .groupBy(["i.path", "i.title", "i.body"]).limit(MAX_BACKLINKS).execute();
    const linked: BrainBacklink[] = [];
    for (const row of linkedRows) {
      if (!row.path) continue;
      const body = row.body;
      const match = [...body.matchAll(/\[\[([^\]\n]+)\]\]/g)].filter((m) => targets.includes(normalizeTarget(m[1]!)));
      const first = match[0];
      linked.push({
        path: row.path, title: row.title, mentions: Math.max(1, match.length),
        snippet: first ? snippetAround(body, first.index!, first[0].length) : toSnippet(body.slice(0, 160)),
      });
    }
    const linkedPaths = new Set(linked.map((entry) => entry.path));
    const terms = [...new Set([title, noteNameFromPath(path)])].filter((term) => term.trim().length >= 2);
    const phrase = terms.map((term) => `"${term.replace(/"/g, " ")}"`).join(" OR ");
    const candidates = await this.options.db.selectFrom("brain_items").select(["path", "title", "body"])
      .where("source_id", "=", sourceId).where("deleted_at", "is", null).where("external_id", "!=", path)
      .where(sql<boolean>`search @@ websearch_to_tsquery('english', ${phrase})`)
      .limit(MAX_BACKLINKS * 2).execute();
    const unlinked: BrainBacklink[] = [];
    for (const row of candidates) {
      if (!row.path || linkedPaths.has(row.path) || unlinked.length >= MAX_BACKLINKS) continue;
      const mentions = terms.flatMap((term) => findUnlinkedMentions(row.body, term));
      const first = mentions[0];
      if (!first) continue;
      unlinked.push({ path: row.path, title: row.title, mentions: mentions.length, snippet: snippetAround(row.body, first.index, first.length) });
    }
    return { path, linked, unlinked };
  }

  /** "Link all" in one note: every unlinked mention of the target becomes a link, as one etag-checked write. */
  async linkMentions(sourcePath: string, targetPath: string, baseEtag: string): Promise<BrainLinkMentionsResult> {
    const { title } = await this.targets(targetPath);
    const source = await this.options.vault.read(sourcePath);
    if (source.etag !== baseEtag) throw new BrainNoteConflict(source);
    const name = noteNameFromPath(targetPath);
    const ambiguous = await this.ambiguousBareTargets(targetPath, [name.toLowerCase()]);
    const target = ambiguous.size ? qualifiedLinkTarget(targetPath) : name;
    let content = source.content;
    let linked = 0;
    for (const term of [...new Set([title, name])]) {
      const result = linkMentions(content, term, target, name);
      content = result.content;
      linked += result.linked;
    }
    if (linked === 0) return { sourcePath, etag: source.etag, linked: 0 };
    const saved = await this.options.vault.write({ path: sourcePath, content, baseEtag });
    return { sourcePath, etag: saved.etag, linked };
  }

  /** Every note linking to `path` (the note itself included, for self-links), not the display-capped list. */
  private async linkingPaths(targets: string[]): Promise<{ paths: string[]; truncated: boolean }> {
    const sourceId = await this.options.index.sourceId();
    const paths: string[] = [];
    for (let offset = 0; offset < MAX_MOVE_REWRITES; offset += 1_000) {
      const rows = await this.options.db.selectFrom("brain_links as l").innerJoin("brain_items as i", "i.id", "l.from_item_id")
        .select("i.path").distinct()
        .where("i.source_id", "=", sourceId).where("i.deleted_at", "is", null).where("l.kind", "=", "wikilink")
        .where("l.to_target", "in", targets).orderBy("i.path").offset(offset).limit(1_000).execute();
      for (const row of rows) if (row.path) paths.push(row.path);
      if (rows.length < 1_000) return { paths, truncated: false };
    }
    return { paths, truncated: true };
  }

  /**
   * Moves a note, then rewrites inbound `[[links]]` in every linking note (not the display-capped
   * backlinks list), self-links included, with etag-checked writes. A note that changes concurrently
   * keeps its old link and is reported, never overwritten; past the bounds `rewriteTruncated` is set.
   */
  async move(from: string, to: string, baseEtag: string): Promise<BrainMoveNoteResult> {
    if (from === to) throw new BrainError("invalid");
    const { title, targets } = await this.targets(from);
    const destinationName = noteNameFromPath(to).toLowerCase();
    const [{ paths: linking, truncated }, ambiguous] = await Promise.all([
      this.linkingPaths(targets),
      this.ambiguousBareTargets(from, [...targets, destinationName]),
    ]);
    let skippedOverflow = false;
    await this.options.vault.move(from, to, baseEtag);
    let rewrittenNotes = 0;
    let rewrittenLinks = 0;
    const skippedNotes: string[] = [];
    const ambiguousLinks: NonNullable<BrainMoveNoteResult["ambiguousLinks"]> = [];
    const skip = (path: string) => {
      if (skippedNotes.includes(path)) return;
      if (skippedNotes.length < 200) skippedNotes.push(path);
      else skippedOverflow = true;
    };
    // `linking` holds the notes whose links resolve to the moved note (its path, file name or title);
    // rewriteLinks reads targets the same way and changes only the links that follow the move.
    for (const linkingPath of linking) {
      const notePath = linkingPath === from ? to : linkingPath;
      try {
        const note = await this.options.vault.read(notePath);
        const result = rewriteLinks(note.content, from, to, { title, ambiguous, qualifyDestination: ambiguous.has(destinationName) });
        for (const target of result.ambiguousTargets ?? []) {
          skip(notePath);
          if (ambiguousLinks.length < 200) ambiguousLinks.push({ path: notePath, target });
          else skippedOverflow = true;
        }
        if (result.rewritten === 0) continue;
        await this.options.vault.write({ path: notePath, content: result.content, baseEtag: note.etag });
        rewrittenNotes++;
        rewrittenLinks += result.rewritten;
      } catch (error: unknown) {
        if (!(error instanceof BrainError)) throw error;
        skip(notePath);
      }
    }
    return {
      from, to, rewrittenNotes, rewrittenLinks, skippedNotes,
      ...(ambiguousLinks.length ? { ambiguousLinks } : {}),
      ...(truncated || skippedOverflow ? { rewriteTruncated: true } : {}),
    };
  }
}
