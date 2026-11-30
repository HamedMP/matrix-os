# Whiteboard implementation tasks

## Specification and baseline

- [x] T001 Write the prioritized user journeys and compatibility criteria in `spec.md`.
- [x] T002 Reproduce a trusted PNG paste in the sandbox and check the production-signed editor build in `research.md`.

## Owner editor

- [x] T003 [US1] Model and test scene and image atomicity in `packages/gateway/src/whiteboard-storage.ts` and `tests/gateway/app-db-compare-and-swap.test.ts`.
- [x] T004 [US1] Wire the owner save request and scoped metadata queries through the web, Electron, and Native Mobile bridges.
- [x] T005 [US2] Mount the Excalidraw editor in `home/apps/whiteboard/src/BoardWorkspace.tsx` and convert legacy elements in `legacy-elements.ts`.
- [x] T006 [US1] Verify clipboard, annotation, board switching, image reopen, and PNG output in the signed Chromium fixture. The picker remains in the live surface checks.
- [ ] T007 [US2] Qualify geometry, arrow binding, clipboard focus, keyboard shortcuts, and touch editing on all affected surfaces.

## Portability and recovery

- [ ] T008 [US3] Verify editable board round trips and selection, SVG, and clipboard exports in `home/apps/whiteboard/src/BoardEditor.tsx`.
- [ ] T009 [US3] Verify save retry, concurrent writers, and recovered copies in `home/apps/whiteboard/src/use-board-workspace.ts`.
- [x] T010 [US3] Implement host-backed per-board draft recovery. Verify reload and reconnect using the signed browser fixture and verify the native bridge contracts.

## Board sharing

- [ ] T011 [US4] Implement an authorized board grant and recipient launch with Matrix's collaboration service.
- [ ] T012 [US4] Authorize scene and asset reads, commits, and event subscriptions to the identified board.
- [ ] T013 [US4] Verify view-only access, two live editors, access isolation, revocation, and retries with two Matrix accounts and PostgreSQL.

## Qualification

- [ ] T014 Run the Matrix PR checks and collect per-surface live evidence.
- [x] T015 Open the separate documentation PR from the corresponding `FinnaAI/matrix-os-site` worktree.

## GitHub review structure

T001–T005 establish the spec and owner editor. T006–T010 depend on that editor and its storage contracts. T011–T013 depend on the versioned board and asset model. If the product diff exceeds Matrix's PR limit, use a native stack for the spec and owner editor, portability and recovery, and collaboration layers under one verified Linear ticket. The public documentation PR is in the site repository.
