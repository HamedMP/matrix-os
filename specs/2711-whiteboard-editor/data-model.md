# Whiteboard data model

| Record | Fields and invariants |
| --- | --- |
| Board | Stable ID, display name, creation and update times, revision, versioned scene. New writes retain existing board IDs. A board list needs only metadata. |
| Scene | Ordered editable elements, image references, and portable editor options. Stable IDs preserve connector and grouping references. Version 1 remains readable. |
| Image asset | Owner app and board scope, stable asset identity, MIME type, dimensions, and bounded encoded bytes. A committed scene references only successfully stored assets. |
| Pending draft | Owner, app, board, expected revision, local revision, and pending content. Acknowledgment clears only the matching revision. |
| Board grant | Board ID, existing Matrix recipient, permission, and revocation state. Every scene, edit, image, and event request resolves this scope from trusted state. |
