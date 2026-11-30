# Whiteboard owner editor verification

The pre-change app received a trusted PNG paste event inside a Chromium sandbox and left the scene empty. The candidate browser regression runs a production Vite build through the Matrix iframe and signed asset helpers, the owner bridge request binding, and the real gateway route backed by PGlite. It pastes a PNG, adds a rectangle, switches boards, reloads, checks rendered pixels, exports PNG, and downloads and imports an editable board with its image.

Database tests prove that a stale revision leaves the saved scene and assets intact, imported boards and images commit together, and repeating the same create request returns success. They also cover rejection of legacy writes to an upgraded board and cleanup on deletion. Real PostgreSQL multi-connection qualification remains pending.

| Surface | Live evidence |
| --- | --- |
| Web Canvas | Preview and recording pending |
| Web Desktop | Local Chromium fixture passed. Preview and recording pending |
| Electron Desktop | Bridge unit coverage. Live app and recording pending |
| Web Mobile | Preview and recording pending |
| Native Mobile | Device and recording pending |

## Device recovery

The signed browser fixture rejects writes to the owner database, then confirms that screenshot edits survive a reload in IndexedDB. It finds the draft in the board chooser, retries to the real gateway route, checks the saved revision, and verifies that the local record is removed. The draft bridge is restricted to Whiteboard. Electron tests cover an app reload, a stale acknowledgment, and an account change against the native file store. Native Mobile tests cover verified-document dispatch to the device store. Native device restart evidence remains pending.

Board-scoped collaboration remains open in the project plan.
