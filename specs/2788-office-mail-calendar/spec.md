# 2788: Office, Mail and Calendar on the Studio v2 design (WS-10)

Status: Draft · Owner: Hamed · Ticket: ENG-766 (parent ENG-756) · Program: `specs/2780-studio-v2-program/` · Predecessor: `specs/2710-office-mail-suite/` · Design: Figma `USFVlYYFZ3WKJBAzFZSceC`, sections 72 (`3152:113327`) and 73 (`3152:113331`), plus frame 38.6 (`3173:2`) in "J· Matrix agent".

Flags: `studio_v2` AND `studio_v2_office`. Flag off means the shipped apps exactly as they are on `main` today.

## 1. Goal and users

Ship the Docs, Sheets, Mail and Calendar apps on the Studio v2 design. Figma decides the scope:

- Keep the in-app design that already shipped. The REF.x frames are screenshots of it, and the O.x, M.x and C.x frames are rebuilt from it.
- Replace the start screens with the new homes: H.1 to H.5, each in light and dark.
- Add "Ask about this" and Compare-in-the-panel.

Users:
- an individual owner who works on real `.docx`/`.xlsx` files, Gmail/Outlook and Google/Outlook calendars on their Matrix computer;
- their agents (the Assistant panel, rabbits, Chat tools), whose every change stays a proposal until the owner accepts it.

Nothing is sent, invited or finalised without an explicit owner click (2710 rule, unchanged).

### What exists today (verified in code, 2026-12-07)

