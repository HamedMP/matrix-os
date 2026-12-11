# Editor and runtime research

- The current app has no paste listener or image scene element. In a local Chromium iframe with the Matrix sandbox flags, a trusted paste event delivered a real PNG and the board stayed empty. Rectangle drawing, undo, redo, and PNG download worked in the same run.
- Excalidraw 0.18.1 is already locked in the workspace. Its editor exposes image insertion and transforms, object clipboard operations, bound arrows, search, libraries, and export. Matrix must supply owner storage, board selection, recovery, and collaboration. Qualify the editor and its static assets in Matrix's opaque-origin iframe. Legacy sticky notes require editable shape and text conversion if the SDK is selected.
- The generic database bridge caps each write request at 1 MB, and list queries currently read full rows. Keep image bytes outside scene documents and bound both reads and writes. The legacy conditional write compares the `payload` JSON column. Whiteboard stores scenes in `doc`, and Native Mobile needs support for the conditional write path.
- The existing organization app share exposes app data at app scope. Whiteboard requires a server-authorized board scope. Matrix's authenticated direct sessions, owner relay, and revision event infrastructure provide patterns for a board-scoped feature. Sharing needs separate checks for scene, images, mutation, and events.

## SDK qualification

Use the 0.18.1 open-source SDK for the owner editor. A Chromium spike using Matrix's production asset signing and iframe policy accepted a trusted clipboard image and included that image in SVG output. Package editor fonts as signed app assets, disable Vite module preloading, and serve consolidated CSS from the signed entry document.

Whiteboard writes the scene revision and its referenced assets in a dedicated owner database action. It reads the board index through projected metadata and fetches referenced asset bytes in bounded batches. This leaves the existing generic conditional-write operation available to its current callers.
