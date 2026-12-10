# Setup Import history invariants

- The importer skips recognized credential files. Regex redaction of free-form transcripts is best effort. A secret with an unrecognized name or shape can remain in the transcript.
- The ledger digest and history filename come from the original source bytes. New history contains the sanitized bytes. A retry of an already-recorded source deduplicates against the same digest.
- The legacy migration selects only live ledger rows for the specified owner. It considers the canonical history copy only if its current bytes still match the original digest. It skips unrecorded, undone, edited, previously sanitized, missing, and unsafe paths.
- A rewrite replaces just the history copy at its existing path. The source, ledger key, and Undo association stay intact. The ledger byte count remains a historical receipt.

## Legacy migration dry-run

Supply the owner's gateway database through `GATEWAY_DATABASE_URL`. The script requires the absolute Matrix data home and owner ID. The database connection is read-only. Dry-run is the default and reports candidate counts, skipped reasons, and before and after byte totals for proposed rewrites. The report contains no transcript content.

```bash
bun scripts/migrate-setup-import-history.ts --matrix-home "$MATRIX_HOME" --owner-id "$MATRIX_OWNER_ID" --dry-run
```

Rewriting a real owner history requires Hamed's approval. After approval, quiesce the owner's gateway, sync, and other writers for the maintenance window. The explicit `--apply` mode revalidates the original digest before each atomic replacement. Affected files retain their canonical path, so the existing per-item Undo still refers to the same history copy.
