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

## Board sharing implementation

Introduce a `whiteboard` collaboration resource kind in the signed connection ticket, directory, and home scope. Its resource ID is the existing board UUID. A board share uses Matrix's current organization membership and existing viewer and contributor grants for that resource. The creator retains ownership and uses the same personal Whiteboard data. Keep the bundled app excluded from the whole-app share picker.

| Surface | Authority | Resource boundary |
| --- | --- | --- |
| Owner share setup | Proof-bound owner-runtime session and current organization membership | Resolve the board in the owner's database before creating a scope. A retry returns the same scope for the same board and organization. |
| Recipient launch | Platform directory and proof-bound direct session | Match the signed resource kind and scope to the original runtime, actor, and organization. |
| Read scene and images | Current direct session with read access | Resolve the board from the verified scope. Read that board only. Image reads include the loaded scene revision and resolve one referenced file. |
| Edit scene and images | Current direct session with contributor access | Recheck authority and scene revision inside the commit. Image files and scene rows commit together. Await current membership evidence before starting the transaction. |
| Follow edits and revoke | Existing scoped event transport and grant revocation | Send only a revision hint. Reauthorize every refresh, reconnect, and file read. Close streams and reject queued writes when the grant epoch changes. |

Use dedicated board routes in the direct allowlist. Read one image per request to fit the relay response cap. Shared writes whose serialized scene and image changes exceed the 96 KiB control-frame cap use bounded, expiring parts in the owner database, with a digest and a final commit. Keep the existing 1 MB commit and per-board image limits. Lock the scope row before updating a shared board so revocation and mutation serialize. The owner's private deletion also invalidates the share and follows that lock order. A stale revision leaves the current draft and offers recovery. Clients refresh clean boards after a revision hint, and reconcile non-overlapping changes against the last common scene before retrying on conflict.

Keep the shared viewer in the shell with the same board editor and a scoped transport. View-only participants can navigate the board, and the host refuses all write requests. Reuse Matrix's shared-resource discovery and access controls on each launch surface. Test two independent actors with real signed sessions and independent PostgreSQL connections, including cross-board image reads, stale and overlapping changes, viewer writes, membership loss, revoke races, and duplicate commits. Deploy to a collaboration preview with two test accounts for live captures.

## Review structure

Keep the spec, owner editor and storage, portability and recovery, and board sharing in bounded reviewable layers if the combined changes exceed the repository PR limit. Each implementation layer has real regression coverage and links the shared Linear ticket. The separate public docs PR follows the capabilities qualified in the product PRs.
