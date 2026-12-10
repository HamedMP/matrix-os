# Herdr import (spec 2772, ENG-756)

Proposal and Hamed's decisions: `studio-v2-swarm/requests/herdr-import.md` (2026-12-10).
A terminal can't move between herdr-core sessions, so import adopts it in place.

## Decisions

- Offer every Herdr session the owner has, each shown separately.
- Adopted terminals appear as a "Herdr" space per session on that computer, keeping Herdr's own spaces and tabs grouping (Figma section 95 spaces sidebar).
- Adopt a whole Herdr space in one click, with a checklist to leave some out. Un-adopt never kills.
- Build order: phase 1 (read-only list), 2 (observe-only attach), 3 (owner-click adopt). Everything is behind `MATRIX_HERDR_IMPORT=1` (runtime and gateway), QA first.

## Phase 1: read-only list

- **Discovery:** the session names of `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`.
  - Holder sockets (`<session>.holder.<id>.sock`) and Matrix's own sessions (`matrix`, `matrix-*`) are excluded.
  - At most 16 sessions. Names must match herdr's session pattern.
- **Read:** per session, one connection (`connectHerdrCore`, unmanaged, so it never starts or restarts the owner's core) and `terminal.list {all:false}`.
  - At most 512 terminals per session, 5 s per session. A session that can't be read is listed as `unavailable`, without its error.
- **Per terminal** (bounded, sanitised):
  - address, name, title;
  - space `{id, name}` and tab `{id, name}` from the labels `herdr.space`, `herdr.tab` and `where` ("<space> / <tab>");
  - cwd relative to the owner's home (null outside it);
  - creation time;
  - `adopted` (labelled `matrix.owner=matrix`);
  - agent facts through `agentWireFactsFromHc` (no argv, ever).
  - No screen text, env or argv.
- **Wire:** `ListHerdrImport` socket operation → gateway `GET /api/terminal/herdr-import`.
  - Owner principal only. 404 when the flag is off. Generic 503 on runtime failure.
  - Cached 2 s, so many viewers cost one read.

## Security

- Same Unix user: the runtime already owns these sockets. The read is list-only, with no input, labels or attach in phase 1.
- Names, titles and labels are owner-written text: the code caps their length and strips control characters before they leave the computer.
- Paths outside the owner's home are dropped, not echoed.

## Acceptance (phase 1)

- Unit: discovery keeps owner sessions and drops holders, Matrix's sessions and junk.
- Unit: the mapping groups by space and tab, carries `where` names, never carries argv, and bounds text.
- Unit: an unreadable session lists as unavailable while the others still list.
- Gateway: owner-only, flag-gated, generic errors.
- QA: the dev session list shows Hamed's `default` session spaces with agent status.
