# Whiteboard editor and board workflows

**Feature branch** `2711-whiteboard-editor`
**Created** 2026-11-30
**Status** Draft
**Scope** The bundled Whiteboard app on Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile.

## User scenarios and testing

### Annotate a screenshot (P1)

A user pastes a screenshot, drops a file, or selects an image from the picker. They resize or crop it, mark it up with drawings and text, then leave and reopen the board. The image and annotations appear on reopening and in the exported PNG. Paste honors normal text editing inside fields. Phone users can use the image picker without a keyboard.

### Edit a diagram (P2)

A user makes a diagram with shapes, sticky notes, and labeled connectors. They multi-select, copy or cut objects between boards, duplicate, group, rotate, align, distribute, lock, reorder, and restyle the selection. When a connected shape moves, its arrow follows. Undo and redo restore complete operations. A user can fit the content to the viewport, find text, and navigate by keyboard or touch.

### Take a board elsewhere and recover edits (P3)

A user exports a whole board or a selection as an image, copies it to the clipboard, or downloads an editable board that restores its images and elements on import. An existing board opens with its original content and identity. A failed save or an edit from another window leaves a recoverable local version and a clear status. A user can continue editing an open board during a disconnect and reconcile it on reconnect.

### Share one board (P4)

An owner shares one board for viewing or co-editing through Matrix. A viewer can open and see the drawing. Two editors can make independent changes, see updates, and reconnect after a brief interruption. The owner can stop sharing. Access to a board and its images ends on revocation or when the participant loses the underlying Matrix access.

## Requirements

- **FR-001** Accept image paste, image drop, and file picking through the focused board. Offer useful feedback for unsupported, corrupt, and over-limit files.
- **FR-002** Preserve the image through undo, redo, board switch, reopen, and export. Support moving, aspect-ratio-preserving resize, rotation, cropping, and deletion.
- **FR-003** Support object clipboard operations within and between boards, plain-text paste, select all, keyboard nudging, duplication, grouping, locks, z-order, alignment, distribution, and formatting existing shapes and text.
- **FR-004** Support editable sticky notes, diamond shapes, frames, erasing, labeled bound and elbow connectors, and reusable symbols.
- **FR-005** Support pan and zoom by mouse, trackpad, and touch, fit to content or selection, scene search, and a discoverable shortcut reference.
- **FR-006** Export PNG and SVG for the whole board or the selection, copy a rendered image, and round-trip an editable scene with its assets. Import carries content into an explicitly chosen destination.
- **FR-007** Preserve existing boards, board names, content order, visual attributes, and board operations. Preserve editability when restoring a legacy scene.
- **FR-008** Indicate durable saves accurately. Keep pending drafts isolated per board, retain recoverable work on save failures and conflicts, and offer a retry or a separate recovered copy.
- **FR-009** Keep personal boards private by default. Share only the selected board and its assets, distinguish viewing from editing, propagate remote edits, and revoke access promptly.
- **FR-010** Provide board navigation and core editing controls at narrow window sizes and with keyboard focus. Platform clipboard restrictions should yield a visible, practical alternative.
- **FR-011** Evaluate the utility of a minimap, a command palette, Mermaid paste, and spreadsheet chart paste during editor integration. Ship supported capabilities with their applicable input bounds and document any gaps in the verification record.

### Edge cases

- Paste while writing text, changing boards, or confirming a destructive operation.
- Reopen a board after an upload, a partial save, a fast close, or a dropped connection.
- Concurrent edits to one board and an unrelated board update.
- Import a board with missing assets or unsupported data, or export a large board.
- Try to access a different board or a previously shared asset after revocation.

### Key entities

- **Board** holds a name, an editable scene, a revision, and an owner.
- **Element** represents a shape, note, stroke, connector, frame, text block, or positioned image.
- **Image asset** contains validated image bytes referenced by one or more elements.
- **Draft and access state** identify the pending revision for a board and the Matrix identities authorized to view or edit a shared board.

## Success criteria

- On all five launch surfaces, a user can insert an image, annotate it, leave the board, reopen it, and export a PNG with the image and annotations visible.
- An editable download of a mixed board reopens with every supported element and image. An existing version-one board remains editable after upgrade.
- A stale save cannot silently overwrite a newer revision. Failed and interrupted saves retain an identifiable draft.
- A share grants access to exactly one board. A viewer cannot edit it, and a revoked participant cannot load its scene or images.
- Each affected surface has a live screenshot and short recording, with the tested build and scenario recorded. A companion public documentation PR covers supported workflows.
