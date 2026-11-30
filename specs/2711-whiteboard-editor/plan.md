# Whiteboard implementation plan

The main journey is image insertion through the bundled editor, durable save through Matrix, reopening, and export. The spec also defines ordinary editing, portability, and single-board sharing. Keep user-facing work independently reviewable under Matrix's PR size limits.

## Technical context

Whiteboard is a Vite React app in an opaque-origin iframe on Web Canvas, Web Desktop, and Web Mobile. Electron and Native Mobile have separate app bridge hosts. App data belongs to the owner and persists in PostgreSQL. Scene version 1 stores Matrix SVG elements in `scenes.doc`. The root workspace locks Excalidraw 0.18.1. Verify the installed SDK against the real iframe asset loading path before choosing the final renderer.

## Implementation order

1. Qualify clipboard delivery and the editor build with the shell CSP. Add an image insertion regression, then wire the focused canvas, picker, and drops, including image limits and undo behavior.
2. Preserve names, IDs, ordering, and legacy drawing data at the editor boundary. Validate board reopen and mixed-content editable export. Expand editor workflows alongside tests for transforms, bound connectors, object clipboard, keyboard focus, and mobile.
3. Complete persistence through the real app bridge. Keep scene data and image bytes separately bounded. Use optimistic concurrency in the write statement. Show save errors and per-board recoverable drafts. Use an owner-scoped host recovery store for disconnected drafts where supported.
4. Implement board-scoped authorization and realtime updates through the existing Matrix collaboration primitives. Verify distinct users, just-one-board access, view-only writes, asset authorization, revision handling, and revocation.
5. Run test, type, pattern, and production build checks. Collect exact-head live screenshots and recordings for all affected surfaces. Prepare the companion documentation PR in `FinnaAI/matrix-os-site/content/docs/`. Request stakeholder review of the screenshot and sharing flows.

## Security architecture and runtime wiring

| Operation | Authority and input |
| --- | --- |
| Owner board list and read | Existing Matrix principal, the app-scoped bridge, a bounded list, and validated board identifiers. |
| Owner scene save | Existing Matrix principal and owner app scope. Check the expected revision inside the write and report a conflict without replacing the working scene. |
| Image upload and read | Resolve the owning board on the server, validate declared type against decoded content and cap bytes and pixels. Use time-limited staged writes where the write spans requests. |
| Shared board, assets, and live updates | A signed Matrix recipient session bound to one board with a view or edit grant. Validate the grant on reads, mutations, event subscriptions, and reconnects. Invalidate the grant on revocation. |
| Draft recovery | Resolve owner, runtime, app, and board identities in the trusted host. Confirm the Whiteboard frame, native sender, or WebView document before dispatch. Each account and computer has up to eight pending drafts with an 8 MiB limit per draft. Clear only the revision acknowledged by the server. |

App startup mounts the owner bridge, loads a board descriptor, and restores the editor and its referenced images. A focused user action changes the editor and schedules a durable save. The writer serializes saves for each board. A host-backed draft covers interruptions and conflicts. Realtime messages carry bounded revision hints and participants reread the authorized scene. Never rely on origin-null browser storage or direct app fetches. Document route-specific limits, cleanup, and timeout values with each implementation layer.

## Failure and resource checks

Keep retryable image writes idempotent, isolate late replies to their original board, and preserve a usable local scene when loading or saving fails. Keep missing-image errors local to the failing asset. Bound scene size, image bytes and dimensions, decoder work, export pixels, and queued writes. Staged assets expire and deletion or compaction reclaims unreachable assets after the applicable undo and recovery period. Verify atomicity for cross-row writes and check authorization again when committing shared edits.

## Review structure

Keep the spec, owner editor and storage, portability and recovery, and board sharing in bounded reviewable layers if the combined changes exceed the repository PR limit. Each implementation layer has real regression coverage and links the shared Linear ticket. The separate public docs PR follows the capabilities qualified in the product PRs.
