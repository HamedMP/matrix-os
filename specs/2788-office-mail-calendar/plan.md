# 2788 plan: Office, Mail and Calendar on the Studio v2 design (WS-10)

Ticket: ENG-766. Every PR in every stack links ENG-766, the spec `specs/2788-office-mail-calendar/spec.md`, and its native stack. Agents never merge.

Each layer runs in this order:
1. failing tests, written from the spec requirement (not from the port's current output), each naming the fault it detects; for ported PoC code, show each ported test failing against a fault injected into the ported module before the layer opens (`docs/dev/testing-effectiveness.md`);
2. implementation;
2a. size check: `git diff --stat origin/main...HEAD` stays within 50 files and 3,000 additions (tests count). The sizes below are `wc -l` of the PoC sources; a layer that measures over the limit splits before it opens, never after review starts;
3. `bun run typecheck`, `bun run check:patterns`, `bun run test`, and react-doctor on `home/apps/<app>` (temp-copy method for root-toolchain apps);
4. `bun run build:shell:production` when shell or bridge files change;
5. a Figma frame comparison against the node ids listed for the layer;
6. live evidence per surface (screenshots and a short recording each): a preview VPS for Web Desktop and Web Canvas, Electron Desktop on the Mac, and the Web Mobile "unchanged" check; shared in Slack #tech;
7. Greptile 5/5 on the current head;
8. Hamed approves the merge (program swarm protocol). Stacks are GitHub native stacks (`gh stack`), at most 6 layers each.

Every layer works behind `studio_v2 && studio_v2_office`. With the flag off, the shipped behaviour is unchanged.

Test boundaries used throughout:
- Repository, migration, revision and eviction tests run on real PostgreSQL (`tests/helpers/postgres-socket.ts`) with two independent connections where a race is claimed, never PGlite or a fake DB.
- Route tests drive the real Hono route with the real request-principal helpers.
- Bridge tests drive the real shell adapter and the real Electron main handler into the real gateway route (producer output → real consumer).
- Provider tests fake only the Gmail/Graph HTTP boundary.
- App UI tests render the real component with the real store; a mocked gateway makes them renderer tests only, and the journey e2e (spec §12) is what qualifies a requirement.

## Ownership

**Owned exclusively by WS-10:**
- `home/apps/docs/**`, `home/apps/sheets/**`, `home/apps/calendar/**`, and the new `home/apps/mail/**`
- `home/apps/_shared/office-ui/**`, `home/apps/_shared/office-accounts/**`, `home/apps/_shared/ensure-office-engine.mjs`, and the generated `home/apps/_shared/office-engine/` (git-ignored)
- `packages/office/**`
- `packages/gateway/src/office/**`, including the new `office/home/**`
- `packages/gateway/src/integrations/office-actions.ts`, `google-calendar-scheduling.ts`, and these new files:
  - `gmail-compose.ts` and `gmail-mime.ts` (WS-16 co-reviews both)
  - `microsoft-mail-reads.ts`, `microsoft-mail-writes.ts`, `microsoft-mail-shared.ts`
  - `microsoft-calendar-scheduling.ts`
- `packages/contracts/src/office-documents.ts`, `office-open-with.ts`, and the new `office-home.ts`
- `home/system/icons/v3-{docs,sheets,mail,calendar}.png`
- new bridge adapters: `shell/src/lib/os-bridge-office.ts`, `desktop/src/shared/native-app-office-home.ts`, `desktop/src/main/embeds/native-app-office-home.ts`
- tests: `tests/default-apps/{docs,sheets,mail,calendar,office-ui,office-accounts}/**`, `tests/office/**`, `tests/gateway/office/**`, `tests/integrations/{office-actions-wiring,gmail-compose,gmail-mime,microsoft-mail-*,microsoft-calendar-*}.test.ts`, `tests/contracts/{office-home,ask-about}.test.ts`, `tests/desktop/native-app-office-home.test.ts`, `tests/shell/os-bridge-office.test.ts`, and the new `tests/e2e/office/**`

**Shared files, touched only additively (one line per mount or registration):**
- `packages/contracts/package.json`: one subpath export.
- `packages/gateway/src/server.ts`: the bridge route mount next to `/api/bridge/files`.
- `packages/kernel/src/hooks.ts` `MANAGED_WRITE_ACTIONS` (`:218`): one explicit line per new write action, as the Google Calendar writes have today (`:291`). `tests/integrations/office-actions-wiring.test.ts` and `tests/kernel/integration-approval-hook.test.ts` pin the exact sets.
- `shell/src/components/app-viewer-bridge-policy.ts` (one `EXACT_BRIDGE_PATHS` entry), `shell/src/components/app-capability-request.ts` (timeout, request preparation, reply reader for the office path), `shell/src/lib/os-bridge.ts` (size limit at `:275`, and the `officeHome` mount).
- `desktop/src/preload/index.ts` (one `officeHome` line) and the main-process embed registration that wires `native-app-files.ts` today (one handler line). The native `gatewayFetch` allowlist (`desktop/src/shared/native-app-gateway.ts`) is not touched.
- `.github/workflows/ci.yml`: one `xvfb-run` step for `tests/e2e/office/*electron*` (the `tests/e2e/desktop/*` pattern).
- `packages/gateway/src/app-runtime/manifest-schema.ts`: nothing from WS-10; `availability.flag` is requested from WS-9 (spec §7). Mail uses the existing `hidden: true` meanwhile.
- `home/apps/_shared/matrix-os.d.ts`: additive typings.
- `home/.template-manifest.json`: regenerated.
- `packages/contracts/src/ask-about.ts`: authored by WS-10, landed through a WS-2 contract PR the coordinator owns.

## Stack 1: `ws10-office-homes` (Docs and Sheets homes). Wave 3. 4 layers.

### O1 `feat(office): add the office home service and the Docs home Recent and Pinned`

**Files:**
- `packages/contracts/src/office-home.ts`
- `packages/gateway/src/office/home/{database,repository,cursor,service,routes,bridge-routes}.ts`
- `packages/gateway/src/office/gateway-wiring.ts`
- the shared lines in `server.ts`, `contracts/package.json`, the shell bridge files, the Electron preload and main registration, and `matrix-os.d.ts`
- the new bridge adapters `shell/src/lib/os-bridge-office.ts`, `desktop/src/shared/native-app-office-home.ts`, `desktop/src/main/embeds/native-app-office-home.ts`
- `home/apps/_shared/office-ui/home/{OfficeHome.tsx,HomeNav.tsx,PinnedList.tsx,RecentGrid.tsx,home-model.ts,office-home-client.ts,home.css}` and `home/apps/_shared/office-ui/index.ts`
- `home/apps/docs/src/ui/{DocsHome.tsx,StartScreen.tsx}` and `home/apps/docs/src/session/recent-files.ts` (dual-write plus one-time import)

**Tests written first:**
- `tests/contracts/office-home.test.ts`: limit above 50, a bad cell ref, and unknown keys are all rejected.
- `tests/gateway/office/home-repository.test.ts` (real Postgres):
  - `touch` is idempotent;
  - two connections pinning the same row with the same `baseRevision`: exactly one wins, the other gets `conflict`;
  - the 501st unpinned row evicts the oldest and keeps pinned rows;
  - `pin` with a stale `baseRevision` gives `conflict`;
  - remove a pinned item, then `touch` another file within 5 s, then `restore`: the removed row survived the touch's cleanup and comes back pinned at its previous position (same `opened_at`); a `restore` with a stale `baseRevision` gives `conflict`; a removed row older than 30 s is deleted by the next `touch`;
  - through the real restore route, the owner's `office:read` token receives 403 without changing the removed row. A token with `office:write` for that same owner can restore it;
  - keyset pages never repeat or skip;
  - `import` twice inserts once;
  - migrations apply once under concurrent boots.
- `tests/gateway/office/home-routes.test.ts` and `home-bridge-routes.test.ts`:
  - a non-owner gets 403;
  - an app that is not docs/sheets, or lacks the `files` permission, is forbidden;
  - an oversized body gives 413;
  - error bodies are generic;
  - `MATRIX_OFFICE_HOME=0` gives `unavailable`;
  - a fifth in-flight bridge request for one app gives `unavailable`;
  - a cursor that decodes to a bad keyset gives `invalid_request`.
- `tests/shell/os-bridge-office.test.ts` and `tests/desktop/native-app-office-home.test.ts`: a request from the real adapter reaches the real route with the app identity bound by the host, and an app cannot name another app.
- `tests/default-apps/docs/ui/docs-home.test.tsx`:
  - a `null` (undecided) flag renders the shipped `StartScreen`;
  - flag off renders the shipped `StartScreen`;
  - flipping the flag swaps views without losing an open document;
  - an unknown count shows no number;
  - import runs once.

**Acceptance:** H.1 Recent and Pinned render from real rows; pin and unpin are optimistic with revision reconcile; the empty Recent state is not shown as success.

**Size:** the largest layer of the stack. If it measures over the limit, the Electron channel and its tests move into a separate layer O1b directly above it (the stack becomes 5); on Electron the flag then stays off until O1b merges.

**Frames:** H.1 `3166:134394` (partial), REF.4 `3166:114473` (fallback).

**Dependencies:**
- WS-2 `MatrixOS.features` bridge snapshot, requested through the coordinator's WS-2 contract PR (WS-10 does not edit WS-2 files). Until it lands, `null` means off, so the layer ships inert in the dev build and is verified with the real home behind a test bridge that sets the flag.
- WS-2 client generation, for `client.office.home.*`.

### O2 `feat(office): add Continue with anchors, skeleton thumbnails and the dark Docs home`

**Files:**
- `packages/office/src/api/thumbnail.ts`
- `packages/gateway/src/office/home/{thumbnail,thumbnail-cache}.ts`
- `packages/gateway/src/office/service.ts` (the agent edit calls `touch(edited: true)` outside the lock)
- `home/apps/_shared/office-ui/home/{ContinueCard.tsx,SkeletonThumb.tsx,prefetch.ts}`
- `home/apps/docs/src/ui/use-docs-session.ts` (anchor on save and close)

**Tests written first:**
- `tests/office/api/thumbnail.test.ts`: a property test showing that no input text appears in the output, plus the line and grid bounds.
- `tests/gateway/office/thumbnail-cache.test.ts`: the LRU holds at most 256 entries, the TTL works, and shutdown clears it.
- `tests/gateway/office/thumbnail.perf.test.ts`: cached under 20 ms; cold 2 MiB under 800 ms.
- `tests/gateway/office/agent-touch.test.ts`: an agent proposal marks the row edited by the agent; a failed `touch` never fails the edit; `touch` runs after the path lock is released (asserted with the real `KeyedMutex`); with no owner id the touch is skipped and logged.
- `tests/default-apps/office-ui/prefetch.test.ts`: at most 2 entries and 20 MiB.
- `tests/default-apps/docs/ui/continue.test.tsx`: Resume opens at the paragraph anchor.

**Acceptance:** H.1 is complete; H.1d matches using tokens only (the hex-count test passes); a skeleton never flashes before 150 ms.

**Frames:** H.1 `3166:134394`, H.1d `3166:135358`.

**Dependencies:** none outside WS-10.

### O3 `feat(sheets): add the Sheets home and the Docs and Sheets empty states`

**Files:**
- `home/apps/sheets/src/ui/{SheetsHome.tsx,StartScreen.tsx}`
- `home/apps/sheets/src/session/{recents.ts,host.ts}` (cell anchor, dual-write, import)
- `home/apps/_shared/office-ui/home/{EmptyHome.tsx,TemplateStrip.tsx}`
- `home/apps/docs/src/ui/DocsHome.tsx` (empty state)
- `tests/e2e/office/office-dark.e2e.test.ts` (H.1d and H.2d)

**Tests written first:**
- `tests/default-apps/sheets/ui/sheets-home.test.tsx`: the cell anchor, the import, and the flag-off fallback.
- `tests/default-apps/office-ui/empty-home.test.tsx`: each H.5 state has one primary action and "ask a rabbit".
- the dark e2e screenshots.

**Acceptance:** H.2, H.2d, and the Docs and Sheets cards of H.5.

**Frames:** H.2 `3166:134864`, H.2d `3166:135629`, H.5 `3166:136426`, REF.2 `3166:114455`.

**Dependencies:** none.

### O4 `feat(office): add home sources, Shared with me, Org, Trash and Ask a rabbit`

**Files:**
- `packages/gateway/src/office/home/sources.ts`: Drive lists DOCX/XLSX via `google_drive/list_files` and returns opaque remote references without a local path or thumbnail requirement. An owner-authorized open resolves the current Drive account binding and fetches bytes through the provider as an unsaved document. Shared and Org go through the WS-11 service. Local Trash goes through WS-9.
- `home/apps/_shared/office-ui/home/{SourceChips.tsx,AskRabbitBox.tsx}`
- `home/apps/docs/src/ui/agent/start-from-prompt.ts`
- `home/apps/sheets/src/agent/start-from-prompt.ts`

**Tests written first:**
- `tests/gateway/office/home-sources.test.ts`:
  - a missing WS-11 gives `counts.shared = null`, and the nav entry is hidden;
  - Drive not connected gives the "Connect Drive" chip;
  - a listed Drive document with no local copy opens from the real gateway and provider fixture. No local file exists before the user saves. Revoked or mismatched Drive access returns a generic refusal and fetches no file.
  - provider timeout is 10 s.
- `tests/default-apps/office-ui/ask-rabbit.test.tsx`:
  - the result is an unsaved document with proposed changes and nothing is saved;
  - a 60 s timeout shows Retry;
  - with no AI, the AI-access prompt shows.

- e2e: `tests/e2e/office/{office-kill-switch,office-empty-states,docs-home-continue}.e2e.test.ts` (moved here from the old O6, because they need the homes).

**Acceptance:** the H.1 and H.2 nav, source chips and Ask a rabbit work end to end; the kill switch and empty-state journeys pass on Web Desktop and Electron.

**Frames:** H.1 `3166:134394`, H.2 `3166:134864`, H.5 `3166:136426`, REF.2 `3166:114455`, REF.4 `3166:114473`.

**Dependencies:**
- WS-11 `sharing.sharedWithMe` (B1). `org.drive.list` is not produced in v1 (Q31), so Org and the Org drive chip stay hidden.
- WS-9 `files.trash.list`
- WS-6 `rabbits.list({ default: true })`

Each degrades to hidden or the default rabbit when absent.

## Mail: three stacks, plus Outlook in Stack 7

The source of every layer is the `office-mail-suite-poc` branch. Code is ported, not rewritten, and each port is re-reviewed against the repo patterns. The port is about 15k source lines plus about 9k mail test lines, so it needs at least 9 PRs at 3,000 additions; the PoC sizes per layer are given below. MA1 of the earlier draft (43 files, about 6,000 source lines) is split into R1–R3.

Each layer is a working slice behind the flag. With `hidden: true` in the manifest (spec §7) until WS-9's launcher gating exists, flag-on testers open Mail from ⌘K or the Office homes.

## Stack 2: `ws10-mail-read` (read Gmail). Wave 3; Q7 asks about Wave 2. 6 layers.

### R1 `feat(mail): add Gmail thread read actions for agents and apps`

A working slice on its own: Chat agents and the bridge can list and read threads through the new actions.

**Files (PoC ~1,700 lines):**
- `packages/gateway/src/integrations/gmail-compose.ts`, read actions only: `list_threads_query`, `get_thread`, `get_label`, `list_drafts`
- `packages/gateway/src/integrations/office-actions.ts` and `packages/gateway/src/google-data/runtime/collection-action-kinds.ts`. Reuse the closed native Gmail action map from [#4209](https://github.com/HamedMP/matrix-os/pull/4209). `list_threads_query`, `get_label` and `list_drafts` require `gmail-metadata`, `gmail-content` and `google-derived-context`. All `get_thread` calls also require `gmail-attachments` because the default full payload can contain inline attachment data. The host and receiver check the reviewed profile and current consent. Unknown names fail closed.
- `home/apps/_shared/office-accounts/types/mail.ts`
- `home/apps/_shared/office-accounts/mail/{bridge,addresses,text,support,gmail-normalize,gmail-provider,provider-options,index}.ts`
- `home/apps/_shared/office-accounts/accounts.ts` (new; it does not exist on `main`)

**Tests written first:**
- `tests/integrations/gmail-compose.test.ts`: reads only; replies are bounded by `appIntegrationReplyBytes`; a provider error maps to a generic code.
- `tests/integrations/office-actions-wiring.test.ts`: the read set grows by exactly these four, and none is in `MANAGED_WRITE_ACTIONS`.
- Reuse the #4209 tests. The mounted [native listing test](https://github.com/HamedMP/matrix-os/blob/43d3de56c3c470bbded2afd51ee7dcabcbdd40af/tests/gateway/app-capabilities/gmail-app-admission.test.ts#L181-L200) accepts text-only consent. The [full-thread tests](https://github.com/HamedMP/matrix-os/blob/43d3de56c3c470bbded2afd51ee7dcabcbdd40af/tests/gateway/app-capabilities/gmail-app-admission.test.ts#L220-L241) admit attachment consent and assert no provider request when consent lacks attachment kinds. The [transport suite](https://github.com/HamedMP/matrix-os/blob/43d3de56c3c470bbded2afd51ee7dcabcbdd40af/tests/integrations/gmail-compose-transport.test.ts#L227-L240) checks the declared kinds across all Mail actions.
- `tests/default-apps/office-accounts/mail/{gmail-reads,support,accounts}.test.ts` with the PoC Gmail fixtures at the HTTP boundary.

**Acceptance:** a Chat agent using a consented native Gmail connection lists and reads a fixture thread through the host and receiver admission paths.

**Dependencies:** WS-16 Gmail connection health (ENG-637) and the pilot gate `gmail-public-access`.

### R2 `feat(mail): add a read-only Gmail inbox list behind studio_v2_office`

**Files (PoC ~2,400 lines):**
- `home/apps/mail/{matrix.json (hidden: true),package.json,index.html,vite.config.ts,tsconfig.json}`
- `home/apps/mail/src/{main.tsx,App.tsx,styles.css}`
- `home/apps/mail/src/model/{ids,errors,types,query,reducers,selectors,store-core,store-lists,store,index}.ts`
- `home/apps/mail/src/ui/{MailRoot,FolderRail,ThreadList,ThreadRow,ListStates,slots}.tsx`, `ui/{format,use-mail-store,use-mail-accounts,use-viewport}.ts`
- `home/system/icons/v3-mail.png`, `home/.template-manifest.json` (regenerated)

**Tests written first:**
- `tests/default-apps/mail/model/{reducers,query,selectors,store-lists}.test.ts`: the caps hold (2000 threads, 24 views); a failed page keeps the loaded rows.
- `tests/default-apps/mail/ui/thread-list.test.tsx`: virtualisation renders at most the viewport plus 2×6 overscan rows; "Up to date" shows only after a successful list.
- `tests/gateway/apps.test.ts` (existing) passes with the new manifest icon.

**Acceptance:** M.1 folder rail with counts, account card, filter chips (display only), conversation list with bulk checkboxes, status bar.

**Frames:** M.1 `3166:120947`, REF.5 `3166:114482`.

### R3 `feat(mail): open a conversation in the reading pane with a bounded cache`

**Files (PoC ~1,000 lines):** `home/apps/mail/src/model/cache.ts`, `ui/{MailWorkspace,ReadingPane}.tsx`, `ui/layout-prefs.ts`, the `mail_threads` and `mail_folders` tables in `matrix.json`.

**Tests written first:**
- `tests/default-apps/mail/model/cache.test.ts`: 500 cached threads, oldest evicted; message bodies are never written, only bounded summaries.
- `tests/default-apps/mail/ui/root-and-reading.test.tsx`: plain-text projection; a thread that fails to load shows the error state, not an empty pane.
- `tests/default-apps/mail/ui/prefetch.test.ts`: 150 ms hover prefetches `get_thread`, at most 2 entries.

**Acceptance:** M.1 reading pane in plain text; 60 fps on 10k conversations (spec §10).

**Frames:** M.1 `3166:120947`.

### R4 `feat(mail): add the mail HTML sanitiser`

**Files (PoC ~2,000 lines):** the pure modules of `home/apps/mail/src/html/`: `sanitize`, `policy`, `url-policy`, `images`, `css-filter`, `css-selectors`, `media-queries`, `quotes`, `html-to-text`, `text-to-html`, `dom`, `verify`, `index`, `README.md`.

**Tests written first:** `tests/default-apps/mail/html/{sanitize-content,sanitize-hostile,css-filter,media-queries,quotes,text}.test.ts` with the PoC hostile corpus: scripts, forms and event handlers stripped; remote and local-network images refused; inline data capped; the stylesheet scan bounded.

**Acceptance:** the hostile corpus yields only allowlisted output. Agents reading mail through Chat get the same sanitised text.

### R5 `feat(mail): render sanitised mail HTML in a sandboxed frame`

**Files (PoC ~700 lines):** `home/apps/mail/src/html/{MessageBody.tsx,message-body.css,frame-document,inline-images,layout-projection,render,use-frame-theme}.ts(x)`, and `ReadingPane.tsx` switched to `MessageBody`.

**Tests written first:** `tests/default-apps/mail/html/message-body.test.tsx`, `tests/default-apps/mail/ui/inline-cid.test.tsx`: the frame is sandboxed with no script permission; Content-ID images match; remote images load only after the owner's click.

**Acceptance:** M.1 reading pane with HTML bodies.

**Frames:** M.1 `3166:120947`.

### R6 `feat(mail): add search, folders and triage with undo`

**Files:**
- `home/apps/mail/src/model/{store-triage,thread-ops,keyboard}.ts`
- `home/apps/mail/src/ui/{SearchBar,BulkBar,UndoBar}.tsx`, `ui/{search-chips,drag,use-mail-keyboard}.ts`
- `home/apps/_shared/office-ui/ShortcutHelp.tsx` (moved from the PoC `mail/src/ui/ShortcutHelp.tsx` so all four apps share it, spec X-4)
- `mail_snoozes` in `matrix.json`
- `gmail-compose.ts` gains `batch_modify`, with one `hooks.ts` line

**Tests written first:**
- `tests/default-apps/mail/model/store-triage.test.ts`: optimistic archive, with server failure restoring the thread; undo within 5 s cancels the provider call; undo after 5 s is gone.
- `tests/default-apps/mail/ui/drag.test.ts`: the 8 px drop tolerance.
- `tests/integrations/gmail-compose.test.ts`: `batch_modify` is in `MANAGED_WRITE_ACTIONS` and never `destructive`.

**Acceptance:** M.1 filter chips, search and bulk triage.

**Frames:** M.1 `3166:120947`.

## Stack 3: `ws10-mail-write` (compose, send, home). After Stack 2 merges. 3 layers.

### W1 `feat(mail): add the composer and provider drafts`

**Files (PoC ~2,300 lines):**
- `home/apps/mail/src/compose/{address-book,attachments,caret,compose-body,paste,recipients,signature,sessions,index}.ts`
- `home/apps/mail/src/model/{drafts,store-drafts,draft-attachments,provider-draft}.ts`
- `home/apps/mail/src/ui/compose/*` without the agent review parts; `ui/{AttachmentChips,DraftChips,FallbackComposer}.tsx`, `ui/attachments.ts`
- `home/apps/_shared/office-accounts/mail/drafts.ts`
- `gmail-compose.ts` and `gmail-mime.ts`: `create_html_draft`, `create_reply_draft`, `update_draft`, `delete_draft`, one `hooks.ts` line each
- Gateway Mail attachment upload route, platform internal stage/read handler, and cleanup. Keep bytes outside the JSON bridge and resolve staged references inside the provider action.

**Tests written first:**
- `tests/default-apps/mail/compose/{attachments,recipients,compose-body,paste-and-signature}.test.ts`: attachments total at most 10 MiB. Exercise a file above the JSON bridge limit through the real Web and Electron upload route, the authenticated platform attachment handler and a provider stub that checks the exact draft attachment bytes. Refuse expired, wrong-owner and wrong-installation references without creating a provider draft. The Reply-To header is respected.
- `tests/integrations/gmail-mime.test.ts`: header injection is refused; the size is counted the way the bridge counts it.
- "Draft saved" appears only after the provider confirmed the save.

**Acceptance:** M.2 composer without the agent and without send.

**Frames:** M.2 `3166:121359` (without redline).

**Dependencies:** WS-16 co-review of the Gmail files.

### W2 `feat(mail): send drafts only on a click`

**Files:** `home/apps/mail/src/compose/{send-flow,send-plan}.ts`, the send controls in `ui/compose/*`, `gmail-compose.ts` `send_draft` with one `hooks.ts` line.

**Tests written first:**
- `tests/default-apps/mail/compose/{send-plan,flow}.test.ts`: an unsent draft is never answered; a send is never retried automatically.
- e2e fixture: exactly one provider send per click-and-confirm, and none without the click.

**Acceptance:** a send needs an explicit click; the hitstop runs on a confirmed send.

**Frames:** M.2 `3166:121359`.

### W3 `feat(mail): add the Mail home, triage summary and connect state`

**Files:**
- `home/apps/mail/src/ui/home/{MailHome.tsx,TriageBuckets.tsx,AccountSwitcher.tsx,triage-buckets.ts}`
- `home/apps/mail/src/ui/ConnectMail.tsx`
- `home/apps/_shared/office-ui/home/EmptyHome.tsx` (mail card)

**Tests written first:**
- `tests/default-apps/mail/ui/triage-buckets.test.ts`: the buckets are deterministic per spec §8, and the counts come only over synced pages.
- "Nothing needs a reply" never shows after a failed sync.
- the WS-15 deep link is formed correctly; a non-pilot Gmail owner sees WS-16's limited-beta state.
- e2e `mail-connect-triage`.

**Acceptance:** H.3, H.3d, the H.5 mail card, and REF.6; Outlook accounts show "Outlook mail is coming soon".

**Frames:** H.3 `3166:135102`, H.3d `3166:135984`, REF.6 `3166:114491`, H.5 `3166:136426`.

**Dependencies:** WS-15 `settings://integrations?connect=`; WS-6 rabbit identity (optional).

## Stack 5: `ws10-mail-agent`. After Stack 3 merges. Wave 3. 5 layers.

### A1 `feat(mail): add the Assistant panel and summaries`

**Files (PoC agent code ~3,600 lines across A1–A5):** `home/apps/mail/src/agent/{ai,context,controller,errors,index,intent,json,limits,prompt,untrusted,summarize,thread-blocks}.ts`, `home/apps/mail/src/ui/agent/*` (panel only), `ui/use-mail-agent.ts`.

**Tests written first:** `tests/default-apps/mail/agent/{prompt,json,controller,panel}.test.ts`: prompts are bounded, mail text is delimited as untrusted, JSON is parsed defensively; Escape closes the panel; the 60 s run deadline shows Retry.

**Acceptance:** M.3 panel with summarise and reply.

**Frames:** M.3 `3166:121736`.

### A2 `feat(mail): add Ask about this on a sentence`

**Files:** the Ask chip and the ASK-4 inline card in `ReadingPane.tsx`, using `_shared/office-ui/ask/*` from O5.

**Tests written first:** the chip appears on a selection; the inline card answers and "Continue in Assistant" carries the context; e2e `mail-ask-about`.

**Acceptance:** M.3 and 38.6.

**Frames:** M.3 `3166:121736`, 38.6 `3173:2`.

**Dependencies:** `ask-about.ts` and `_shared/office-ui/ask/*` from O5 (Stack 6).

### A3 `feat(mail): draft replies in the owner's voice as tracked redlines`

**Files:** `home/apps/mail/src/agent/{drafting,voice,voice-derive,voice-cache,proposals}.ts`, `compose/{assistant,redline-body}.ts`, the redline review in `ui/compose/*`, the voice profile table in `matrix.json`.

**Tests written first:** accept and reject per insertion; "1 of N" navigation; Accept all triggers the hitstop, skipped under reduced motion; Send with unaccepted agent text requires `ConfirmSend`; a late proposal arrives as tracked changes and never overwrites user edits; e2e `mail-redline-send`.

**Acceptance:** M.2 complete.

**Frames:** M.2 `3166:121359`, REF.5 `3166:114482`.

### A4 `feat(mail): add agentic search and reviewable triage suggestions`

**Files:** `home/apps/mail/src/agent/{search,search-plan,triage}.ts` and the UI hooks.

**Tests written first:** the parallel query strategies are bounded; results show their reasons; triage suggestions apply only on a click.

**Acceptance:** MAIL-9 search and triage.

**Frames:** M.1 `3166:120947`.

### A5 `feat(mail): add bulk drafts with per-row status and a confirmed batch send`

**Files:** `home/apps/mail/src/agent/{bulk,bulk-rows,bulk-state}.ts` and `home/apps/mail/src/ui/agent/BulkDraftsDialog.tsx`.

**Tests written first:** one failing row never fails the others; the batch send needs a confirm and sends each row exactly once; the cap holds.

**Acceptance:** MAIL-9 bulk.

**Frames:** M.2 `3166:121359`.

## Stack 4: `ws10-calendar`. Wave 3. 3 layers.

### C1 `feat(calendar): add the Today home with proposals to approve`

Extend `CalendarProvider.createEvent` and the gateway action's validated DTO to carry the proposal ID. Cover the Google adapter end to end using a deterministic provider event identity derived from owner, calendar and proposal. Match the intent before reusing an existing event. Reuse this path in C2.

**Files:**
- `home/apps/calendar/src/ui/home/{CalendarHome.tsx,TodayTimeline.tsx,ApproveList.tsx,home-model.ts}`
- `home/apps/calendar/src/ui/CalendarToolbar.tsx` (Today tab)
- the H.5 calendar card in `home/apps/calendar/src/ui/StatusBanners.tsx`

**Tests written first:**
- `tests/default-apps/calendar/ui/home-model.test.ts`:
  - free gaps are computed only when every account answered, so no "Free" without data;
  - conflict warnings appear;
  - an expired proposal is excluded from "To approve".
- the flag-off fallback leaves Week as the default.
- `tests/default-apps/calendar/ui/today-home.test.tsx`: Add on a proposal is disabled while in flight and the provider create carries the proposal id, so a double click creates one event.
- Through the real gateway action and provider adapter with an HTTP fixture, accept the first provider write but drop its response. Retry the same proposal from another window and verify that it returns the first matching event. Changed inputs under the same proposal ID return a conflict, and no duplicate event or invite is created.

**Acceptance:** H.4, H.4d, and the H.5 calendar card.

**Frames:** H.4 `3166:135354`, H.4d `3166:136137`, H.5 `3166:136426`.

**Dependencies:** WS-6 rabbit identity (optional).

### C2 `feat(calendar): approve, move or decline agent proposals with expiry`

**Files:**
- `home/apps/calendar/src/model/proposals.ts` (expiry)
- `home/apps/calendar/src/ui/{EventPopover.tsx,eventActions.ts}`
- `home/apps/calendar/src/ui/agent/CalendarAgentPanel.tsx` (Ask a rabbit and Ask about this on an event)

**Tests written first:**
- the invite is sent only after the confirm;
- Decline has a 5 s undo;
- Add on an expired proposal is disabled;
- Add triggers the hitstop;
- e2e `calendar-home-approve`.

**Acceptance:** C.2, and C.1 with no regression from REF.7.

**Frames:** C.2 `3166:122250`, C.1 `3166:121993`, REF.7 `3166:114500`.

**Dependencies:** none.

### C3 `feat(calendar): show free-busy across accounts and the team`

**Files:**
- `home/apps/_shared/office-accounts/calendar/busy.ts`
- `home/apps/calendar/src/ui/home/FreeBusyAcrossAccounts.tsx`
- `home/apps/calendar/src/ui/SchedulingAssistant.tsx`

**Tests written first:**
- one account failing shows "couldn't check" for that row only, and no "Free" gap is drawn while any account is unchecked;
- the team row is hidden when WS-11 is absent;
- the 120-entry cache cap holds.

**Acceptance:** CAL-4 and the H.4 free-busy panel.

**Frames:** H.4 `3166:135354`.

**Dependencies:** none in v1. `team.freeBusy` is not produced (Q31), so the team free-busy row is hidden.

## Stack 6: `ws10-office-ask-compare` (Ask about this in Docs and Sheets, Compare). Wave 3. 2 layers, independent of Stack 1.

### O5 `feat(office): add Ask about this in Docs and Sheets`

**Files:**
- `packages/contracts/src/ask-about.ts` (through the WS-2 contract PR)
- `home/apps/_shared/office-ui/ask/{AskAboutChip.tsx,AskContextChip.tsx,ask-context.ts}`
- `home/apps/docs/src/ui/agent/DocsAgentPanel.tsx`
- `home/apps/sheets/src/agent/{assistant.ts,ask-context.ts}`
- `home/apps/sheets/src/ui/agent/*`
- the keyboard maps in both apps

**Tests written first:**
- `tests/contracts/ask-about.test.ts`: the 4k and 16k bounds.
- `tests/default-apps/office-ui/ask-context.test.ts`: the context is wrapped as untrusted external content.
- `tests/default-apps/sheets/agent/ask-context.test.ts`: precedents come from the real `trace.ts` walk on a real workbook and are cut at 50 with "and N more".
- `tests/default-apps/docs/ui/ask-about.test.tsx`: the chip appears on a selection, the shortcut does the same and does not conflict with the app's command map; the ASK-4 inline card answers with citations from the real `agent/ask.ts` and "Continue in Assistant" carries the context chip.
- `tests/default-apps/office-ui/ask-context.test.ts` also maps an `AskAboutContext` to WS-14's `AgentContextRef`, parsed with the real WS-14 schema once it exists.
- e2e `docs-ask-about` and `sheets-home-ask`.

**Acceptance:** O.2 and the Docs equivalent of 38.6; the selection is published to WS-14 when its overlay exists.

**Frames:** O.2 `3166:115962`, 38.6 `3173:2`.

**Dependencies:**
- WS-2 contract PR for `ask-about.ts`
- WS-14 `openMatrixAgent({ context })`, OV-7 (optional)

### O6 `feat(docs): compare against earlier versions in the panel, and remove dead office UI`

**Files:**
- `home/apps/docs/src/ui/compare/ComparePanel.tsx` (exists; gains the "Compare with" list and Options) and the new `VersionPicker.tsx`, `version-sources.ts`
- `home/apps/docs/src/compare/compare.ts` (exists; reads a WS-9 version's bytes as the other side; the result still opens as a new unsaved document)
- `home/apps/docs/src/ui/agent/research-mode.ts`, which ships only when WS-7 `brain.ask` exists (X-2)
- `home/apps/_shared/office-ui/{TreeView.tsx (delete),index.ts,README.md,Toast.tsx,ai-access.ts}`
- e2e: `tests/e2e/office/{docs-compare,docs-review}.e2e.test.ts`

**Tests written first:**
- `tests/default-apps/docs/compare/version-sources.test.ts`: WS-9 versions, then siblings, then Browse.
- `tests/default-apps/docs/compare/apply.test.ts`: on real `.docx` fixtures the result is a new unsaved document whose differences are revisions by "Matrix Compare"; both source files are byte-identical afterwards; a result for a document edited meanwhile is dropped.
- "No changes" appears only after both documents parse.

**Acceptance:** O.5. The O.1, O.3 and O.4 frame comparisons are attached and show no regressions.

**Frames:**
- O.5 `3166:119763`
- O.1 `3166:115600`, O.3 `3166:119222`, O.4 `3166:119511`
- REF.1 `3166:114446`, REF.3 `3166:114464`

**Dependencies:**
- WS-9 `files.versions.list/read` (degrades to siblings)
- WS-7 `brain.ask` (optional)

## Stack 7: `ws10-outlook` (Outlook mail and calendar through direct Graph). After ENG-604 #3797–#3801, Stack 3 and Stack 4 merge. 2 layers.

Kept out of Stacks 3 and 4 so an open external stack never holds them back. Until X1 merges, Outlook accounts show the explicit "coming soon" row (MAIL-8).

### OL1 `feat(mail): add Outlook mail through direct Microsoft Graph`

**Files:**
- `home/apps/_shared/office-accounts/mail/{outlook-normalize,outlook-provider,outlook-drafts}.ts`
- `packages/gateway/src/integrations/{microsoft-mail-reads,microsoft-mail-writes,microsoft-mail-shared}.ts`
- `office-actions.ts` and the `hooks.ts` lines (`microsoft_outlook/{update_message,move_message,create_html_draft,create_reply_draft,update_draft,delete_draft,send_draft,add_attachment}`)

**Tests written first:**
- `tests/default-apps/office-accounts/mail/outlook-{reads,writes,draft-retries}.test.ts`: the Outlook draft id survives a partial multi-step save failure; whole conversations are acted on outside folder views.
- `tests/integrations/microsoft-mail-{reads,writes}.test.ts`: calls go through the Graph executor, never Pipedream.

**Acceptance:** an Outlook account works in M.1, M.2 and the H.3 switcher.

**Frames:** M.1 `3166:120947`, H.3 `3166:135102`.

**Dependencies:** ENG-604 stack #3797–#3801 merged (all five open on 2026-12-07).

### OL2 `feat(calendar): add Outlook Calendar through Microsoft Graph`

**Files:**
- `home/apps/_shared/office-accounts/calendar/{outlook-normalize,outlook-provider,accounts,index}.ts`
- `packages/gateway/src/integrations/microsoft-calendar-scheduling.ts`
- `office-actions.ts` and the `hooks.ts` lines

**Tests written first:**
- Outlook normalisation, pagination, and account binding.
- the four writes ask for approval when an agent calls them.
- an owner with only Outlook sees Outlook events (this reverses 2710 acceptance item 6).

**Acceptance:** ENG-667 live cases; the H.4 free-busy panel gains the Outlook row.

**Frames:** C.1 `3166:121993`.

**Dependencies:** ENG-604 stack #3797–#3801.

## Order and the contract phase

- Seven stacks, none over 6 layers (25 layers): 1 homes (4), 2 mail-read (6), 3 mail-write (3), 4 calendar (3), 5 mail-agent (5), 6 ask-compare (2), 7 outlook (2).
- Stacks 1, 2, 4 and 6 start in parallel. Stack 3 starts after Stack 2 merges, Stack 5 after Stack 3 (its A2 also needs O5 from Stack 6), and Stack 7 after ENG-604, Stack 3 and Stack 4.
- Wave fit (program spec: WS-10 is Wave 3): every hard dependency is Wave 0–2 (WS-2 contracts, WS-3 tokens, WS-6 rabbits, WS-9, WS-14, WS-16). WS-11 is also Wave 3, so every WS-11 entry ships hidden and lights up when WS-11 lands; no WS-10 layer waits on it. ENG-604 is isolated in Stack 7, so it never blocks another stack.
- Each stack links ENG-766, the spec, and its native stack in every PR body. A high bug open in WS-10 pauses new WS-10 layers (zero-bug policy).
- After `studio_v2_office` reaches 100% for one stable host bundle, one standalone PR, `chore(office): remove the legacy start screens and recent slots` (ENG-766), deletes:
  - `OfficeStartScreen.tsx`, `RecentFileList.tsx`, `start.css`, and the start-only parts of `start-model.ts`;
  - both apps' `StartScreen.tsx`;
  - `recent-files.ts` and `recents.ts`;
  - the slot table declarations;
  - the flag checks.
- Before that PR, Hamed approves deleting the PoC branch and worktree.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering Office home, Docs and Sheets, Mail, Calendar, Ask about this, and Shared with me. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-10 builder (ENG-766), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_office` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-766 and from that last layer's PR body.
