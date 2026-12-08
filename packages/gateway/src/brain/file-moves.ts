import { sql, type Kysely } from "kysely";
import { boundedProvenanceTransaction } from "../google-data/provenance/transaction.js";
import type { BrainDatabase } from "./database.js";
import { BrainError } from "./errors.js";

type BrainFileMove = { from: string; to: string };
type BrainFileMovePlan =
  | { kind: "untracked" }
  | { kind: "blocked" }
  | { kind: "tracked"; commit(): Promise<void> };

export interface BrainFileMovesPort {
  /** Files holds the owner-file guard and passes validated, home-relative paths. */
  prepare(ownerId: string, moves: readonly BrainFileMove[]): Promise<BrainFileMovePlan>;
  /** Source-only preflight under the same guard, before a relay reads the files. */
  hasTrackedPaths(ownerId: string, paths: readonly string[]): Promise<boolean>;
}

function vaultRelative(path: string): string | null {
  if (path === "brain") return "";
  return path.startsWith("brain/") ? path.slice("brain/".length) : null;
}

function under(column: string, path: string) {
  const ref = sql.ref(column);
  return path === "" ? sql<boolean>`true` : sql<boolean>`(${ref} = ${path} OR starts_with(${ref}, ${`${path}/`}))`;
}

function movedPath(column: string, { from, to }: BrainFileMove) {
  return sql<string>`${to} || substr(${sql.ref(column)}, char_length(${from}) + 1)`;
}

function personalSources(db: Kysely<BrainDatabase>, ownerId: string) {
  return db.selectFrom("brain_sources").select("id").where("scope_kind", "=", "personal").where("scope_id", "=", ownerId);
}

function noteArtifacts(db: Kysely<BrainDatabase>, ownerId: string, from: string) {
  return db.selectFrom("brain_source_artifacts").where("source_id", "in", personalSources(db, ownerId))
    .where("kind", "=", "note").where(under("ref", from));
}

const activeWriter = sql<boolean>`write_until > clock_timestamp()`;

function inspectTracking(db: Kysely<BrainDatabase>, ownerId: string, path: string) {
  const notes = noteArtifacts(db, ownerId, path);
  const captured = db.selectFrom("brain_captures").select("id").where("owner_id", "=", ownerId).where(under("target_path", path));
  const people = db.selectFrom("brain_entities").select("id").where("owner_id", "=", ownerId)
    .where("note_path", "is not", null).where(under("note_path", path));
  return db.selectNoFrom((eb) => [
    eb.or([eb.exists(notes.select("id")), eb.exists(captured), eb.exists(people)]).as("tracked"),
    eb.exists(notes.where(activeWriter).select("id")).as("writing"),
  ]).executeTakeFirstOrThrow();
}

/** Remaps paths under Files' existing guard. The caller publishes or rolls back the disk rename. */
export function createBrainFileMoves(db: Kysely<BrainDatabase>, ownerId: string): BrainFileMovesPort {
  return {
    async hasTrackedPaths(requestOwnerId, paths) {
      for (const path of paths) {
        const from = vaultRelative(path);
        if (from === null) continue;
        if (requestOwnerId !== ownerId) throw new BrainError("forbidden");
        if ((await inspectTracking(db, ownerId, from)).tracked) return true;
      }
      return false;
    },
    async prepare(requestOwnerId, moves) {
      const candidates = moves.flatMap(({ from, to }) => {
        const source = vaultRelative(from);
        return source === null || from === to ? [] : [{ from: source, to: vaultRelative(to) }];
      });
      if (!candidates.length) return { kind: "untracked" };
      if (requestOwnerId !== ownerId) return { kind: "blocked" };

      const remaps: BrainFileMove[] = [];
      for (const { from, to } of candidates) {
        const match = await inspectTracking(db, ownerId, from);
        if (!match.tracked) continue;
        if (match.writing || !to || !from) return { kind: "blocked" };
        remaps.push({ from, to });
      }
      if (!remaps.length) return { kind: "untracked" };

      return {
        kind: "tracked",
        commit: () => boundedProvenanceTransaction(db, async (trx) => {
          // A learned-note writer takes a shared source lock before it records a write lease.
          // Recheck leases under the same row locks so a newly admitted writer cannot use the old path.
          await personalSources(trx, ownerId).orderBy("id").forUpdate().execute();
          for (const move of remaps) {
            const writing = await noteArtifacts(trx, ownerId, move.from).where(activeWriter).select("id").executeTakeFirst();
            if (writing) throw new BrainError("conflict");
            await trx.updateTable("brain_source_artifacts").set({ ref: movedPath("ref", move) })
              .where("source_id", "in", personalSources(trx, ownerId)).where("kind", "=", "note").where(under("ref", move.from)).execute();
            await trx.updateTable("brain_captures").set({ target_path: movedPath("target_path", move) })
              .where("owner_id", "=", ownerId).where(under("target_path", move.from)).execute();
            await trx.updateTable("brain_entities").set({ note_path: movedPath("note_path", move) })
              .where("owner_id", "=", ownerId).where(under("note_path", move.from)).execute();
          }
        }),
      };
    },
  };
}
