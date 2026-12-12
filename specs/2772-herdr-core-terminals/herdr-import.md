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
  - space `{id, name}` and tab `{id, name}` from the shared `herdrTerminalLocationFromLabels` parser, using `herdr.space`, `herdr.tab` and the Herdr-written `where` label. Names stay null when a label is missing or the display label is ambiguous. OSC titles are separate from grouping;
  - optional `parentAddress` for a bare, valid parent address on the same core. Join only within the returned computer and Herdr session. Adopted terminal opens still use their Matrix ref and incarnation;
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

## Phase 2: observe-only attach (945b9dd690)

`/ws/terminal/herdr-import?session=&id=` reuses the Herdr attach socket with one `herdr-core connect` per owner session (`HC_SESSION` only, at most 16, idle ones closed).
- It opens only sessions whose socket exists and that aren't Matrix's own.
- Viewers never take a lease: no input, no resize.

## Phase 3: owner-click adopt (backend first; UI waits for Figma 95)

- **3a. Plan and label** (runtime, pure plus one core call per terminal):
  - Adopt a whole Herdr space minus a checklist of addresses.
  - Skip terminals already adopted and terminals of other spaces.
  - Give each a new internal name (`matrix-tab-<32 hex>`) and label it in its own session: `matrix.owner=matrix`, `matrix.workspace=<the import workspace's session name>`, `matrix.tab=<internal name>`, `matrix.imported-from=<session>`.
  - If any label call fails, the labels already set in that batch are removed again.
  - Un-adopt removes exactly those four keys and never kills.
- **3b. Workspace on that core:**
  - One Matrix workspace per (session, Herdr space), named after the space. Its herdr session name keeps the `matrix-h-<hex>` form.
  - The store records `herdrCore: <session>`. The engine router sends that workspace's calls to an adapter on that core (unmanaged: never started or restarted by Matrix).
  - Tab records are created as running, with the internal name and the herdr address as the pane.
- **3c. Operations:**
  - `AdoptHerdrTerminals {session, spaceId, exclude[]}` and `UnadoptHerdrTerminals {workspaceId, tabIds[]?}` socket ops.
  - Gateway `POST /api/terminal/herdr-import/adopt` and `/unadopt`: owner only, `bodyLimit`, Zod per action, flag-gated, idempotent through the labels.

## Session allow-list (e9024e5c91)

- `MATRIX_HERDR_IMPORT_SESSIONS` (comma list), when set, limits the list, watch-only attach and adopt to those owner sessions.
- A shared or QA machine runs as the developer's own Unix user. Without it, the import would offer the developer's live Herdr sessions, and an adopt could label them.
- QA qualification sets it to a disposable session (`qa-import`). Unset means every owner session, which is Hamed's decision for real computers.

## Engineer preview native attach

Electron Studio can keep an owner-selected external Herdr pane as a tab. Its
reference binds the installation profile, source session, core ID, bare pane
address, and the original `created_ms`. Studio main authorizes the sender,
resolves the source through native discovery, and verifies the live birth on
one direct connection to the pinned core before attaching. The view and its
bounded output replay use the existing terminal transport. Detach releases the
viewer. Reopen starts a fresh verification, and connection loss retires the
viewer. No program launch, label write, or terminal End is part of adoption.

The disposable product proof exercises an original process plus output recorded
before adoption, fresh output and focus after reopen, and rejection of a
replacement birth. Saved SSH requires the same birth proof on the actual
remote line and a guarantee that a replaced line retires the viewer before any
automatic replay. The existing saved SSH read authority supplies route evidence.