On `origin/main`:
- The engine `packages/office` (ENG-542 stack #3721–#3730).
- Docs, Sheets and Calendar (Google only) under `home/apps/{docs,sheets,calendar}`.
- The kit `home/apps/_shared/office-ui`, and the calendar provider layer `home/apps/_shared/office-accounts/calendar`.
- `/api/office/*` (handlers registered at `packages/gateway/src/office/routes.ts:125-140`; the service is built at `packages/gateway/src/server.ts:863`, its routes are passed on as `officeDocumentRoutes` at `:1306`, and the engine is closed at `:1898`).
- `/api/bridge/files` (`packages/gateway/src/app-files/routes.ts:91-118`, `packages/gateway/src/server/bridge-file-routes.ts`).
- Calendar-only office actions (`packages/gateway/src/integrations/office-actions.ts`).
- Docs already answers questions about a selection with paragraph citations (`home/apps/docs/src/agent/ask.ts`, `parseCitations`). Sheets already traces precedents in code (`home/apps/sheets/src/agent/trace.ts`, bounds in `limits.ts`: 400 nodes, depth 10).
- Compare already runs in the app on the engine mirror and opens its result as a **new unsaved document** whose differences are revisions by "Matrix Compare"; the files stay untouched (`home/apps/docs/src/compare/compare.ts:1-20`, `ui/compare/ComparePanel.tsx`, `CompareSummaryCard.tsx`). The gateway `document/compare` route writes a new output file under one path lock (`office/service.ts:191-209`) and is used only by agent tools.
- The per-path lock is a single-key `KeyedMutex` (`office/path-mutex.ts:48`, 64 keys × 16 waiters, `service.ts:70`); no operation holds two path locks.
- Assistant deadlines today: Sheets 45 s (`sheets/src/agent/limits.ts` `AI_TIMEOUT_MS`), Calendar 40 s (`calendar/src/agent/index.ts:40`), Docs none at app level; every single `ai.generate` call is capped at 35 s by the bridge (`shell/src/lib/os-bridge.ts:538-541`).
- No `ShortcutHelp` exists in Docs, Sheets or Calendar on `main` (only the PoC Mail has one). Docs has review shortcuts in `docs/src/review/shortcuts.ts`.
- Gmail is limited to a pilot cohort behind `gmail-public-access` (WS-16, spec 2793 R-GM-2); non-pilot owners see "Gmail is in limited beta".
- Today's start screens are `OfficeStartScreen` (`home/apps/_shared/office-ui/OfficeStartScreen.tsx:90`), used by `home/apps/docs/src/ui/StartScreen.tsx` and `home/apps/sheets/src/ui/StartScreen.tsx`.
- Recents live in one JSON slot per app: `recent_documents` (`home/apps/docs/src/session/recent-files.ts:19`, cap 100) and `recent_files` (`home/apps/sheets/src/session/recents.ts:19-21`, cap 20).

Only on branch `office-mail-suite-poc` (worktree `../matrix-os-office-suite`, 263 commits ahead and 244 behind `main` on 2026-12-07, never reviewed as PRs; about 131 files under `home/apps/mail`):
- The whole Mail app: `home/apps/mail`, about 15k source lines and 6.5k test lines.
- The mail adapters and the Outlook calendar adapter in `_shared/office-accounts`.
- Gateway mail actions: `gmail-compose.ts`, `gmail-mime.ts`, `microsoft-mail-{reads,writes,shared}.ts`, `microsoft-calendar-scheduling.ts`.
- The matching `MANAGED_WRITE_ACTIONS` lines.

**Where the gap reports disagree with the code, the code wins:**
- gaps-agy A17 lists the "Office suite (Docs, Sheets)" as a gap. They shipped on `main`.
- gaps-claude A17 lists a "Mail app" gap. It exists on the PoC branch; the gap is reviewed landing, not building.
- "Outlook Calendar" is not missing either: an adapter exists on the PoC, and direct Graph is in open stack #3797–#3801 (ENG-604).
- gaps-agy proposes the gateway tables `mail_cache` and `document_versions`. Mail already caches in owner-scoped app tables (`mail_threads`, `mail_folders`, `mail_snoozes` in the PoC `home/apps/mail/matrix.json`). Versions belong to WS-9 Files.
- Realtime co-editing stays out (2710 scope).

## 2. Scope by Figma frame

Every content frame in sections 72 and 73, plus 38.6, is listed below. The `Note /` frames are captions, not separate scope.

| Frame (node) | Requirement |
|---|---|
| REF.5 Mail 3-pane with agent redline draft, shipped (`3166:114482`) | MAIL-1, MAIL-5 (fidelity baseline) |
| M.1 Mail 3-pane inbox (`3166:120947`) | MAIL-1, MAIL-3 |
| M.2 Reply composer with agent redline (`3166:121359`) | MAIL-4, MAIL-5 |
| M.3 Assistant panel + Ask about this (`3166:121736`) | MAIL-6, ASK-1 |
| REF.6 Mail start, no account (`3166:114491`) | MAIL-2 |
| H.3 Mail home (`3166:135102`) | MAIL-7 |
| H.3d Mail home dark (`3166:135984`) | MAIL-7, HOME-6 |
| REF.7 Calendar week shipped (`3166:114500`) | CAL-1 |
| C.1 Calendar week view (`3166:121993`) | CAL-1 |
| C.2 Approve an agent proposal (`3166:122250`) | CAL-2 |
| H.4 Calendar home (`3166:135354`) | CAL-3, CAL-4 |
| H.4d Calendar home dark (`3166:136137`) | CAL-3, HOME-6 |
| REF.1 Sheets Home ribbon shipped (`3166:114446`) | OFF-1 |
| O.1 Sheets Home ribbon (`3166:115600`) | OFF-1 |
| O.2 Sheets Assistant tab + Ask about this (`3166:115962`) | ASK-1, ASK-2 |
| REF.3 Docs editor + Review panel shipped (`3166:114464`) | OFF-1 |
| O.3 Docs editor with tracked change (`3166:119222`) | OFF-1 |
| O.4 Docs Review tab + panel (`3166:119511`) | OFF-1 |
| O.5 Docs Compare in the panel (`3166:119763`) | OFF-2 |
| H.5 Office homes empty states (`3166:136426`) | HOME-5, MAIL-2, CAL-3 |
| REF.2 Sheets start shipped (`3166:114455`) | HOME-1 (kill-switch fallback) |
| H.2 Sheets home (`3166:134864`) | HOME-2, HOME-3, HOME-4 |
| H.2d Sheets home dark (`3166:135629`) | HOME-2, HOME-6 |
| REF.4 Docs start shipped (`3166:114473`) | HOME-1 (kill-switch fallback) |
| H.1 Docs home (`3166:134394`) | HOME-2, HOME-3, HOME-4, HOME-7 |
| H.1d Docs home dark (`3166:135358`) | HOME-2, HOME-6 |
| 38.6 "Ask about this" (`3173:2`) | ASK-1, ASK-3, ASK-4 (inline answer card) |
| 38.5 Slides (`3152:106729`) | X-1 (decision needed, §14) |
| 38.7 Research (`3152:107560`) | X-2 (consumes WS-7) |
| 38.10 Office add-ins, "later" (`3152:108974`) | X-3 (out of scope, per the frame title) |

30 frames, all mapped. Verified against `get_metadata` of both sections on 2026-12-07: section 72 has 13 content frames and 13 notes, section 73 has 16 content frames and 16 notes, plus 38.6 in "J · Matrix agent". The notes add no scope beyond the rows above.

Figma defects found while mapping (fix in Figma, never copy into code):
- O.5 status bar reads "0 revision". The app uses correct plurals, and "—" when the count is unknown (Vacuously true, §4).
- H.1 Trash has no count while Pinned, Shared and Org do. The app follows the frame: no Trash count; the Trash view has its own empty state.

## 3. Requirements

**Flags and fallback**
- **HOME-1** Both flags are resolved by the host (Web: shell; Electron: renderer), using `useFeatureFlag` from `@matrix-os/ui/feature-flags` (`packages/ui/src/feature-flags.ts:44`). The host passes the result into the app bridge as `MatrixOS.features.office_v2: boolean`, plus `onFeaturesChange`.
  - `useFeatureFlag` returns `null` while undecided. `null` counts as off (fail-safe to the shipped screen), so a slow flag source never blocks the app.
  - With the flag off, Docs and Sheets render today's `StartScreen` (REF.2/REF.4) unchanged, and the launcher hides Mail (§7, launcher gating).
  - A test switches the flag at runtime and asserts the home swaps without a reload and without losing an open document.

**Homes (H.1, H.2)**
- **HOME-2** The Docs and Sheets homes match H.1 and H.2:
  - header: "Open…" and "New document" / "New workbook"; the title bar keeps Share (OFF-1);
  - left nav: Home, Recent, Pinned (n), Shared with me (n), Org (n), Templates, Trash (no count, as in H.1);
  - an "Ask a rabbit" box with three suggestion chips and a "Draft it" button;
  - a "Continue where you left off" card;
  - a Pinned list;
  - a Recent grid with view tabs (Recent / Shared with me / Org) and source chips (This computer, Matrix home, Drive, Org drive);
  - "Start from a template", with "All templates".

  Counts come from the server. An unknown count renders no number, never `0`.
- **HOME-3** The Continue card names:
  - the file;
  - where and when it was last edited, and by whom (owner, agent, or a named member);
  - the anchor ("Background, paragraph 7", or "Assumptions, B3");
  - a revision count chip and a "Track changes on" chip.

  Resume opens the file at that anchor. "Open the Assistant" opens it with the Assistant panel focused.
- **HOME-4** The cards show skeleton thumbnails (line shapes for documents, a cell grid for sheets), built by the gateway from the engine. A thumbnail never includes document text.
- **HOME-5** The empty states match H.5 exactly, for Docs ("No documents yet"), Sheets ("No workbooks yet"), Mail ("Connect your mail") and Calendar ("Connect a calendar"). Each has a primary action, its sources, and "or ask a rabbit to start one".
- **HOME-6** The dark frames (H.1d–H.4d) render from the bridge theme tokens alone (`--matrix-*` → `--app-*` → `--oui-*`). Pinned-theme screenshots are compared in CI. Office CSS gains no new hex literals, enforced by a test that counts them.
- **HOME-7** The "Ask a rabbit" box runs the app's Assistant with the prompt, plus the chosen template or file.
  - It shows the default rabbit's name and avatar from WS-6 (`client.rabbits.*`, `resolveMascotAsset`) when a default is defined, and "the rabbit" with the Matrix mascot otherwise (§7).
  - The result is a new unsaved document carrying proposed tracked changes. Nothing is saved without a click.
  - With no AI access, the box becomes the existing `aiAccessMessage` prompt (`home/apps/_shared/office-ui/ai-access.ts:61`).

**Office in-app**
- **OFF-1** The editor surfaces stay as shipped:
  - O.1: ribbon, formula bar, grid, sheet tabs, status bar;
  - O.3: outline, page, tracked insertion, status bar;
  - O.4: Review ribbon, author/kind filters, revision cards.

  Each PR attaches frame-versus-app comparisons. Regressions are bugs. The only allowed change is the Studio title-bar Share action, which calls WS-11 and is hidden when that is unavailable.
- **OFF-2** Compare lives in the Docs panel (O.5).
  - "Compare with" lists, in order: (a) earlier versions of the same file from WS-9 `files.versions`; (b) sibling files that share the stem (`contract-v*.docx`); (c) Browse.
  - The panel shows the clause-level redline cards and the deterministic summary (today's `CompareSummaryCard`). An optional Assistant judgement carries an "AI" label.
  - "Apply as tracked changes" keeps the shipped behaviour: the engine mirror builds the comparison in the app and opens it as a new unsaved document whose differences are revisions by "Matrix Compare" (`compare.ts:20`). Neither file changes; saving needs a click. A result is dropped if the owner has since left or edited the open document (shipped `document_changed`/`document_edited` guards).
  - Compare runs in the app, not through `/api/office`, so it takes no gateway path lock.

**Ask about this**
- **ASK-1** In Docs, Sheets and Mail, selecting text or a cell shows a floating "Ask about this" chip (the existing `FloatingMenu`). A keyboard shortcut does the same. The default is `Mod+Shift+A`, registered through WS-3 `registerStudioCommand`; Chrome binds Cmd/Ctrl+Shift+A to tab search, so a Web Desktop e2e asserts the key reaches the app in Chrome, Safari and Firefox, and the binding changes if it does not (§14 Q10).
  - Docs answers through the existing `agent/ask.ts` with its `[b12]` paragraph citations; nothing new is built for citations.
  - The selection is pinned as a context chip ("Ask about B3", or "Ask about 'Legal wants a final answer'") in the Assistant panel, with suggested questions.
  - The answer cites the anchor and can jump back to it.
- **ASK-2** In Sheets, the context includes the cell's value, formula, its precedents (from the existing `agent/trace.ts` walk under its `limits.ts` bounds, then cut to the first 50 cells, with "and N more" when cut) and the nearby header labels.
- **ASK-3** Each app publishes its current selection as an `AskAboutContext`. When WS-14 exists, the global overlay opens through `openMatrixAgent({ context: [AgentContextRef] })` (spec 2791 OV-7); the mapping `AskAboutContext → AgentContextRef` lives in WS-10 and is tested against the real WS-14 schema. The in-app panel works without WS-14.
- **ASK-4** 38.6 inline card: under the selection, a card "Ask about this sentence" (or "…cell") with a question field and the answer inline. "Continue in Assistant" moves the exchange to the panel with the context chip (M.3, O.2). Escape or a click outside closes it; the answer is kept in the panel history.

**Mail** (ported from `office-mail-suite-poc`; the design is kept)
- **MAIL-1** The M.1 three-pane inbox:
  - account card;
  - a "Home" entry above Inbox in the folder rail when the flag is on (H.3);
  - folders/labels with counts;
  - search with operator hints and the filter chips Unread, Flagged, Has attachment;
  - a virtualised conversation list with bulk checkboxes;
  - the reading pane, with sanitised HTML in a sandboxed frame;
  - a status bar ("Up to date", with a timestamp).
- **MAIL-2** No connected account: the REF.6 connect state, and the H.5 mail card when the flag is on. "Connect" deep-links to WS-15 Settings → Integrations. A Gmail owner outside the pilot cohort sees WS-16's "Gmail is in limited beta" state (R-GM-2), never an OAuth error.
- **MAIL-3** Archive, label, move, snooze, read/unread and trash apply optimistically, with a 5 s undo bar. Server failure restores the item and shows an error; a removal is never silently dropped.
- **MAIL-4** The composer:
  - recipient chips, rich text, attachments of at most 10 MiB in total, signature. Web and Electron use a bounded attachment upload through the gateway under an owner session and the installed Mail identity. The gateway streams the bounded upload to the platform's internal Mail-draft attachment handler using its verified runtime identity. The platform stages bytes against owner, runtime, installation, draft and expiry. Draft actions carry attachment references through the existing JSON bridge; the provider executor validates those bindings and the aggregate cap, then reads staged bytes locally. Expire unused references and clean up after successful save or explicit cancellation;
  - drafts saved to the provider;
  - Send requires a click, then `ConfirmSend` when the draft contains agent-inserted text that has not been accepted yet;
  - "Draft saved" only after the provider confirmed the save; "Show quoted text" collapses the quote (M.2).
- **MAIL-5** An agent draft shows as tracked insertions ("Inserted by Assistant"), with Accept/Reject, Accept all/Reject all, "1 of N" change navigation, Suggest edits and Rewrite (M.2, REF.5).
- **MAIL-6** The Assistant panel offers summarise, reply, and Ask about this on a selected sentence (M.3, 38.6).
- **MAIL-7** The Mail home (H.3):
  - a greeting with triage counts: needs reply, waiting on, newsletters, receipts;
  - a bucket list per category;
  - Ask a rabbit to draft;
  - Continue your draft;
  - an account switcher with "Add an account".

  The buckets are deterministic (§8). The greeting sentence may be AI-written, but its counts come from code.
- **MAIL-8** Outlook mail through direct Microsoft Graph (ENG-604), once #3797–#3801 merge. Until then, Outlook accounts show "Outlook mail is coming soon" in the account switcher. They never fail silently.
- **MAIL-9** Agentic search with ranked reasons, triage suggestions, and bulk drafts with per-row status and a confirmed batch send (ported).

**Calendar**
- **CAL-1** C.1 is kept as shipped:
  - New event, Today and navigation;
  - Day / Work week / Week / Month / Agenda;
  - mini month and calendar list, all-day row, now line;
  - tentative events, and agent proposals drawn dashed.
- **CAL-2** Opening a proposal (C.2) shows its reason, with Add, Move and Decline. Invites go out only after the owner confirms.
  - A proposal whose start has passed shows "Expired", and its Add is disabled.
  - The existing caps hold: 50 proposals, at most 14 days long (`home/apps/calendar/src/model/proposals.ts:21-25`).
- **CAL-3** The Calendar home (H.4) is a "Today" tab before Week/Month/Agenda. It shows:
  - today's timeline with a Now marker and free gaps;
  - a "To approve" list with one-line reasons and conflict warnings ("Clashes with your dentist appointment");
  - "Upcoming";
  - free-busy across accounts;
  - a "Calendars (n)" toggle in the header;
  - Ask a rabbit with three suggestion chips.
- **CAL-4** Multi-account: Google and Outlook calendars side by side (ENG-667 after #3797–#3801). A team row comes from WS-11 team free-busy when that is available. An account that fails shows "couldn't check", never "Free".

**Cross-cutting**
- **X-1** Slides (38.5): not built until Hamed decides (§14, Q1).
- **X-2** Research (38.7): a "Research" mode in the Docs Assistant that calls WS-7 `brain.ask` with citations. If WS-7 does not ship it, the mode stays hidden.
- **X-3** Add-ins (38.10): out of scope. The frame itself says "later".
- **X-4** Every user action has a keyboard shortcut. The PoC Mail `ShortcutHelp` moves to `_shared/office-ui` and is used by all four apps (`?` opens it); Docs, Sheets and Calendar have none on `main` today. Each app registers its commands for Studio ⌘K through WS-3 `registerStudioCommand` when that exists. Focus order and focus rings follow the frames; every icon-only button has a screen-reader label.

## 4. UX rules from the quality bar, applied

- **Perceived latency.**
  - Homes paint from the last list kept in memory and in the `office_home_cache` app KV within one frame, then reconcile.
  - Skeletons appear only after 150 ms.
  - Hovering a Recent card or a mail row for 150 ms prefetches:
    - the file's `stat` and thumbnail, or the thread's `get_thread`;
    - at most 2 entries, 20 MiB in total, evicted LRU.
  - Opening a file shows the document chrome immediately, with the page streaming in after.
- **Optimistic UI.**
  - Pin/unpin, remove from Recent, mail triage, and calendar proposal Add/Decline apply instantly and reconcile against the server `revision`.
  - On a pin conflict the user's choice stays visible, with a "Changed elsewhere — keep mine / use theirs" chip.
  - A failed save keeps the local document, with "Retry" or "Save as" (2710 rule).
- **Coyote time.**
  - The mail status bar shows "Reconnecting" after 800 ms without a provider response on refresh, and "Offline" after 5 s.
  - Archive, trash, remove-from-Recent and proposal Decline each get a 5 s undo.
  - Dragging mail onto a folder accepts a drop within 8 px outside the row. The floating Ask chip tolerates 120 ms of pointer overshoot.
- **Hitstop.** Used only on accepting all agent revisions (O.4, M.2), adding an agent calendar proposal (C.2), and sending mail after confirmation.
  - A 70 ms settle before the transition, then one accent pulse on the item.
  - Skipped under `prefers-reduced-motion`. Never on single accepts or on triage.
- **Graceful degradation.**
  - No AI: the Assistant and Ask a rabbit show the AI-access prompt; editing still works.
  - Drive not connected: the Drive chip reads "Connect Drive".
  - WS-11 missing: the Shared with me and Org entries are hidden, not zero.
  - WS-9 versions missing: Compare offers sibling files and Browse.
  - Outlook not migrated: the explicit "coming soon" row.
  - One calendar account failing never blanks the home.
- **Progressive disclosure.**
  - Homes show Continue, Pinned and Recent first. The template gallery shows 6, with "All templates" behind it.
  - Compare options (ignore formatting, author name) sit behind "Options".
  - The Mail agent's search reasons are one click away.
- **Information scent.**
  - Every card shows its source chip, last edited time and actor, and revision count.
  - Folders show unread counts.
  - Proposals say who proposed them and why.
  - Search results show a snippet and a source.
  - Pinned, Shared with me and Org show counts from the server; Trash shows none (H.1). An unknown count shows nothing, never "0" or "Empty".
- **Liveness.**
  - Every status line carries a timestamp ("Up to date · 2 min ago"). It turns to "Last checked 12 min ago" after 5 min without a successful refresh.
  - Each model call is capped at 35 s by the AI bridge. Each run keeps its shipped deadline (Sheets 45 s, Calendar 40 s); Docs, Mail, Ask a rabbit and the ASK-4 card get a 60 s run deadline (Docs has none today). On expiry the run shows "No answer — Retry". A Cancel is always visible.
  - Calendar proposals expire (CAL-2), and agent revisions name their author and time.
- **Deadlock freedom.**
  - No WS-10 operation holds two path locks. Compare runs in the app with no gateway lock; the gateway `document/compare` reads both inputs unlocked and locks only its output (`service.ts:191-209`). Agent `touch` runs after the path lock is released. A test asserts `touch` is never called while the path lock is held.
  - Lock order is fixed: path lock, then (never inside it) a Postgres transaction. Thumbnail generation, `stat` reconciliation and every provider call stay outside every Postgres transaction.
  - Mail bulk operations and bulk drafts run rows sequentially under one bounded queue (PoC), so no row waits on another.
- **Linearizability.** Every write to `office_home_items` goes through one `OfficeHomeRepository`, and every update carries `WHERE revision = :base` (pin, remove) or is an idempotent upsert that bumps `revision` (touch, import). Every surface (Docs, Sheets, Studio Files/Recents via the SDK, CLI) reads the same rows and the `office.home.changed` events on WS-2's ordered stream. The Calendar action carries the proposal ID to the provider and reconciles ambiguous responses against its stable event identity. Match the intent before returning a previously created event. `extendedProperties` may retain provenance. Disable Add while the current request is in flight.
- **Vacuously true.**
  - Never "Up to date" before a successful list call.
  - Never "No changes" in Compare unless both documents parsed and were compared.
  - Never "Free" without free-busy from every listed account.
  - Never "0 revisions" when the describe failed; show "—" instead.
  - Mail "Nothing needs a reply" only after triage ran over at least one synced page.
  - Every test lane asserts at least one executed test.
- **Accessibility and motion.** WCAG AA contrast in both themes (checked on the H.xd screenshots); every hitstop, skeleton shimmer and undo-bar slide is interruptible and skipped under `prefers-reduced-motion`; the undo bar and status changes are announced through an `aria-live="polite"` region.

## 5. Data model and contracts

**New contract** `packages/contracts/src/office-home.ts` (subpath `@matrix-os/contracts/office-home`; Zod 4 `zod/v4`):

```ts
OfficeAppSchema = z.enum(["docs", "sheets"])
OfficeSourceSchema = z.enum(["this_computer", "matrix_home", "drive", "org_drive", "shared"])
OfficeHomeViewSchema = z.enum(["recent", "pinned", "shared", "org", "trash"])
OfficeAnchorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("paragraph"), index: z.int().min(0).max(1_000_000), label: z.string().max(120) }),
  z.strictObject({ kind: z.literal("cell"), sheet: z.string().min(1).max(31), ref: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/), label: z.string().max(120) }),
])
OfficeLocalHomeItemSchema = z.strictObject({ id: z.uuid(), app, path: HomeRelativePath /* ≤4096, app-files rules */, name: z.string().max(255),
  source, sourceLabel: z.string().max(80), lastOpenedAt: z.iso.datetime(), lastEditedAt: z.iso.datetime().nullable(),
  lastEditedBy: z.strictObject({ kind: z.enum(["owner","agent","member"]), label: z.string().max(80) }).nullable(),
  pinnedAt: z.iso.datetime().nullable(), anchor: OfficeAnchorSchema.nullable(), revisionCount: z.int().min(0).nullable(),
  trackChanges: z.boolean().nullable(), state: z.enum(["ok","missing"]), revision: z.int().min(1) })
OfficeDriveHomeItemSchema = OfficeLocalHomeItemSchema.omit({ path: true }).extend({ kind: z.literal("drive"), driveRef: OpaqueDriveRefSchema })
OfficeHomeItemSchema = z.union([OfficeLocalHomeItemSchema, OfficeDriveHomeItemSchema])
OfficeHomeListRequestSchema   = { app, view, source?: OfficeSourceSchema, cursor?: z.string().max(256), limit: z.int().min(1).max(50).default(24) }
OfficeHomeListResponseSchema  = { items: OfficeHomeItemSchema[] /* ≤50 */, nextCursor: string|null,
                                  counts: { pinned: int|null, shared: int|null, org: int|null, trash: int|null }, asOf: iso }
OfficeHomeTouchRequestSchema  = { app, path, source, anchor?: OfficeAnchorSchema, edited: z.boolean() }
OfficeHomePinRequestSchema    = { app, id, pinned: z.boolean(), baseRevision: z.int().min(1) }
OfficeHomeRemoveRequestSchema = { app, id, baseRevision }
OfficeHomeRestoreRequestSchema = { app, id, baseRevision }   /* baseRevision = the revision returned by remove */
OfficeHomeImportRequestSchema = { app, entries: z.array({ path, openedAt, source? }).max(100) }
OfficeThumbnailRequestSchema  = { path, version: BridgeFileVersionSchema }
OfficeThumbnailSchema = z.discriminatedUnion("kind", [
  { kind: "document", lines: z.array({ role: z.enum(["title","heading","body"]), width: z.number().min(0).max(1) }).max(16), revisionCount, trackChanges },
  { kind: "sheet", cols: z.int().max(8), rows: z.int().max(12), filled: z.string().max(96) /* bitmap */, headerRow: z.boolean() } ])
OfficeHomeChangedEventSchema = { type: "office.home.changed", app, revision: int, at: iso }
```

**New shared contract** `packages/contracts/src/ask-about.ts`, landed through a WS-2 contract PR:

```ts
AskAboutContextSchema = {
  app: AppIdentitySchema,
  kind: enum["text", "cell", "range", "event", "message"],
  text: string ≤ 4_000,
  surrounding: string ≤ 16_000,
  anchor: { label ≤ 120, ref ≤ 256 },
  source: { title ≤ 255, path?: HomeRelativePath },
}
```

The text is untrusted: it is always wrapped as external content before any prompt.

**Kysely** `packages/gateway/src/office/home/database.ts` follows the `project-tasks/database.ts` pattern: versioned migrations in one transaction under advisory lock `matrix-office-home-schema`.
- Table `office_home_items`:
  - columns: `owner_id text`, `id uuid pk`, `app text CHECK in ('docs','sheets')`, `path text CHECK length ≤ 4096`, `name`, `source`, `source_label`, `last_opened_at timestamptz`, `last_edited_at`, `last_edited_by_kind`, `last_edited_by_label`, `pinned_at`, `anchor jsonb`, `revision bigint default 1`, `removed_at`, `created_at`, `updated_at`;
  - `UNIQUE (owner_id, app, path)`;
  - index `(owner_id, app, removed_at, last_opened_at DESC, id)`, and a partial index on `pinned_at IS NOT NULL`.
- **Expand / migrate / contract:**
  - **Expand (plan layer O1):** create the table. The apps dual-write the old JSON slots and call `touch`.
  - **Migrate:** on the first flag-on home load, each app posts its slot once to `import`, using `ON CONFLICT DO NOTHING`, and marks `office_home_migrated` in its KV.
  - **Contract:** drop the slot writes, the slot reads and the `recent_documents`/`recent_files` declarations. This runs one stable host bundle after `studio_v2_office` reaches 100% (plan, contract phase), so the previous bundle still reads its slots.
- **Writes:**
  - `touch` upserts (`ON CONFLICT (owner_id, app, path) DO UPDATE`, bumping `revision` and clearing `removed_at`, so reopening a removed file brings it back) and, in the same transaction, deletes removed rows whose `removed_at` is older than 30 s (never a row still inside its 5 s Undo window) and then the oldest unpinned rows beyond 500 per (owner, app).
  - `pin` and `remove` are single `UPDATE`s with `WHERE revision = :base AND removed_at IS NULL`; zero rows updated maps to `conflict` or `not_found` after one read. A repeated `remove` never refreshes the tombstone.
  - `restore` (the Undo for remove-from-Recent) is one `UPDATE … SET removed_at = NULL, revision = revision + 1 WHERE id = :id AND revision = :base AND removed_at IS NOT NULL`. It keeps `opened_at` and `pinned`, so the item returns to its previous position and pinned state; it is not a reopen. Zero rows updated maps to `conflict` (changed elsewhere, shown as "Couldn't undo · Changed elsewhere"). The 30 s retention guarantees the row still exists while Undo is shown.
  - `import` is one `INSERT … ON CONFLICT DO NOTHING` of at most 100 rows. The app marks `office_home_migrated` only after it succeeds; two windows importing at once insert each row once.
- **Owner id.** HTTP and bridge requests take the owner from the request-principal helpers. Agent tools call the document service in process with no principal; their `touch` uses the VPS owner (`officeFenceOwnerIds()[0]`, `office/routes.ts:52-58`). With no owner id, the agent `touch` is skipped and logged; the edit still succeeds.
- **Agent writes:** a successful `/api/office` propose/accept/reject on a path calls `touch(edited: true, by: agent)` after the engine write, outside the path lock. A failure is logged and never fails the edit.
- **Events.** `office.home.changed` is published on WS-2's ordered event stream only after the write commits. WS-10 adds no subscriber registry of its own; caps, stale-subscriber sweeps and shutdown drains belong to that stream.
- **Reconciliation on read:** `list` checks each returned path with an async `stat` (`fs/promises`, at most 8 in parallel, inside the 10 s list deadline) and returns `state: "missing"` for gone files. The state is computed per response and never written, so `list` stays read-only. WS-9's `files.moved` event rewrites the path through the repository when available.
- **Mail and Calendar add no gateway tables.** They keep owner-scoped app tables declared in `matrix.json`: `mail_threads`, `mail_folders`, `mail_snoozes`, the voice profile table, `calendar_preferences`, `calendar_proposals`. Message bodies are never persisted; only bounded summaries and reply metadata are.

**Routes.** The Owner REST routes, used by `@matrix-os/client`, the CLI and Studio, are all `POST` with JSON:
- `/api/office/home/list`
- `/api/office/home/touch`
- `/api/office/home/pin`
- `/api/office/home/remove`
- `/api/office/home/restore`
- `/api/office/home/import`
- `/api/office/document/thumbnail`
- `/api/office/sheet/thumbnail`

These are generated into WS-2's OpenAPI.

The apps use the bridge route `POST /api/bridge/office` with `{ app, input: { kind: "home.list" | "home.touch" | "home.pin" | "home.remove" | "home.restore" | "home.import" | "thumbnail" } }`. It is a discriminated union, mirroring `/api/bridge/files`, and the apps reach it through a typed `MatrixOS.officeHome` API (same shape on both hosts), never raw `gatewayFetch`:
- **Web** (`shell`): a new `shell/src/lib/os-bridge-office.ts` like `os-bridge-files.ts`; one entry in `EXACT_BRIDGE_PATHS` (`shell/src/components/app-viewer-bridge-policy.ts:5`); the timeout, request preparation (the shell binds `app`) and reply reader in `shell/src/components/app-capability-request.ts:26-71`; and the request size limit in the relay (`shell/src/lib/os-bridge.ts:275`).
- **Electron**: the native `gatewayFetch` allowlist (`desktop/src/shared/native-app-gateway.ts:56`) is deliberately narrow, so office home gets its own IPC channel `APP_OFFICE_HOME_CHANNEL`, built like `APP_FILES_CHANNEL`: a shared client in `@matrix-os/contracts/office-home`, a renderer half in a new `desktop/src/shared/native-app-office-home.ts`, and a main-process handler in a new `desktop/src/main/embeds/native-app-office-home.ts` that binds the app identity and posts to the gateway (pattern: `desktop/src/main/embeds/native-app-files.ts`), plus one preload line.
- A contract test drives one real request through each host adapter into the real gateway route.

**SDK** (in WS-2's `@matrix-os/client`, generated from the contract):
- `client.office.home.list`, `.touch`, `.pin`, `.remove`, `.restore`, `.import`;
- `client.office.thumbnail`;
- event `office.home.changed` on the ordered event stream.

**Integration actions** (merged in `office-actions.ts`; every write is listed in `MANAGED_WRITE_ACTIONS`, `packages/kernel/src/hooks.ts:218`; never `destructive`):
- Gmail: `list_threads_query`, `get_thread`, `get_label`, `list_drafts` (read); `create_html_draft`, `create_reply_draft`, `update_draft`, `delete_draft`, `send_draft`, `batch_modify` (write).
- Native Gmail R1 uses the closed `packages/gateway/src/google-data/runtime/collection-action-kinds.ts` map from [#4209](https://github.com/HamedMP/matrix-os/pull/4209). `list_threads_query`, `get_label` and `list_drafts` require `gmail-metadata`, `gmail-content` and `google-derived-context`. `get_thread` requires the same kinds plus `gmail-attachments`, including when the client asks for a summary. Admission and dispatch check the reviewed profile and current consent before access. The existing native suite covers text-only listing and full-thread admission with and without attachment consent. [Listing test](https://github.com/HamedMP/matrix-os/blob/43d3de56c3c470bbded2afd51ee7dcabcbdd40af/tests/gateway/app-capabilities/gmail-app-admission.test.ts#L181-L200) · [Full-thread tests](https://github.com/HamedMP/matrix-os/blob/43d3de56c3c470bbded2afd51ee7dcabcbdd40af/tests/gateway/app-capabilities/gmail-app-admission.test.ts#L220-L241)
- Outlook mail and calendar: the PoC set (`microsoft_outlook/*`, `microsoft_outlook_calendar/{create_event_with_attendees,update_event,delete_event,respond_event}`), executed through ENG-604's Graph executor.

**CLI** (WS-2 parity):
- `matrix office recent [--app docs|sheets] [--source …]`
- `matrix office pin|unpin <path>`
- `matrix office open <path>`

## 6. Security architecture

| Route | Principal | Extra checks | Limits |
|---|---|---|---|
| `/api/office/home/*`, `/api/office/*/thumbnail` | owner, via the request-principal helpers (`packages/gateway/src/request-principal.ts`, owner checked against `officeFenceOwnerIds()` as `app-files/routes.ts:78-84` does); members and peers get 403. WS-2 scoped tokens need `office:read` (list, thumbnail) or `office:write` (touch, pin, remove, restore, import) | validate home containment and reject protected paths for metadata, including a missing target. Use `resolveExistingFileApiPath` only when reading file contents | `bodyLimit` 64 KiB (import: 128 KiB), errors via `onError` → `too_large`; Zod strict |
| `POST /api/office/home/drive/open` | owner with current Drive access for the listed source account, or an owner token with `office:read` | validate bounded opaque Drive reference and file type against the current account binding. Read only through the provider integration | 1 KiB request body. Bound download to the editor file budget and provider timeout. Return an unsaved document until the owner saves a local copy. |
| `POST /api/bridge/office` | owner session plus the app identity bound by the shell | app ∈ {docs, sheets}, `listingTrust: first_party`, manifest `files` permission (same admission as `app-files/routes.ts:73-89`) | as above; per-app in-flight budget 4 |
| existing `/api/office/*` and `/api/bridge/files` | unchanged | unchanged | unchanged |
| integration actions | the bridge capability path (`/api/bridge/capabilities`) | writes need approval when called by an agent; in-app sends need an explicit click | reply caps in `app-capabilities.ts` |
| W1 Mail draft attachment upload, gateway and internal platform handler | gateway: owner session plus active Mail installation; platform: verified runtime identity bound to that owner and installation | validate draft, reference IDs and size before staging; the provider executor checks the same binding and expiry | streaming body limit and aggregate 10 MiB per draft; bounded expiring staging, generic errors |

Rules:
- All inputs are parsed by Zod at the boundary, including cursors (an opaque base64 keyset of `(last_opened_at, id)`, decoded and re-validated on every call).
- Errors map through one function to `invalid_request | forbidden | not_found | conflict | too_large | unavailable | internal`, with a generic message. Provider names, Postgres errors and paths are logged server-side only.
- Mail HTML keeps the PoC allowlist sanitiser: no scripts, forms or remote loads by default; local-network images refused; inline data capped.
- Thumbnails carry no text.
- `AskAboutContext` is wrapped as external content.
- The apps keep the sandbox contract: no direct `fetch`, no `localStorage`.
- Gmail and Outlook calls go through the platform-owned connection; there are no provider secrets on the VPS.
- **Third-party data flow.** Mail bodies, selections and document text go to the model only through the app AI bridge (Matrix AI or the owner's own provider, per their route) and only when the owner runs the Assistant, Ask about this or Ask a rabbit. Gmail and Graph receive only the actions listed in §5. Thumbnails and home rows never leave the VPS. PostHog events (§10a) carry counts and enums, never names, paths, subjects or text.
- **Request budgets.** The bridge route admits at most 4 in-flight requests per app (the `/api/bridge/files` budget pattern) and answers `unavailable` beyond that; the home REST routes share the gateway's per-owner rate limit.

## 7. Integration wiring

**Startup.** `createGatewayOfficeDocuments` (`server.ts:863`) gains the `officeHome` repository. It is built after the owner Postgres is ready, migrated before routes mount, and closed in the existing shutdown block (`:1898`). The bridge route mounts beside `/api/bridge/files`.

**Flags.** `studio_v2 && studio_v2_office` are resolved in the shell and in the Electron renderer (WS-2 `client.flags.get`, spec 2773 F2), then passed into the bridge as `MatrixOS.features` (WS-2 contract). Server kill switch: `MATRIX_OFFICE_HOME=0` makes the home routes answer `unavailable`; the apps then fall back to REF.2/REF.4.

**Launcher gating for Mail.** The manifest schema has only `hidden` today (`packages/gateway/src/app-runtime/manifest-schema.ts:55`); spec 2787 D-16 (A4) adds `availability: { flag }`. WS-10 requests `availability: { flag }` from WS-9 (launcher owner, D-16) through a WS-2 contract PR. Until it lands, `home/apps/mail/matrix.json` ships with `hidden: true`, and flag-on testers open Mail from ⌘K or the Office homes; plan layer R2 does not wait for it.

**Consumed:**
- **WS-2:** `@matrix-os/client` generation, OpenAPI, the `MatrixOS.features` bridge snapshot, the contract PR for `ask-about.ts`, the CLI commands.
- **WS-3:** `@matrix-os/brand` tokens bridged as `--matrix-*`; the Studio app tab host; `registerStudioCommand` for ⌘K (spec 2781).
- **WS-6:** `client.rabbits.*` and `resolveMascotAsset` (spec 2784). "The default rabbit" is not defined in 2784; WS-10 requests a `default` marker, and until then shows "the rabbit" with the Matrix mascot.
- **WS-7:** `brain.ask({ query, scope, citations: true })` for Research (X-2).
- **WS-9:** per-file version history (git, spec 2787 F-6) as `files.versions.list/read`, `files.trash.list({ ext })`, the `files.moved` event, and launcher gating (above). 2787 accepts all four by name (2787 Integration wiring: F-6 in B2, F-17 in B3, D-16 in A4).
- **WS-11:** `sharing.sharedWithMe({ kinds: ["docx","xlsx"] })` and `sharing.openDialog({ ref })` (a file ref for the document's path), both produced in WS-11 B1 (open question 31, accepted 2026-12-08); Shared with me and Share stay hidden until B1 merges. `org.drive.list` and `team.freeBusy` are not produced in v1, so the Org entry, the Org drive source chip and the team free-busy row are hidden in v1.
- **WS-14:** `openMatrixAgent({ context?: AgentContextRef[], prefill?: string })` (spec 2791 OV-7).
- **WS-15:** the Settings → Integrations deep link `settings://integrations?connect=<service>`.
- **WS-16:** Gmail connection health (ENG-637); co-review of `gmail-compose.ts`/`gmail-mime.ts`.
- **ENG-604 stack #3797–#3801:** the Graph executor.

**Produced:**
- `@matrix-os/contracts/office-home`;
- `AskAboutContextSchema`;
- the REST routes and the `office.home.changed` event;
- the Gmail/Outlook office actions;
- `client.office.*` (generated);
- the mail and calendar agent tools (already registered through `integrations-mcp`/kernel IPC);
- for WS-7 (spec 2785 A-3 and its consumes table): `calendar.createEvent` (creates only after the owner confirms) and `mail.open(ref)` (opens Mail at a thread), both as SDK operations and Studio deep links.

**Electron Desktop.** The apps run in the native app runtime. Files go through `APP_FILES_CHANNEL` (`desktop/src/shared/native-app-files.ts`), integrations and AI through `APP_CAPABILITY_CHANNEL` (`packages/contracts/src/app-capabilities.ts:3`), and office home through the new `APP_OFFICE_HOME_CHANNEL` (§5). Nothing is added to the native `gatewayFetch` allowlist.

## 8. Failure modes

- **Timeouts.**
  - home list 10 s; thumbnail 5 s (an `OfficeDeadline`);
  - provider actions 10 s each inside the 35 s bridge cap (`APP_CAPABILITY_TIMEOUT_MS`);
  - Assistant 60 s;
  - every `fetch` has `AbortSignal.timeout`.
- **Concurrency.**
  - Saves carry `ifVersion`; a conflict keeps the local document and offers Reload / Save as.
  - Pins are revision-checked.
  - Two windows of one app reconcile through `office.home.changed`.
- **Crash recovery.**
  - The engine pool restarts its workers (2 workers, 16 queued, 1024 MB heap; `engine-pool.ts:56-63`).
  - Unsaved document state stays in the session until the leave guard resolves.
  - Mail drafts are saved to the provider; up to 5 drafts can be open and 10 closed-unsaved (PoC `store-drafts.ts:31-33`).
- **Offline and reconnect.** Lists keep their cached data, marked stale, and refresh resumes from the provider's history cursor (Gmail `list_history`, Calendar sync tokens). Writes queued while offline are not supported: they fail visibly with Retry, and nothing is silently queued.
- **Mail triage buckets** are deterministic:
  - needs reply = the last message is from someone else, to me, unanswered, and not a newsletter;
  - waiting on = the last message is mine, older than 24 h, with no reply;
  - newsletters = `List-Unsubscribe` header or the provider's category;
  - receipts = the provider's purchase category, or a sender allowlist.

  The counts are computed only over synced pages, and the home says "Based on the last N conversations".
- **Partial failure.** Bulk drafts fail per row. Free-busy fails per account. The Recent grid marks entries `missing` per item.

## 9. Resource management

| Resource | Cap / eviction |
|---|---|
| `office_home_items` | 500 rows per (owner, app); oldest unpinned evicted in the `touch` transaction |
| Gateway thumbnail cache | LRU of 256 entries keyed (path, version), TTL 1 h, cleared on shutdown |
| App prefetch cache | 2 entries, 20 MiB |
| Mail (PoC constants) | threads in memory 2000; views 24; cached threads/folders 500; snoozes 1000; quoted text 16k; query 512 chars / 32 terms |
| Calendar | 120 cache entries × 2500 events; 50 proposals |
| Ask context | 4k selection + 16k surrounding; prompt ≤ 32k (the `ai.generate` limit) |
| Engine | 10 MiB files; budgets and caps per `packages/contracts/src/office-documents.ts:38-61`; 2 workers, 16 queued, 1024 MB heap (`packages/gateway/src/office/engine-pool.ts:56-63`) |
| Bridge office route | 4 in flight per app; replies ≤ 256 KiB (50 items + thumbnails) |
| Ask inline card history | the last 20 exchanges per open document, dropped on close |
| Listeners | at most 32 `onFeaturesChange`/`onChange` listeners per app |

No temp files are created. Compare and thumbnails work in memory under the engine budgets.

## 10. Performance budgets (each a CI test; a regression fails the PR)

| Budget | Target | Measured by |
|---|---|---|
| Home interactive (warm cache) | < 100 ms from app mount to `office:home:interactive` mark | Playwright `tests/e2e/office/home-perf.e2e.test.ts`, Web Desktop + Electron, median of 5 |
| Home list API | p95 < 150 ms for 50 items | `tests/gateway/office/home-list.perf.test.ts` on test Postgres, 500 rows seeded |
| Thumbnail (cached / cold, 2 MiB docx) | < 20 ms / < 800 ms | `tests/gateway/office/thumbnail.perf.test.ts` |
| Typing in Docs/Sheets | input-to-paint < 50 ms | Playwright Event Timing, existing fixtures |
| Mail list scroll, 10k conversations | 60 fps (no frame > 16.7 ms over 3 s) | `tests/e2e/office/mail-scroll.e2e.test.ts` with a trace |
| View switch (Calendar Today/Week/Month; Docs panel tabs) | < 100 ms warm | Playwright marks |
| Layout shift on homes | CLS = 0 after first paint | Playwright `layout-shift` observer |
| Skeleton never flashes | no skeleton node in the DOM when data arrives < 150 ms | Playwright with a gateway delay fixture at 100 ms and 400 ms |

CI wiring: the Vitest perf tests run in the required unit lane on the test Postgres (`tests/helpers/postgres-socket.ts`). The Playwright budgets run through `vitest.e2e.config.ts`; the Electron ones need an `xvfb-run` step in `.github/workflows/ci.yml` (the existing `tests/e2e/desktop/*` pattern), added by WS-10 as one additive step. Timing tests report the median of 5 runs and fail on the median only, so one slow runner sample does not flake the PR.

## 10a. Observability and zero-bug policy

- PostHog events (enums and counts only, §6): `office_home_viewed{app, source_count}`, `office_continue_resumed{app}`, `office_ask_about_used{app, surface: inline|panel}`, `office_compare_applied`, `mail_triage_undone`, `mail_send_confirmed{had_agent_text}`, `calendar_proposal_decided{action}`. Errors go to error tracking with the mapped code, never the raw message.
- An SLO dashboard for WS-10: home list p95, thumbnail p95, bridge error rate per code, mail send failure rate, proposal add failure rate.
- Zero-bug policy (quality bar §4): a high bug in WS-10 blocks new WS-10 layers until it is fixed; bugs found in the dev build are fixed in 2 days (high) or 7 days (low), or closed won't-fix with a reason.

## 11. Surface matrix

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
|---|---|---|---|---|---|
| Web Canvas | pass required | pass required | pass required | e2e on Web Desktop runner + Canvas smoke | required |
| Web Desktop | pass required | pass required | pass required | full journey suite | required |
| Electron Desktop | pass required | pass required | pass required | full journey suite (Electron Playwright) | required |
| Web Mobile | N/A | N/A | N/A | N/A | N/A |
| Native Mobile | N/A | N/A | N/A | N/A | N/A |

Parity exception (needs Hamed's sign-off, Q3): sections 72/73 have no mobile frames, and 2710 shipped these apps as "not offered on mobile". Mobile Mail and Calendar would be WS-17 scope. The program decision "everything in Figma, including full mobile" does not cover them, because no mobile frame exists. Check while N/A: a Web Mobile e2e asserts that turning `studio_v2_office` on changes nothing on Web Mobile (no Mail in the launcher, no new home).

Web Canvas and Web Desktop render the same sandboxed apps; the only difference is the window host, so Canvas runs a smoke subset (open each app, home renders, one Ask) instead of the full suite.

Other recorded exceptions:
- **Client SDK boundary.** The quality bar says renderers talk only to `@matrix-os/client`. Sandboxed default apps cannot import it (`origin: null`, no direct fetch); they use the typed `MatrixOS.officeHome` bridge, whose types come from the same `@matrix-os/contracts/office-home` schemas. Studio, the CLI and other renderers use `client.office.*`.
- **Component library.** See Q6.

## 12. Acceptance: journey e2e tests (`tests/e2e/office/`, Web Desktop + Electron)

| Test | Frames |
|---|---|
| `docs-home-continue.e2e` — the home lists pinned and recent items with thumbnails; Resume opens at the anchor; edit; save | H.1, O.3 |
| `docs-review.e2e` — an agent proposal arrives as a tracked change; filters; accept one, reject one; Accept all with hitstop | O.4 |
| `docs-compare.e2e` — pick an earlier version (and the sibling fallback); the redline and summary are correct; apply as tracked changes | O.5 |
| `docs-ask-about.e2e` — select a sentence, chip, panel answer cites the anchor; the inline card answers and "Continue in Assistant" carries the context | 38.6, O.3 |
| `sheets-home-ask.e2e` — home, open model.xlsx, ask about B3 (value, formula, precedents in the context) | H.2, O.1, O.2 |
| `office-empty-states.e2e` — a fresh owner sees all four H.5 states, each with a working primary action | H.5 |
| `mail-connect-triage.e2e` — no account (REF.6) → fixture Gmail → home buckets → inbox → archive → undo | REF.6, H.3, M.1 |
| `mail-redline-send.e2e` — an agent draft as insertions; accept; Send needs a click and the confirm; fixture records exactly one send | M.2 |
| `mail-ask-about.e2e` — ask about a sentence in the inline card (38.6) and in the panel (M.3) | M.3, 38.6 |
| `calendar-home-approve.e2e` — Today, approve a proposal (invite after confirm), the dashed event becomes solid in the week view; an expired proposal can't be added | H.4, C.2, C.1 |
| `office-dark.e2e` — screenshots of H.1d–H.4d against Figma exports within the visual threshold | H.1d, H.2d, H.3d, H.4d |
| `office-kill-switch.e2e` — flag off → REF.2/REF.4 start screens, Mail hidden; flag on mid-session → home without losing the open document; `MATRIX_OFFICE_HOME=0` → shipped start screens with the flag on | REF.2, REF.4 |
| `office-canvas-smoke.e2e` (Web Canvas) — open each app, the home renders, one Ask about this | H.1–H.4, 38.6 |
| `office-mobile-unchanged.e2e` (Web Mobile) — flag on changes nothing on mobile | — |

Provider fixtures replay recorded, scrubbed Gmail, Calendar and Graph responses at the provider HTTP boundary, so the real gateway action, the real bridge and the real app run; only the provider is fake. No live accounts in CI. Each journey names its durable outcome (persisted row, provider request recorded exactly once, file bytes unchanged) per `docs/dev/testing-effectiveness.md`. A recorded live check on a preview VPS with a real Gmail test account runs once per wave.

## 13. Dead code removed

Verified with `rg` against `main` and the PoC branch:
- `home/apps/_shared/office-ui/TreeView.tsx` (157 lines), its `index.ts:17` export and its `README.md:33` row: no consumer on `main` or the PoC (re-checked 2026-12-07).
- Unused public exports, made module-private: `ToastHost`/`ToastHostProps` (`Toast.tsx:84-90`, exported at `index.ts:21`; only `ToastProvider` renders it) and `readAiAccess` (`ai-access.ts:28`, exported at `index.ts:110`; only `useAiAccess` at `:49` calls it). The code stays; only the surface shrinks.

Removed in the contract phase, after the flag reaches 100% for one stable host bundle:
- `OfficeStartScreen.tsx`, `RecentFileList.tsx`, `start.css`, the start-only parts of `start-model.ts`;
- `docs/src/ui/StartScreen.tsx`, `sheets/src/ui/StartScreen.tsx`;
- `docs/src/session/recent-files.ts`, `sheets/src/session/recents.ts`;
- the `recent_documents`/`recent_files` table declarations.

Candidates, for Hamed:
- `home/system/icons/mail.svg` (only in `home/.template-manifest.json:348`, superseded by `v3-mail.png`);
- the `office-mail-suite-poc` branch and the `../matrix-os-office-suite` worktree, once the Mail stacks merge (deleting branches and worktrees this workstream did not create needs Hamed).

## 14. Risks and open questions for Hamed

1. **Slides (38.5).** There is no `.pptx` engine; it is XL (feasibility-claude A17). Recommendation: defer to a post-launch spec, and mark the frame "later" as 38.10 is. Alternative: a fourth stack in Wave 3 that builds a minimal pptx model.
2. **Research (38.7).** Recommendation: WS-7 owns retrieval (`brain.ask`), and WS-10 only adds the Docs Assistant mode. Confirm.
3. **Mobile.** Confirm N/A for Web Mobile and Native Mobile (no frames).
4. **Ticket links.**
   - ENG-334 is the mail *archive and Edition* app, not this Mail app. The Mail origin is ENG-542 (Done) and the spec-2710 follow-on.
   - ENG-620 (Whiteboard) has no frame in 72/73.

   Proposal: link ENG-542, ENG-604 and ENG-667 to ENG-766, and keep ENG-334 and ENG-620 separate.
5. **Gmail restricted scopes.** The compose and modify scopes need Google verification (ENG-638) before Mail can serve more than 100 users. Until then Mail stays behind `studio_v2_office` for testers. Also confirm WS-16 owns review of `gmail-compose.ts`/`gmail-mime.ts`.
6. **Component library exception.** The sandboxed default apps cannot import `packages/ui`, so the homes are built in `_shared/office-ui` on the same brand tokens. Accept this, or mirror `packages/ui` primitives into `_shared` the way the engine mirror works.
7. **Wave.** The mail-read stack (plan Stack 2, R1–R6) depends only on WS-16 Gmail health (Wave 2). Pull it into Wave 2 to de-risk Wave 3?
8. **Org and Org drive** depend on WS-11 org storage. If WS-11 doesn't ship org drives in v1, those entries stay hidden.
9. **WS-11 interfaces.** Spec 2789 does not define `sharing.sharedWithMe`, `org.drive.list`, `sharing.openDialog` or `team.freeBusy`. Should WS-11 add them (recommended, one contract PR), or should Office ship v1 without Shared with me, Org, Share and the team free-busy row (H.1, H.2, H.4 then differ from Figma)?
10. **Ask shortcut.** `Mod+Shift+A` collides with Chrome's tab search on Web. Keep it (Electron is the reference) and accept a Web fallback, or pick one Studio-wide binding with WS-14 for both the in-app chip and the overlay?
11. **Mail launcher gating.** Until WS-9 adds manifest flag gating, Mail ships `hidden: true` and testers open it from ⌘K or the homes. Accept, or make WS-9's `availability.flag` a blocker for plan layer R2?


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Renamed (consumed):** `file.moved` → `files.moved`; flags through WS-2 `client.flags.get` and the `MatrixOS.features` snapshot (added to 2773 A2); WS-9 produces `files.versions.list|read`, `files.trash.list({ ext })` and manifest `availability: { flag }` by name (2787 Integration wiring), so R2 can use `availability` once WS-9 A4 lands.
- **Now produced by others:** `rabbits.list({ default: true })` (2784 A1).
- **WS-11 asks (Q9):** moved to Hamed (open question 31). Recommendation: WS-11 adds `sharing.sharedWithMe` and `sharing.openDialog` in B1; `org.drive.list` and `team.freeBusy` stay hidden in v1.
- **Mobile mail SDK:** WS-17 asks for read and send-draft calls; whether WS-10 exposes `client.office.mail.*` depends on open question 3.
- **Moved to Hamed:** Q1 Slides, Q3 mobile, Q5 Gmail verification, Q6 component library exception (recommended: accept `_shared/office-ui`), Q7 Wave 2 pull (recommended: no), Q10 shortcut, the PoC branch deletion.
