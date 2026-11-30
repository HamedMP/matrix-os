# Whiteboard owner editor verification

The pre-change app received a trusted PNG paste event inside a Chromium sandbox and left the scene empty. The candidate browser regression runs a production Vite build through the Matrix iframe and signed asset helpers, the owner bridge request binding, and the real gateway route backed by PGlite. It pastes a PNG, adds a rectangle, switches boards, reloads, checks rendered pixels, exports PNG, and downloads and imports an editable board with its image.

Database tests prove that a stale revision leaves the saved scene and assets intact, imported boards and images commit together, and repeating the same create request returns success. They also cover rejection of legacy writes to an upgraded board and cleanup on deletion. On a disposable PostgreSQL 16 instance, 25 concurrent saves left one winning scene and image, and 25 concurrent save and delete races left no board or orphaned assets. Each test run used two independent pools.

| Surface | Live evidence |
| --- | --- |
| Web Canvas | Preview and recording pending |
| Web Desktop | Local Chromium fixture passed. Preview and recording pending |
| Electron Desktop | Bridge unit coverage. Live app and recording pending |
| Web Mobile | Preview and recording pending |
| Native Mobile | Device and recording pending |

## Device recovery

The signed browser fixture rejects writes to the owner database, then confirms that screenshot edits survive a reload in IndexedDB. It finds the draft in the board chooser, retries to the real gateway route, checks the saved revision, and verifies that the local record is removed. The draft bridge is restricted to Whiteboard. Electron tests cover an app reload, a stale acknowledgment, and an account change against the native file store. Native Mobile tests cover verified-document dispatch to the device store. Native device restart evidence remains pending.

## Image exports

The signed Chromium fixture downloads an SVG containing the pasted image and confirms that **Copy PNG to clipboard** replaces a text clipboard entry with an image. The clipboard assertion failed with the default opaque-frame policy and passed with a write-only permission on the Whiteboard `srcdoc`. Selection-only export and native clipboard behavior still need qualification.

## Shared board gateway

The direct-owner route suite uses PostgreSQL 16 and signed proof-of-possession sessions. The Whiteboard case creates a scope for one board, accepts a viewer grant, reads a referenced image, and denies access to another board's image and an unreferenced image. It rejects stale image revisions, viewer writes, and invalid rasters. The case also sends and retries a 110 KB staged edit, races two signed contributors against one scene revision, and confirms revoked sessions lose scene and image access.

Shared board launch, event updates in the editor, integration with owner deletion, and live per-surface qualification remain open in the project plan.
