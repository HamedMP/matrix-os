# 2785: Brain (personal + company), Her onboarding, personal apps

Status: Draft · Owner: Hamed · Workstream: WS-7 · Ticket: ENG-763 (parent ENG-756; folds in ENG-276, ENG-164, ENG-369, ENG-2, 121/127/131/133/134, 153/154, 641) · Flags: `studio_v2` + `studio_v2_brain` · Design: Figma `USFVlYYFZ3WKJBAzFZSceC`, section 74 · Brain (`3158:149548`), plus L6.3 (`3185:127840`)

## 1. Goal and users

- **People with a busy life:** "Remember my life for me." An Obsidian-class vault that is their own Markdown files (`~/brain`), with backlinks, graph, daily notes, capture from anywhere, and answers that cite real sources. A voice-first "Her" onboarding learns their life and sets up personal apps, routines and a first rabbit.
- **Teams:** "Answer from what our company already knows." A company brain over Slack (messages sent to Matrix only), Drive, Notion, Linear, GitHub, HubSpot and shared Gmail. It answers as the asker, never widening access, in the app, in Slack (`@Matrix`) and over MCP.

Journey card success criteria (`3158:149583`) are acceptance gates: hello → personalised Desktop in under 10 min; the first answer cites a real, openable source; every source shows what Matrix reads and can be paused or forgotten; company answers never show what the asker can't already open; at least 3 onboarding suggestions accepted (measured, not enforced).

## 2. What exists today (re-verified on origin/main `1b7603845b`, 2026-12-07)

- `packages/gateway/src/company-brain/*` (628 LOC incl. README) is a real, owner-hosted Company Brain backend from spec 540: Kysely tables `company_brain_scopes`, `company_brain_documents` (FTS GIN index, revisions, incarnations; provenance `manually_published|slack_thread`), `company_brain_erased_captures` (`database.ts:34-75`); collaboration-authority-checked publish/search/get/export/erase routes (`routes.ts:42-76`). It is mounted only through `startup/slack-company.ts:58-60` → `startup/slack-owner.ts:38` at `/api/company-brain`, and is off in production.
- **Slack violates the 2026-12-07 storage decision:** `slack/company-service.ts:171-179` reads the thread and appends `Bounded thread context` (other people's messages) to `capturedText`, which `captureSlackMention` persists (`company-brain/service.ts:203-221`).
- `gateway/src/onboarding/company-brain-readiness.ts` and `onboarding/company-brain-routes.ts` are an in-memory demo (a capped `Map`, regex "stale"/"contradiction" flags), mounted on the **same** `/api/company-brain` prefix (`server.ts:146-147` imports, `:675` construction, `:1264` mount; `server.ts` is 1,970 LOC). No shell or desktop code calls them; spec 540 req. 10 calls them demo endpoints. Only `tests/gateway/company-brain-readiness.test.ts` and a mocked e2e case (`tests/e2e/onboarding-activation.spec.ts:295-340`, asserting a "Company brain" heading that exists nowhere in `shell/` or `packages/ui/`) reference them.
- Kernel memory is SQLite/Drizzle (`kernel/src/memory.ts:1-7`, `memory-search.ts`), still live through the IPC tools `remember`/`recall`/`memory_search` (`ipc-server.ts:603-662,1011-1023`). It violates the constitution's Postgres rule; WS-5 owns it.
- `home/apps/notes` stores notes in app Postgres tables (`matrix.json` storage `notes`), not files. `home/apps/todo` has a `tasks` table, icon `v3-todo`, and `src/App.tsx` is already 767 LOC. App tables gain columns additively (`app-db.ts:159-164`).
- **App Gallery already defines `subscriptions` and `people`** (`home/system/app-gallery.json:320,564`, owned by WS-8) with the shipped icons `subscriptions.svg` and `people.svg`; `todo.svg`/`v3-todo.png` also exist. Template sync never overwrites an icon that already exists in a home (`matrix-sync-bundled-home-assets`, `isIconPath` branch), and it adds missing template files into a same-slug app directory even when the owner's app there is a different, gallery-installed app. New personal apps therefore need non-colliding icon names and a slug-collision guard (A-7, A-8).
- The gateway home watcher (`watcher.ts:100-107`) polls (`usePolling: true`, 2 s interval) and does not watch `brain/`. A vault watcher must be its own instance (§9).
- Google-origin data is governed in code: inference over it must pass `GoogleDataInferenceAuthority.authorize` (`google-data/runtime/inference-policy.ts`), and copies are tracked for purge through `google-data/provenance/*` (google taint, managed/ordinary copy receipts, purge delivery). Brain must use these, not a parallel path (S-6).
- Notion and other third-party integrations reach providers through the platform-owned proxy (`integrations/bounded-proxy-transport.ts`, Pipedream stays on the platform); no provider secrets live on the VPS.
- Google data has a consent/purpose registry with purge delivery (`gateway/src/google-data/**`). The Gmail scope is `gmail.modify` (`integrations/native-gmail/types.ts:1`).
- App AI gives a bounded, tool-free completion on the owner's chosen route (`contracts/src/app-ai.ts`, 30 s timeout, 32k-char prompt). It does not stream.
- Postgres has no pgvector anywhere; FTS (`to_tsvector`) is the established search primitive (`chat/metadata-repository.ts:129`).
- An unmerged 8-PR memory stack (#2173, #2186–#2192, spec 546-memory-workspace-trial, idle since 2026-10-20, #2186 conflicting) and #2143 (personal brain pilot) predate this design.
- The gap analyses predate section 74 and say nothing about Brain; this spec follows the code.

## 3. Scope by Figma frame

| Frame | Node | Req |
|---|---|---|
| Section header, bands A–D | 3158:149551, 3158:149586/149589/149592/149595 | context only (no UI) |
| A1 Vault, editor, backlinks | 3158:149730 | P-1–P-6 |
| A2 Graph / A7 Graph dark | 3158:152969 / 3158:157871 | P-7, X-9 |
| A3 Daily note | 3158:153655 | P-8 |
| A4 Quick capture ⌘⇧Space | 3158:157706 | K-1–K-4 |
| A5 Ask with cited sources | 3160:126378 | Q-3–Q-6 |
| A6 Search | 3160:126921 | Q-1, Q-2 |
| L6.3 Empty vault | 3185:127840 | P-9 |
| B1 Company home | 3160:127496 | C-1 |
| B2 / B7 Company chat (+dark) | 3160:128088 / 3161:111284 | C-4, C-5 |
| B3 MCP endpoint + tokens | 3160:128802 | C-8 |
| B4 Slack @Matrix (incl. "What Matrix stores" panel `3160:129446`) | 3160:129322 | C-9, C-10, C-11 |
| B5 Connectors and health | 3161:110165 | C-2, C-3, C-10 (storage note) |
| B6 "I can't show you this" | 3161:110793 | C-6, C-7 |
| B8 Slack storage board note (+ note `3203:6957`) | 3161:111423 | C-10 |
| C1 / C12 Voice hello (+dark) | 3164:110754 / 3166:115112 | O-1 |
| C2 Tell me about your life | 3164:110963 | O-2 |
| C3 Connect with consent | 3164:111150 | S-1, S-2, S-5 |
| C4 Analysing, live discoveries | 3164:111421 | O-3, S-7 |
| C5 Here's what I learned | 3165:110892 | O-4 |
| C6 Suggestions | 3165:111276 | O-5 |
| C7 Hatch first rabbit + routine | 3165:111612 | O-6 |
| C8 Done: personalised Desktop | 3166:113960 | O-7 |
| C9 Processing on your computer | 3166:114509 | S-5, S-6 |
| C10 Forget a source | 3166:114695 | S-4 |
| C11 Paused | 3166:114901 | S-3 |
| D1 / D8 Subscriptions (+dark) | 3165:111916 / 3166:113783 | A-1 |
| D2 Personal CRM | 3165:112425 | A-2 |
| D3 Events | 3166:111624 | A-3 |
| D4 Birthdays & dates | 3166:112072 | A-4 |
| D5 Chores rota | 3166:112672 | A-5 |
| D6 Todo | 3166:113146 | A-6 |
| D7 Personal apps on Desktop | 3166:113654 | A-7, A-8 |
| Icons (component symbols, e.g. `app/brain` 3165:111838) brain, subscriptions, people, events, birthdays, chores | 3165:111838–111858 | A-7 |
| Journey card J12 (+ note `3173:136574`) | 3158:149583 | §1 gates, §12 |

Re-checked against Figma on 2026-12-07 (`get_metadata` on `3158:149548`): all 35 design frames (A1–A7, B1–B8, C1–C12, D1–D8), the journey card, the section header and 4 band frames, and L6.3 (`3185:127840`, outside the section) are mapped. Each design frame's "Note /" annotation frame is design guidance, not a separate screen; its text is folded into the requirement. Details read from the frames and now captured as requirements: C3's third Gmail scope (S-2), C7 trait pairs and "Send to" (O-6), C10 "what stays" + Pause offer (S-4), B4/B5/B8 "threads Matrix is in" (C-10), D2 life-event nudges (A-2), D4 per-date reminder toggles (A-4), D1 "Last used" evidence (A-1). There are no Brain frames for Web Mobile or Native Mobile (see §11).

## 4. Requirements

**Personal vault**
- P-1 The vault is `~/brain` on the selected computer: Markdown files, created lazily with `Daily/`, `People/`, `Projects/`, `Areas/`, `Inbox/`, `Templates/` (`{flag:"wx"}`, never overwriting). Template sync never touches `brain/` (add to `userOwnedPrefixes`). Saves are atomic: write `.<name>.md.tmp-<uuid>` in the same directory, `fsync`, `rename`. The watcher and indexer ignore `*.tmp-*`; a sweep removes stray temp files older than 10 min (`lstat`, symlinks skipped) at boot and then every 10 min (single-flight, timer `unref()`ed and cleared on shutdown), so a temp left by a crash shortly before a restart is removed by a later run.
- P-2 Brain opens as a Studio rail item and as built-in `__brain__` in Web Desktop, Web Canvas and Electron Desktop. The header reads "Brain · ~/brain on <computer name>" (L6.3). Its sidebar shows Search, Today, Graph, Ask, Memory (a link to the WS-5 view) and the vault tree (virtualised, counts per folder), plus Company Brain items when the user belongs to an org with one. The footer shows the computer, note count and sync state with a timestamp.
- P-3 The editor is Markdown with `[[wiki links]]`, `#tags`, YAML frontmatter shown as properties, and link autocomplete. Saves are optimistic: `PUT` carries `baseEtag`. A 409 keeps the local text visible and offers "Keep mine / Use theirs / Show diff". Edits are never silently replaced.
- P-4 The backlinks pane lists linked mentions from notes, chats and mail, plus unlinked mentions (title or alias matches that aren't links), with "Link all" (one atomic write per note) and "Dismiss".
- P-5 Rename and move rewrite inbound `[[links]]` in one batch under owner file locks, reported with counts. Delete goes to `~/.trash` with a 5 s undo.
- P-6 "Ask about this note" opens Ask scoped to the note and its 1-hop neighbours.
- P-7 The graph covers notes, people, daily notes, mail and chats. Colour by type uses Studio tokens (light and dark). Filters by type with counts, depth 1–3, show orphans, zoom. The selected note is ringed; hover shows its link count and last edit.
- P-8 The daily note is `Daily/YYYY-MM-DD.md`, made from `Templates/Daily.md`. The file holds user text and "Captured today". Calendar, tasks (Todo, Subscriptions, Chores, Mail), the morning brief and "On this day" render live beside it. The morning-brief routine (WS-6) writes one idempotent fenced block `<!-- matrix:brief:DATE -->`.
- P-9 Empty vault (L6.3) keeps Today/Graph/Ask visible, with the CTA "Meet your brain" (→ O-1) and a secondary "Start writing".

**Capture**
- K-1 ⌘⇧Space opens a capture overlay over anything: a global shortcut in Electron, in-app focus on Web. It takes voice (WS-14) or typing. ⏎ saves; ⌘⏎ saves and asks; Tab changes the target note; Esc closes.
- K-2 Matrix detects people, tags and dates (local rules, no model call) and suggests a target. The default target is today's daily note.
- K-3 The overlay closes on the next frame and a toast confirms the landing, with Undo for 5 s. Each capture carries a `clientCaptureId` (UUID), so replay is idempotent. Offline captures queue locally (cap 200) and flush on reconnect.
- K-4 Telegram/WhatsApp (WS-13), the share sheet (WS-17) and Chat use the same `BrainCapturePort`.

**Search and Ask**
- Q-1 One search box across notes, Notes app, Todo, mail, calendar, chats, terminals (opt-in), files, and other computers. Results are grouped by type, with highlighted snippets, source and time. The header shows the true count and duration, and the preview offers the next step (for example "Matrix noticed: not in your calendar" → add event).
- Q-2 "Ask instead" turns the query into a question.
- Q-3 Ask retrieves ≤ 8 snippets (≤ 1,200 chars each), sends only those to the user's chosen app-AI route, and returns a short answer with numbered citations. The scope pane lists sources searched with per-type counts.
- Q-4 Every `[n]` must resolve to a supplied snippet; unresolvable markers are removed and logged. An answer with zero valid citations is shown as "Couldn't ground an answer" with the matches.
- Q-5 With zero retrieved snippets the model is not called: "Nothing in your brain matches", plus a search link.
- Q-6 Without an AI route, search results show with "Answering needs an AI route" → BYO key / credit (WS-15).

**Sources and privacy**
- S-1 Each source (Gmail, Calendar, Contacts, Notion, Slack, GitHub, Receipts and bills) opens a consent card: per-scope toggles (what I'll read), what I won't do, and where processing happens. Consent is stored per source, with a revision.
- S-2 Gmail has three scopes, as on C3, each a separate toggle: (a) senders, subjects and dates for 12 months; (b) receipt and renewal bodies, to find subscriptions; (c) mail bodies from people you write to often (≥ 3 sent messages in 12 months). Bodies are capped at 16 KiB, parsed, then reduced to a ≤ 1,200-char snippet; the full body is not stored. It never keeps attachments. The Gmail grant is `gmail.modify`, so "never sends, deletes or labels" is enforced in code: the Brain Gmail source may call only `users.messages.list`, `users.messages.get` and `users.history.list` (GET), and a test fails on any other method. It goes through google-data purpose `brain_personal_index`.
- S-3 Pause sits in the header everywhere. Within 2 s it stops all Brain workers and voice listening, and the waveform goes flat. The user then chooses: resume, keep, or forget all. Paused copy says what was learned stays on the computer until they decide (C11).
- S-4 Forget is one click from any source, in onboarding and in Settings → Brain (C10). The dialog shows exact counts from the database (items, people, subscriptions, dates, app rows, reminders, access grant), says what stays ("Your mail stays in Gmail"), and offers Pause as the gentler option. A source with nothing learned says "Nothing learned from Gmail yet" and still revokes access. It commits after a 5 s undo window, then purges in one transaction per 1,000 rows and revokes provider access (google-data revoke). In person notes, only Brain-written fenced blocks (`<!-- matrix:derived source=<id> -->`) are removed; text the person wrote stays.
- S-5 The privacy page (C9) states the product rule as enforced by code: only answer snippets leave the computer, to the model the person chose; vault and index stay on their Matrix computer. It opens from the "Processing on your computer" chip (C3, C4) and from Settings → Brain. Every claim on C1, C3 and C9 is rendered from runtime facts (STT location from the voice session, the actual Ask route, the actual onboarding route) and covered by a test that fails when the fact changes. Copy changes needed before the frames are true: "Index lives on your Matrix computer", not `~/brain/.index` (the index is Postgres); C3 "Send anything off your computer" must allow answer snippets to the chosen model; C9 "Encrypted, read-only" may only claim what the source connection enforces; C9 "Never sent to Matrix's shared servers" conflicts with any Matrix AI route (Ask or O-2) and must be reworded (question 12).
- S-6 Google-origin items (Gmail, Calendar, Contacts) carry the google-data provenance taint. Brain copies (items, entities, person-note blocks, app rows) are registered through `google-data/provenance` so purge delivery reaches them. Ask over Google-origin snippets must pass `GoogleDataInferenceAuthority.authorize` for the chosen route; when it is denied, those snippets are excluded and the scope pane says "Mail sources aren't sent to this model" with the count.
- S-7 Onboarding analysis (C4/C5) extracts people, recurring events, subscriptions, dates and chores with deterministic local parsers in v1 (headers, receipt templates, calendar recurrence, contacts). No source content is sent to any model during onboarding, which keeps "Matrix reads on your computer" true.

**Her onboarding**
- O-1 Voice hello (C1/C12) with one choice, talk or type. STT runs on device or computer through WS-14; nothing is recorded. The line "Your voice is turned into text on your computer" is shown only when the `VoiceSessionHandle` reports local STT; otherwise the copy names where it runs.
- O-2 Live transcript plus "Noted" chips (≤ 50; tap to correct). Only the typed or transcribed utterance text (≤ 4 KiB per turn, no source content) goes to the onboarding route, with no tools and a validated output schema. The route is the person's chosen route when one exists, else the Matrix AI onboarding route (free, ENG-369, capped per user by `freeOnboardingAllowance`); C9 names whichever is used (question 12). With neither available, chips come from local rules only.
- O-3 Analysing (C4) shows per-source progress, live discoveries (newest fading in) and Pause. A source with no progress for 90 s shows "slow — keep waiting / skip". The phase is capped at 10 min, then continues with honest partial results ("2 of 3 done").
- O-4 Learned (C5) shows five groups: people, recurring, subscriptions, chores, projects. Everything is a candidate; nothing is saved until "Looks right". Then one transaction confirms entities and writes person notes. Matrix asks follow-up questions when unsure (≤ 3).
- O-5 Suggestions (C6): apps, routines and rabbits, each with one line on why. Accept or Not now, with Undo; accepted cards get a green edge. The counter is exact.
- O-6 Hatch (C7) shows the rabbit's name, home computer and trait pairs (Careful ↔ Bold, Asks first ↔ Just does it), and the first routine's time and "Send to" target. It calls WS-6 `client.rabbits.drafts.create` → `drafts.hatch`, then `client.rabbits.routine.updateSchedule`, each with a 30 s timeout, and shows a real preview message rendered by WS-6 (not a Brain template). A failure leaves the session at C7 with "Try again".
- O-7 Done (C8) lists only what was actually created (from the database), with counts ("Brain: 312 notes, 214 people …") and when the first routine runs. Apps are placed on the Desktop; "Change it in Settings → Brain". If nothing was accepted, it says "Your Brain is ready. Nothing else was set up" and offers the suggestions again; it never shows an empty "Set up for you" list.
- O-8 The session resumes after reload or crash from the stored stage and revision.

**Personal apps** (first-party Vite apps, `window.MatrixOS.brain` bridge)
- A-1 Subscriptions: monthly and yearly totals per currency (no FX), renewals soon (by month), "Found in" evidence (Receipt, Renewal email, Invoice), the source freshness ("Found in Gmail receipts · updated 2 h ago"), a reminder N days before (default 3), and "Last used" / "Not used lately" only with an evidence signal, otherwise "—". v1 evidence signals are: a usage email from the service (activity summary, sign-in notice), a manual "I use this", or a WS-9 Browser visit to the service's domain when that source is enabled (question 13). Matrix never cancels; it links to the cancel page, which must be HTTPS, credential-free, and on the sender's DKIM-verified domain (or a subdomain); otherwise only the domain is shown as text. Limited mode without Gmail: manual entries.
- A-2 People: list with relation, last contact (time and channel, including Telegram/WhatsApp metadata from WS-13), rhythm and next date; nudges (overdue = elapsed > 1.25 × rhythm; sunday-call style recurring contacts; life events such as "New job" only from a cited mail). The detail pane shows "since", last talked, birthday, shared projects, notes and recent items with sources. Each person is `People/<Name>.md`.
- A-3 Events: calendar events, tickets and bookings found in mail, and dated items from notes, plus "Found in mail, not in calendar" with one-click add (WS-10 `calendar.createEvent`, after confirmation). "Leave by" appears only when the travel-time provider is configured (sub-flag `brain_travel_time`).
- A-4 Birthdays & dates: birthdays and other dates (anniversaries, document expiry), each editable, with "Found in" (Contacts, Calendar, invite emails). Reminder toggles per date: 2 weeks before, 2 days before, on the day at 09:00 local (defaults on). Gift ideas from captures and notes, with links. Pip drafts the message (WS-6) and it is never sent without review.
- A-5 Chores: weekly rota, fairness meter (share of completed weighted chores this month; with zero completed, "No chores done yet"), swaps with request/accept, and reminders by Pip. Housemates get it through Telegram (WS-13) or their own Matrix (WS-11 sharing), both Wave 3 behind `brain_chores_sharing`; in Wave 2 housemates are named people in the owner's rota and nothing is sent to them.
- A-6 Todo (upgrade): sources (voice capture, Mail, Chores, notes, Telegram) with back-links, steps, linked note, and "Matrix found …, add to Events?".
- A-7 Shipped icons in `home/system/icons/` under names that do not exist today, because template sync never replaces an existing home icon: `brain`, `brain-subscriptions`, `brain-people`, `events`, `birthdays`, `chores` (`.png` from the Figma symbols, plus `.svg`). Todo keeps its shipped `v3-todo`. Every manifest `icon` has a matching shipped file (`tests/gateway/apps.test.ts`). Apps are placed on the Desktop when accepted (C6) or opened.
- A-8 Slug collisions: the App Gallery templates `subscriptions` and `people` (WS-8) may already be installed in an owner's `~/apps/<slug>`. Template sync must skip every file of an app slug whose home `matrix.json` is not a system-owned first-party manifest (a guard in `matrix-sync-bundled-home-assets`), and the Brain apps use slugs that cannot collide with an owner app (`brain-subscriptions`, `brain-people`; events/birthdays/chores are free today). The gallery entries are retired or pointed at the Brain apps by WS-8 (question 14).

**Company brain**
- C-1 Home: tools connected, items indexed (+today), % fresh under 1 h, questions this week and % answered with sources ("No questions yet" at zero; "—" for % fresh with zero items). A connected-tools table (what Matrix reads, items, freshness, owner), most asked (only questions asked by ≥ 2 people, never showing who asked), and "Needs an owner" flags: a connector with no owner, or a cited document whose source was last updated > 30 days ago and was cited ≥ 5 times this week (B1: "“Pricing FAQ” is 41 days old … asked about 18 times").
- C-2 Admin connectors table: status (Healthy/Syncing %/Paused/Stale/Error), last sync, permission sync, items, errors, owner; connect, reassign owner, resync, remove.
- C-3 If a connector's permission sync fails or is older than 1 h, every item from it is excluded from answers, with a banner explaining why.
- C-4 Ask as the asker: candidates are filtered by synced ACL principals for the asker's identities. An identity counts only when it is verified: the member linked that tool's account by OAuth, or the provider reports a verified email on the org's verified domain. An asker with no verified identity for a tool sees only that tool's org-wide or domain-wide items. The top ≤ 8 are rechecked live as the asker when the asker has a linked account for that tool. Header: "N sources used · checked against your access" (with "Asking as <name> · <group>" and the asker's group count, B2). "How this was answered" explains it in terms that match what actually happened (synced vs live check).
- C-5 Hidden matches show as a count only ("1 more source matched in a space you can't open"), never a title or snippet.
- C-6 Refusal (B6): when all matches are hidden, a calm "I can't show you this" with the space name and owner (org setting `revealHiddenSpace`, default on), what it can share, and a one-click access request to the owner. Hidden documents are never read into the prompt ("I didn't read them for this answer" is enforced, §12 test). B6's "Matrix checks access in the source tool every time" is true only for live-rechecked sources; the copy is rendered from C-4's actual path (question 15). Access requests are deduplicated per (asker, space) and expire after 14 days with a visible "No response" state.
- C-7 Audit: the question, asker, channel and used source IDs are logged (90 days); hidden documents are not.
- C-8 MCP: `https://app.matrix-os.com/mcp/org/:orgSlug` with tools `search`, `ask`, `fetch_source`. Copy-ready Claude Code, Codex and Cursor configs that read `MATRIX_BRAIN_TOKEN` from the environment (never a literal token). Scoped tokens (tools and/or spaces, expiry ≤ 90 d, last used) act as their owner, through WS-2 tokens: the secret is shown once and stored hashed, and revocation takes effect on the next call. Rate limit 60 calls/min per token (`capacity` error).
- C-9 Slack `@Matrix` in a channel answers only from sources that every current channel member can open: the intersection, using the member list fetched live and never stored (≤ 500 members; beyond that, org-wide sources only). Private answers go to the asker by DM.
- C-10 Slack storage (B4, B5, B8: "This @mention, DMs to Matrix, and threads Matrix is in"): stored are DMs to Matrix, the `@Matrix` mention, Matrix's own replies, and later replies in a thread Matrix has replied in (delivered to Matrix as events after its reply). Thread history from before Matrix's first reply, channel history read for context and Slack search results are used for that run and then dropped. The new `captureMatrixMessage` accepts only `{kind: dm|mention|thread_reply|matrix_reply, text, channelId, ts}` and rejects anything carrying context. WS-13 (spec 2795) stops sending thread text and scrubs legacy rows; `captureSlackMention` is removed in the contract phase. (Question 16 confirms the thread-reply reading.)
- C-11 Stored Slack messages are sources with an ACL: a public channel's messages map to that channel's members, a private channel or DM to its participants. They are cited only to askers whose verified Slack identity passes a live membership check; otherwise they count as hidden (C-5). Until WS-13's live member list exists (Wave 3), a stored Slack message is cited only to the person who sent it.

**Cross-cutting**
- X-1 Every screen implements loading, empty, error and offline states.
- X-2 Every action is in ⌘K with a shortcut.
- X-3 Light and dark come from tokens only.
- X-4 Screen-reader labels, and reduced motion is honoured.
- X-5 PostHog events: `brain_capture_saved`, `brain_ask_answered{grounded}`, `brain_onboarding_stage`, `brain_source_forgotten`, `company_brain_answer{hidden_count}`.
- X-9 The graph runs at 60 fps with 2,000 nodes (§10).

## 5. UX rules applied

- **Perceived latency:** capture closes on the next frame. Ask renders sources as soon as retrieval returns (≤ 500 ms), before the answer. Note open is warm-prefetched on tree hover/focus. Skeletons appear only after 150 ms. Search runs as you type at 120 ms debounce, keeping previous results until new ones paint.
- **Optimistic UI:** note save, capture, entity correction, suggestion decision, rota swap and todo done all apply instantly and reconcile with `revision`/`etag`. A conflict keeps the user's version with a resolution choice.
- **Coyote time:** "reconnecting" after 800 ms without a heartbeat and "offline" at 5 s, on the vault footer and per computer in search. 5 s undo for delete note, forget source, capture, decline suggestion and remove connector. Backlink and graph hover menus tolerate 150 ms overshoot. Drag of a note onto a tree folder accepts 8 px outside the edge.
- **Hitstop:** only the C7 hatch (WS-6 animation; 60–80 ms settle) and the C8 completion accent frame. Never on save, capture or search. Skipped under reduced motion.
- **Graceful degradation:**
  - no Gmail consent → apps in limited/manual mode;
  - permission sync failed → that source is paused, other sources still answer;
  - no AI route → search still works (Q-6);
  - another computer offline → dimmed chip, results from the others;
  - voice unavailable → type;
  - a connector error never blanks Home.
- **Progressive disclosure:** consent cards show three plain lines, with per-scope toggles one click away. Ask shows the answer, and "How this was answered" expands. The model and route live under Settings → Brain → Advanced.
- **Information scent:** every row shows type, source, computer and time. Tree folders show counts. Search shows the true searched counts. Hidden matches show a count. "Found in" is shown on every derived entity.
- **Liveness:** each source shows `last_sync_at` and turns "Stale" when older than 2× its interval. Workers hold 60 s leases with ≤ 8 attempts and backoff. A watchdog marks a source `stalled` after 10 min without progress. The onboarding stall timeouts are in O-3. The events SSE stream sends a heartbeat every 15 s. The 800 ms / 5 s coyote states are measured from when the next heartbeat is due (15 s after the last frame of any kind), not from the last heartbeat, so a healthy quiet stream never looks offline: "Reconnecting" shows at due + 800 ms and offline at due + 5 s. A stream that closes or errors starts both timers at once. A forget that has started shows progress ("Forgetting… 3,000 of 9,412") and a stalled forget (no batch for 2 min) shows "Needs you · Retry".
- **Deadlock freedom:** lock order is `brain_settings` → `brain_sources` → `brain_items` → `brain_entities`. Owner file locks are never held across a DB transaction or a network call. No model or provider call runs inside a transaction. Every cross-workstream wait has a timeout and an owner, so no cycle can hang: WS-6 hatch/schedule 30 s (O-6), WS-14 voice open 5 s then type, WS-10 `calendar.createEvent` 10 s, WS-11 access request 14 days (C-6), WS-13 Slack run 30 s, Ask model 30 s, connectors 10 s per call. Brain never waits on a rabbit that waits on Brain: rabbit routines read Brain through `brain.daily.get` / `brain.entities.list` without holding Brain locks.
- **Linearizability:** entities, sources, settings and onboarding sessions are written with `UPDATE … WHERE revision = :base`. The source state machine has one writer, the lease holder. All views read the ordered `brain_events` stream (cursor `seq`).
- **Vacuously true (banned):**
  - no answer without citations (Q-4, Q-5);
  - "Synced" needs ≥ 1 item and no error;
  - zero subscriptions shows the empty state, not "€0.00 a month";
  - C8 lists only what was created;
  - B4's "answered from sources everyone can open" needs ≥ 1 source;
  - search never claims "searched all computers" when one is offline;
  - C1/C3/C9 privacy lines are shown only when the runtime fact behind them is true (S-5);
  - "% fresh" and "% answered with sources" show "—" over zero items or questions;
  - a forget of a source with nothing learned says so instead of "Deleted 0 items";
  - the C6 counter "4 added · 1 not now" counts decisions persisted in the database, not taps.

## 6. Data model (owner Postgres, Kysely; `brain_schema_migrations`)

| Table | Key columns |
|---|---|
| `brain_settings` | `owner_id` PK, `paused_at`, `ask_route jsonb`, `revision` |
| `brain_sources` | `id`, `scope_kind personal\|company`, `scope_id`, `kind`, `connection_id`, `consent jsonb`, `status`, `cursor`, `last_sync_at`, `acl_status`, `acl_synced_at`, `item_count`, `error_code`, `owner_member_id`, `forget_after`, `revision` |
| `brain_items` | `id`, `source_id` FK, `scope_id`, `external_id` (UNIQUE per source), `kind`, `title`, `body` ≤ 64 KiB, `path`, `permalink`, `computer_id`, `occurred_at`, `content_hash`, `acl_principals text[]`, `space_id`, `google_origin bool` (S-6), `search tsvector` GENERATED (title A, body B), `deleted_at`; GIN(search) and GIN(acl_principals) WHERE `deleted_at IS NULL` |
| `brain_links` | PK(`from_item_id`, `kind`, `to_target`), `to_item_id` nullable; kind `wikilink\|mention\|unlinked\|derived` |
| `brain_entities` | `id`, `kind person\|subscription\|event\|important_date\|chore\|recurring`, `status candidate\|confirmed\|dismissed`, `data jsonb` (Zod per kind), `note_path`, `evidence jsonb` (≤ 8 item refs), `revision`, `deleted_at` |
| `brain_captures` | `id`, UNIQUE(`owner_id`, `client_capture_id`), `channel`, `text` ≤ 8 KiB, `target_path`, `status` |
| `brain_onboarding_sessions` | `id`, partial UNIQUE active per owner, `stage`, `noted jsonb`, `revision`, `expires_at` |
| `brain_suggestions` | `id`, `session_id`, `kind app\|routine\|rabbit`, `payload`, `status`, `undo_until` |
| `brain_jobs` | `id`, `source_id`, `kind sync\|acl_sync\|extract\|forget\|reindex`, `lease_until`, `attempts`, `run_after`; partial UNIQUE pending per (source, kind) |
| `brain_events` | `seq bigserial`, `owner_id`, `type`, `payload` ≤ 4 KiB |
| `brain_provider_identities` | (`scope_id`, `member_id`, `provider`) PK, `principals text[]`, `synced_at` |
| `brain_query_audit`, `brain_access_requests`, `brain_erased_captures` | as C-7, C-6, existing replay fence |

Chats and files are **federated** (chat FTS, `fileSearch` per computer), not copied, so deletion stays owned by their source. Results merge with reciprocal-rank fusion.

**Write rules** (Mandatory Code Patterns): captures use `INSERT … ON CONFLICT (owner_id, client_capture_id) DO NOTHING` then select the existing row; access requests have UNIQUE(asker, space_id) WHERE open, with the same pattern; items upsert on (`source_id`, `external_id`) with `ON CONFLICT … DO UPDATE WHERE content_hash IS DISTINCT FROM excluded.content_hash`. Every multi-row change (confirm learned, forget batch, suggestion decision + placement, link-all per note, rename rewrite index update) runs in one transaction. Optimistic writes carry `WHERE revision = :base` in the `UPDATE` itself.

**Migrations:** `brain_schema_migrations` holds ordered, idempotent steps under one advisory lock. Each stack layer adds only the tables it uses (7A-L1: settings, sources, items, links, events; later layers add theirs), so no layer ships unused schema.

**Expand → migrate → contract** for the existing Company Brain:
- **Release N (expand + migrate, 7D-L1):** create the company `brain_*` tables; `CompanyBrainService` dual-writes; boot backfills `company_brain_*` → `brain_*` with `ON CONFLICT DO NOTHING`; reads use the new tables behind `studio_v2_brain`, falling back to the old ones. This is safe in one release because older bundles never read the new tables.
- **Release N+1 (contract reads, 7E-L2):** reads of the old tables stop; dual-write continues, so rolling back to N or N-1 loses nothing.
- **Release N+2 (drop, 7E-L3):** stop dual-writing and drop the old tables, once N+1 is on the stable fleet and no live host bundle older than N+1 remains.

Every bundle in the window keeps working because the tables it reads still receive every write.

## 7. Contracts, API, SDK, events

- **Zod:** `packages/contracts/src/brain/{vault,search,ask,capture,sources,entities,onboarding,company,events}.ts`, exported as subpath `@matrix-os/contracts/brain`. Main types: `BrainCitation`, `BrainSearchRequest/Response`, `BrainAskRequest/Result {status: answered|ungrounded|no_sources|no_route|refused_hidden}`, `BrainNote {path, content, etag}`, `BrainCaptureInput`, `BrainGraph` (≤ 2,000 nodes, ≤ 8,000 edges), `BrainSource`, `BrainConsent`, `BrainEntity` (discriminated union on `kind`), `BrainOnboardingState`, `CompanyBrainHome`, `ConnectorHealth`, `BrainEvent`.
- **OpenAPI paths** (registered through WS-2's generator):
  - Personal `/api/brain/…`:
    - `vault/tree`, `notes` (GET/PUT/DELETE), `notes/move`, `notes/backlinks`, `notes/link-mentions`
    - `graph`, `daily/:date`, `captures`, `search`, `ask`
    - `sources`, `sources/:id/consent`, `sources/:id/forget-preview`, `sources/:id/forget`, `sources/:id/forget/undo`
    - `pause`, `resume`
    - `entities`, `entities/:id`, `entities/:id/{confirm,dismiss}`
    - `onboarding`, `onboarding/{answers,noted,learned/confirm,suggestions/:id/decision,complete}`
    - `events?after=`
  - Company `/api/brain/company/:scopeId/…`: `home`, `ask`, `search`, `items/:itemId`, `connectors` (+`/:id`, `/:id/resync`), `access-requests`, `audit`.
  - Internal: `POST /api/internal/brain/captures` (platform-signed, used by WS-13), `POST /api/internal/brain/mcp` (platform-forwarded MCP).
- **SDK** `@matrix-os/client/brain`:
  - `brain.vault.{tree,read,write,move,remove}`, `brain.notes.{backlinks,linkMentions}`, `brain.graph.get`, `brain.daily.get`
  - `brain.captures.create`, `brain.search`, `brain.ask`
  - `brain.sources.{list,connect,updateConsent,forgetPreview,forget,undoForget}`, `brain.{pause,resume}`
  - `brain.entities.{list,update,confirm,dismiss}`
  - `brain.onboarding.{get,start,answer,updateNoted,confirmLearned,decide,complete}`
  - `brain.events.subscribe(after)`
  - `companyBrain.{home,ask,search,getItem,connectors.*,accessRequests.create,audit.list}`
- **Events:** `brain.note.changed`, `brain.capture.saved`, `brain.source.status`, `brain.entity.changed`, `brain.onboarding.stage`, `brain.paused`, `company_brain.connector.health`.
- **App bridge:** `window.MatrixOS.brain.{entities.list,entities.update,captures.create,notes.open}` through `/api/bridge/capabilities` kinds `brain.*`, gated by manifest `"brain": ["people:read", …]`, and first-party trust in v1.

## 8. Security architecture

| Route group | Auth | Authority |
|---|---|---|
| `/api/brain/*` (personal) | `requireRequestPrincipal`; `dev-default` rejected | Principal = computer owner |
| `/api/brain/company/:scopeId/{home,ask,search,items,access-requests}` | Platform-verified member principal on the brain host computer (spec 540 collaboration path); `dev-default` rejected | Current org member of the scope (collaboration authority, fresh per request) |
| `/api/brain/company/:scopeId/{connectors,audit}` | Principal | Org admin |
| `/api/internal/brain/captures` | Platform HMAC (path, body, timestamp) | Verified channel link → owner |
| `/api/internal/brain/mcp` and `/mcp/org/:org` | WS-2 scoped token via `verifyScopedToken` + platform identity proof | Token owner's membership ∩ token scopes |
| `/api/bridge/capabilities` `brain.*` | App session | Manifest `brain` grants ∩ policy |
| Legacy `/api/company-brain/scopes/*` | Unchanged until contract | Unchanged |

- **Validation:** Zod on every body, param and query (`scopeId`, `itemId`, `id` as UUIDs; `date` as `YYYY-MM-DD`; `after` as a non-negative bigint; search `q` ≤ 500 chars, passed only as a bound parameter to `websearch_to_tsquery`; `limit` ≤ 50; cursors opaque and signed). Action endpoints (`entities/:id`, `onboarding/*`, `suggestions/:id/decision`) take a Zod discriminated union keyed by `kind`/`type`, never a generic record. Vault paths go through `resolveWithinHome` constrained to the `brain/` prefix: `.md` only, no symlinks (`lstat`), ≤ 255 bytes per segment.
- **Body limits (`bodyLimit`):** note PUT 1.1 MiB; ask 8 KiB; capture 16 KiB; others 16 KiB; DELETE 1 KiB; internal MCP forward 1 MiB.
- **Rate limits** (bounded per-key token buckets, ≤ 10k keys, LRU): capture 120/min per owner; Ask 20/min per asker; company Ask 30/min per asker and 600/min per scope; MCP 60/min per token; access requests 10/day per asker.
- **Content handling:** note, mail and connector text is untrusted data, framed as such in prompts. Ask has no tools. Permalinks must be credential-free HTTPS and are rendered, never fetched server-side. Connectors call only fixed provider hosts through the platform integration proxy (`bounded-proxy-transport`) with `AbortSignal.timeout(10_000)`. There is no server-side fetch of a user-controlled URL in v1; any later one must use the SSRF guard with `redirect: "error"`.
- **Credential handling:** no provider secret is stored on the VPS. Google goes through the google-data managed credentials; Notion, Linear, GitHub, Drive, HubSpot through the platform-owned integration proxy; Slack through WS-13. MCP token secrets are shown once and stored hashed by WS-2. Internal routes verify the platform HMAC with a ±5 min timestamp window and a replay cache (≤ 10k entries, 10 min TTL). No secret appears in a URL, log line or error.
- **Error policy:** typed `BrainError` codes (`not_found`, `forbidden`, `conflict`, `capacity`, `paused`, `unavailable`) map to generic bodies through one mapper; no route throws a raw `Response`. No provider names, raw errors, paths or Zod issues reach the client. Misconfiguration (missing pool, registry or proxy config) returns 503 `unavailable`, never 404. Catch blocks check error type; a DB or timeout error is never reported as "not found".
- **Client:** the UI allowlists error codes for display and falls back to a generic message for anything else.

**Third-party data flow** (quality-gates §4):

| Data | Leaves the computer to | When |
|---|---|---|
| ≤ 8 answer snippets (≤ 1,200 chars each) + question | the person's chosen Ask route (or Matrix AI relay when that is the chosen route) | Ask, after S-6 authorization for Google-origin snippets |
| Onboarding utterance text (≤ 4 KiB/turn) | chosen route, else Matrix AI onboarding route | O-2 |
| Voice audio | only if WS-14 reports cloud STT, and then the copy says so | O-1 |
| Company Ask snippets | the org's chosen route | C-4 |
| Provider API calls (list/get only) | Google, Notion, Linear, GitHub, Drive, HubSpot, Slack via the platform proxy | sync jobs |
| PostHog events | PostHog (first-party relay), with counts and booleans only, never text or titles | X-5 |

## 9. Integration wiring, flags, failure modes

- **Startup:** `startup/brain.ts` (`startBrain({app, kysely, homePath, flags, ports})`, all dependencies injected, no `globalThis`) runs, in order:
  1. `bootstrapBrainDatabase(kysely)` (advisory lock, ordered migrations);
  2. `new BrainEventBus({kysely, maxSubscribersPerOwner: 32, maxSubscribers: 256})`;
  3. Construct `VaultService` with `withOwnerFileMutation`, `withOwnerFilePublishLock` and the event bus, then run the boot temp-file sweep (P-1). The first guard orders in-process vault operations. The per-path publish lock is shared with sync. Revalidate each source and destination under its publish lock before changing the file. Check `lock.assertHeld()` immediately before each rename, link or unlink. Expired and busy locks return a retryable error. A changed version returns a conflict and preserves the newer file. Acquire multiple path locks in sorted order and keep network calls and large writes outside them;
  4. `new VaultWatcher({root: ~/brain, ...})`: a dedicated chokidar instance with native events (`usePolling: false`), falling back to 5 s polling on `ENOSPC`/watch-limit errors and reporting that as a degraded footer state; reconcile runs with `fs/promises` only;
  5. `new BrainJobRunner({kysely, leaseMs: 60_000, concurrency})`, which resumes expired leases and overdue forgets;
  6. route factories for personal, company and internal routes, mounted with one line in `server.ts`. Every request passes WS-2 `featureGate` first, so with the flags off they answer 503 `unavailable` (2780 interfaces), never 404.
  A failure in steps 1–5 logs the cause, mounts routes that return 503 `unavailable`, and never blocks gateway start. Adding the mount line is a net LOC decrease, because the demo mount (4 lines) is removed in the same PR. Shutdown, in order: stop accepting (503), drain SSE subscribers with a `shutdown` event, stop the job runner (wait ≤ 10 s for leases, then release them), close the watcher, clear timers; the gateway's pool owner closes the DB.
- **Config injection:** flags come from WS-2's program flag reader; `PLATFORM_INTERNAL_URL` and the existing `UPGRADE_TOKEN`/`MATRIX_HANDLE` for the integration proxy and internal HMAC; no new env secrets. Kernel tools reach Brain through IPC (`memory_search` → `BrainSearchPort`, landed by WS-5), resolved at registration time.
- **Flags:** `studio_v2` && `studio_v2_brain` gate the UI and routes through WS-2 `featureGate`; with a flag off the routes return 503 `unavailable`, never 404. Sub-flags: `brain_company`, `brain_her`, `brain_personal_apps`, `brain_travel_time`, `brain_chores_sharing`. Kill switches: `brain_ingest_kill` (all workers stop) and `brain_company_answers_kill`.
- **Consumes:**

  | WS | Interfaces |
  |---|---|
  | WS-1 | `TerminalTranscriptReader.readCommitted(tabRef, sinceSeq, maxBytes)` |
  | WS-2 | `@matrix-os/client` base, OpenAPI registry, `tokens.create` / `verifyScopedToken`, Matrix Core MCP `registerCoreMcpServers` (tools are `PUBLIC_API_BINDINGS` lines with `mcp.server`), program flag reader |
  | WS-3 | `registerRailItem`, per-computer client `clientFor(computerId)` (over WS-2 `client.computer(slot)`), `packages/ui` primitives (VirtualList, Toast-with-Undo), `registerStudioCommand` |
  | WS-5 | `client.chats.search`, `MemoryPort`, Memory view link (spec 2783) |
  | WS-6 | `client.rabbits.drafts.{create,hatch}`, `client.rabbits.routine.updateSchedule`, a rabbit task run for message drafts, Pip identity |
  | WS-8 | retire or redirect the App Gallery `subscriptions`/`people` templates (A-8) |
  | WS-9 | per-computer `files.search`, `__brain__` render slot, Electron global-shortcut registry, Desktop placement API, Browser visit signal (A-1, optional) |
  | WS-10 (Wave 3) | `calendar.createEvent`, `mail.open(ref)`; until it lands, "Add to calendar" is hidden and "Found in mail" rows offer "Open mail" only |
  | WS-11 (Wave 3) | org membership/roles, brain host computer, notifications for access requests, app sharing (Chores, sub-flag `brain_chores_sharing`) |
  | WS-13 (2795) | Slack envelope + transient `channelMembers`, Telegram/WhatsApp → `BrainCapturePort` |
  | WS-14 | `voice.sessions.open(opts) → VoiceSessionHandle` (STT, TTS, level stream; spec 2791) |
  | WS-15 | first-run door after L4.4, Settings → Brain host, `freeOnboardingAllowance` |
  | WS-16 | Gmail live check (ENG-637), Google verification (ENG-638) |
  | WS-17 | mobile surfaces |

- **Produces:** `@matrix-os/contracts/brain`, `@matrix-os/client/brain`, `BrainSearchPort` (for WS-5 Chat and the kernel `memory_search`), `BrainCapturePort`, `brain.daily.get` and `brain.entities.list` (for WS-6 routines), MCP tools `brain.search`/`brain.ask`/`brain.fetch_source`, `CompanyBrainService.{retrieveForRun(audience),verifyEvidence,captureMatrixMessage({kind,text,channelId,ts})}` (for WS-13), and the `BrainSettingsPanel` component (for WS-15). Each produced interface is a Zod contract in `@matrix-os/contracts/brain` with a producer→consumer test in the consuming workstream's lane.

**Failure modes**
- **Provider timeouts:** 10 s per call; leases 60 s; ≤ 8 attempts with exponential backoff, then `error` with a visible Retry.
- **Concurrency:**
  - vault writes take the owner file lock (stat + rename only) and check `etag`;
  - two editors: the second save gets 409;
  - the indexer reconciles from file content, so it is idempotent;
  - capture appends take the lock and retry ≤ 3 times on an `etag` race.
- **Crash recovery:** jobs resume from `cursor` after the lease expires. The onboarding session resumes at its stage. A forget with `forget_after` in the past is completed by the runner at boot; a forget is marked `forgetting` in the same transaction that starts it, so a crash between batches resumes, and the provider revoke runs after the last batch (retried on failure, shown as "Access not yet revoked · Retry"). On boot the watcher reconciles with an async stat scan in batches of 200, yielding between batches. Note writes are temp-file + rename, so a crash never leaves a half-written note.
- **Acceptable orphan states:** a captured file append whose DB row write failed is reconciled by the indexer from file content; a confirmed entity whose person note `wx` failed stays confirmed with `note_path = null` and a "Create note" action; a hatched rabbit whose routine schedule failed leaves the session at C7 (O-6).
- **Offline and reconnect:** the capture queue replays by `clientCaptureId`. Events resume from `seq`; if the cursor has fallen out of retention, the client refetches the snapshot. Other computers are probed per search, not cached as online.
- **Ask failures:**
  - model timeout (30 s) → sources stay visible, with "Answer timed out · Retry";
  - credit exhausted → Q-6.

## 10. Resources and performance

- **Caps:**
  - Vault: files are indexed up to 1 MiB (larger ones by title only); ≤ 50,000 files ("Index limit reached" banner beyond); ≤ 2,000 links per note.
  - Items: ≤ 500k personal, ≤ 2M and 4 GiB of text per company scope.
  - Responses: search pages ≤ 50; graph ≤ 2,000 nodes and 8,000 edges, with an "N more hidden" count.
  - Capture: 120/min per owner.
  - Watcher: debounce map ≤ 10k paths; overflow sets a full-rescan flag.
  - Search: fan-out ≤ 8 computers at 800 ms each; LRU cache of 256 entries, 30 s TTL.
  - Subscribers: SSE ≤ 32 per owner, with a 60 s stale sweep.
  - Retention: `brain_events` 24 h or 10k rows, swept every 10 min; audit 90 days.
  - Workers: concurrency 2 personal, 4 company.
  - Rate-limit buckets and the HMAC replay cache: ≤ 10k keys each, LRU/TTL eviction, timers cleared on shutdown.
  - Offline capture queue (client): ≤ 200 entries in IndexedDB (Web/Electron), oldest kept, new captures refused with a visible message at the cap.
  - Trash cleanup reuses `trash.ts`. The only temp files are note-write temps, removed on rename and swept at boot (P-1).

| Budget | Target | CI measurement |
|---|---|---|
| Brain view open from rail (warm) | < 100 ms | Playwright trace |
| Capture overlay, toasts, Ask sources | CLS = 0 | Playwright layout-shift observer |
| Note open (warm) | ≤ 100 ms | Playwright trace, 5k-note fixture vault |
| Editor input-to-paint | < 50 ms | Playwright Event Timing |
| Search, server p95 | ≤ 300 ms at 100k items | Vitest bench on the CI Postgres service |
| Search, first paint | ≤ 400 ms | Playwright |
| Ask: sources visible | ≤ 500 ms | Playwright, stub model |
| Ask: pipeline overhead | ≤ 600 ms excluding the model | Vitest bench |
| Graph | 2k nodes, no long task > 50 ms, layout settles ≤ 1.5 s | Playwright long-task observer |
| Capture overlay | ≤ 100 ms from hotkey (pre-warmed window) | Electron Playwright |
| Capture persist p95 | ≤ 150 ms | Vitest |
| Edit through the API searchable | ≤ 1 s p95 (indexed in the write path) | Vitest integration on CI Postgres |
| External edit (sync, terminal) searchable | ≤ 2 s p95 native events; ≤ 7 s in polling fallback | Vitest integration with the real watcher |
| Vault tree | 10k rows at 60 fps | Playwright frame sampler |
| Company search p95 | ≤ 800 ms | 50k items per PR, 1M nightly |
| Onboarding machine time (C3 connect → C5 shown) | ≤ 3 min on the fixture (2k mails, 300 events, 400 contacts) | e2e with fixture connectors; the human "under 10 min" gate is measured in dogfood via `brain_onboarding_stage` |

Measurement: benches run 5 iterations and compare the median to the baseline stored on `main` (`tests/perf/brain/baseline.json`, updated only by a reviewed PR). A regression beyond 10 % fails the PR; a missing baseline or zero executed benches fails the lane.

## 11. Surface matrix

Target state per surface; each cell becomes "pass" only with the named test and live evidence (an unverified "pass" is the banned vacuous success).

| Surface | UI | Behavior | State/recovery | Tests | Evidence |
|---|---|---|---|---|---|
| Web Canvas | required (`__brain__` in `CanvasWindow.tsx`) | all personal + company features; capture via in-app ⌘⇧Space | required | §12 journeys 3–5 run on Web Canvas too | preview VPS |
| Web Desktop | required | all | required | all §12 journeys | preview VPS |
| Electron Desktop | required (visual reference) | all + OS-wide ⌘⇧Space | required | all §12 journeys | Mac |
| Web Mobile | via WS-17 | capture, search, Ask, daily note, personal apps, company Ask, Pause/Forget/privacy page, Her onboarding (typed + voice where the browser allows) | required | WS-17 lane on `@matrix-os/client/brain` | WS-17 |
| Native Mobile | via WS-17 | same + share-sheet capture and voice Her onboarding | required | WS-17 lane | device |

Recorded parity exceptions (rationale; reviewer approval recorded in the PR):
- the global ⌘⇧Space works across the OS on Electron only, because browsers cannot register OS-wide shortcuts; Web uses an in-app shortcut and the rail button;
- phones (< 600 px) show the graph as a "Linked notes" list, because a 2k-node force graph is unusable at that size; vault editing is single-pane;
- company-brain admin (B5 connectors, B3 MCP tokens) is Web Desktop / Electron / Web Canvas only, because the B3 configs are for desktop agents and B5 is a wide admin table; mobile shows a read-only health summary;
- section 74 has no mobile frames, so WS-17 designs them from these requirements.
- **No exception** for privacy controls: Pause, Forget and the privacy page must be reachable on all five surfaces ("every source can be paused or forgotten" is a J12 gate).

## 12. Acceptance: journey e2e (Playwright, Web Desktop + Electron)

Every journey runs against the real gateway, real owner Postgres and the real vault watcher; only providers are fixtures (recorded responses validated by the production Zod schemas), and the model is a stub route behind the real app-AI runtime. Every lane asserts ≥ 1 executed test and fails on skips or missing config.

| # | Test | Actor, start | Action | Observable completion | Failure / recovery | Authority / data boundary | Frames |
|---|---|---|---|---|---|---|---|
| 1 | `brain-her.e2e` | new owner, empty vault | C1..C8 with fixture Gmail/Calendar/Contacts | Desktop shows exactly the accepted apps; C8 counts equal DB rows | reload at C4 and C6 resumes the stage; hatch failure → C7 "Try again" | no source content sent to a model during onboarding (S-7, asserted on the stub route) | L6.3, C1–C8, C12, D7 |
| 2 | `brain-privacy.e2e` | owner with Gmail connected | Pause during C4 → resume; Forget Gmail → Undo in 5 s → Forget again | counts in dialog equal deleted rows; Google provenance copies purged; revoke called | crash mid-forget (kill runner) resumes at boot | person-note user text survives forget | C9–C11 |
| 3 | `brain-vault.e2e` | owner, 50-note fixture | create, link, backlinks, Link all, rename, delete + undo, graph ring, dark | files on disk and index agree after each step | two tabs edit one note → 409 keeps local text | path traversal and symlink writes rejected | A1, A2, A7 |
| 4 | `brain-capture.e2e` | owner | ⌘⇧Space → toast → Undo; ⌘⏎ → Ask; offline capture | daily note contains the capture exactly once | offline replay after reconnect is idempotent | internal capture route rejects bad HMAC | A3, A4 |
| 5 | `brain-search-ask.e2e` | owner, mixed fixture incl. Gmail | "passport" across all types; Ask instead; Ask | 5 citations, each opens its source; true counts | no match → no model call; model timeout keeps sources; one computer offline → chip, no "all searched" | Google-origin snippets dropped when the route is denied (S-6) | A5, A6 |
| 6 | `company-brain.e2e` | admin + 2 members | connect fixture Notion/Linear/Drive; members ask | each member sees only accessible sources; hidden count without titles | Drive ACL failure pauses only Drive; refusal + access request | audit has the question, not hidden IDs; prompt never contains hidden text | B1, B2, B5–B7 |
| 7 | `company-mcp.e2e` | member with scoped token | `search`/`ask`/`fetch_source` through the real platform forward | results limited to token scope ∩ member access | revoked/expired token rejected on next call | out-of-scope space denied | B3 |
| 8 | `slack-matrix.e2e` | org with fixture Slack | mention in a channel with a thread | cited, channel-safe answer | > 500 members → org-wide sources only | DB holds mention + reply (+ later thread replies), no pre-reply thread text, no member list | B4, B8 |
| 9 | `personal-apps.e2e` | owner after journey 1 | D1–D6, D8 core actions and reminders | rows persist and survive reload; reminders fire once | Gmail not connected → limited mode; missing WS-6 C6 → Pip draft action hidden and manual actions available | bridge denies an app without a `brain` grant | D1–D6, D8 in Wave 2 |
| 9b | `personal-apps-pip.e2e` | owner after journey 9 with the real WS-6 C6 task port | Request a Pip draft and review it | draft appears in review and stays unsent until explicit confirmation | task unavailable → existing manual action remains available | no send call before review and confirmation | WS-6 C6 in Wave 3 |

## 13. Dead code removed

- `packages/gateway/src/onboarding/company-brain-readiness.ts`, `onboarding/company-brain-routes.ts`, their imports and mount at `server.ts:146-147,675,1264`, `tests/gateway/company-brain-readiness.test.ts`, and the readiness mocks/"Company brain" case in `tests/e2e/onboarding-activation.spec.ts` (295–340, 363–365).
- The Slack thread capture (`slack/company-service.ts:178` `capturedText += …`; line 177 keeps thread text for the run only) and provenance `slack_thread`, contracted to `slack_matrix_message`. WS-13 (spec 2795) edits the transport and scrubs stored rows; WS-7 adds `captureMatrixMessage` and narrows the API.
- `company_brain_*` tables, in the contract phase.
- **Candidates owned elsewhere, with evidence:**
  - kernel SQLite memory (`memory.ts`, `memory-search.ts`, the Drizzle `memories` table) → WS-5, after `memory_search` delegates to `BrainSearchPort`;
  - `/ws/onboarding` Gemini Live interview (`onboarding/state-machine.ts`, `gemini-live.ts`), superseded by Her → WS-15/WS-14;
  - the `company_brain` onboarding goal/gate (`readiness-service.ts:32-96`, always `unknown`) → WS-15.
- `specs/114-personal-brain-mail` is marked superseded (its mail scope moves to WS-10).

## 14. Quality bar: zero bugs, fidelity, kill switches

- **Zero-bug policy:** a Brain bug found in the dev build is fixed within 2 days (high) or 7 days (low), or marked won't-fix with a reason. While a high Brain bug is open, WS-7 starts no new layer. Privacy bugs (data shown or sent beyond S-5/C-4/C-11) are always high.
- **Design fidelity:** every UI PR names its node ids from §3 and attaches a side-by-side capture per frame, light and dark where a dark frame exists (A7, B7, C12, D8), checked by an agent and then by a human.
- **Kill switches / rollback:** `studio_v2_brain` (all), `brain_company`, `brain_her`, `brain_personal_apps`, `brain_travel_time`, `brain_chores_sharing`, `brain_ingest_kill`, `brain_company_answers_kill`. Rollback is a flag flip; no flag flip deletes data.
- **Observability:** the X-5 events plus a WS-7 SLO dashboard: Ask grounded rate, search p95, ingest lag per source, forget completion time, onboarding stage funnel.

## 15. Risks and open questions for Hamed

1. Company brain host: v1 runs on the org's designated brain computer, owner-hosted as in spec 540, until the WS-11 org runtime exists. Is that acceptable given Principle I?
2. Search is FTS only in v1 (no pgvector on VPS Postgres). Semantic search is a later item. OK?
3. C9 copy: "Index lives on your Matrix computer" instead of `~/brain/.index`.
4. B6 reveals the hidden space's name and owner: keep the default on?
5. Terminals as a source: opt-in (recommended), or on by default?
6. Onboarding analysis is free on Matrix AI (ENG-369). What is the per-user cap? $0.10 proposed.
7. "Leave by" travel time needs a maps provider: choose one, or ship behind `brain_travel_time` off?
8. Keep Notes (app tables) next to the vault (D7 shows both), indexed as a source, or migrate it into the vault later?
9. Should the stale memory stack #2173–#2192 and #2143 be closed as superseded?
10. Gmail restricted-scope verification (ENG-638) blocks Subscriptions-from-mail for general users. Until it lands, Gmail is limited to test users.
11. GTM pauses the Company Brain, while the program keeps it. Ship `brain_company` dark for launch?
12. C9 says data is "never sent to Matrix's shared servers", but Ask with Matrix AI as the chosen route, and O-2's free Matrix AI onboarding route, both pass through the Matrix AI relay. Reword C9 to "never stored on Matrix's shared servers" and name the route, or keep onboarding off Matrix AI unless chosen? (Recommended: reword and name the route.)
13. Subscriptions "Last used" needs a usage signal. Allow the WS-9 Browser visit signal (opt-in), or ship with mail signals + manual only?
14. App Gallery already ships `subscriptions` and `people` templates. Retire them in favour of the Brain apps (recommended), or keep both with the Brain apps under `brain-subscriptions`/`brain-people`?
15. B6 says "Matrix checks access in the source tool every time"; in v1 that is true only for live-rechecked sources (C-4). Change the copy, or require a live check for every cited source (slower, needs every asker to link each tool)?
16. B4/B5/B8 say Matrix stores "threads Matrix is in". This spec reads that as replies after Matrix's first reply in that thread, and drops earlier thread history. Correct?
17. Org identity mapping (C-4): accept provider-reported verified emails on the org's verified domain as an identity, or require every member to link each tool by OAuth?


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Renamed (consumed):** `forComputer(slot)` → WS-3 `clientFor(computerId)` over WS-2 `client.computer(slot)`; `registerCommand` → `registerStudioCommand`; `registerMcpTools` → `registerCoreMcpServers` (tools are `PUBLIC_API_BINDINGS` lines with `mcp.server`); `fileSearch` → WS-9 `files.search`; the "Electron global-shortcut registry" is WS-14 `registerGlobalShortcut` (B3); `freeOnboardingAllowance` → the WS-16 campaign claim API with campaign `her_onboarding` (amount in open question 22).
- **Flags:** a disabled gate answers 503 `unavailable` (WS-2 F1), not 404 `feature_disabled`.
- **Added to Produces:** the Her onboarding step registry `registerOnboardingStep` (7B-L2) and `brain.onboarding.learnFromImport({ jobId })` (7B-L4), both for WS-16 D1/D4.
- **Now produced by others:** WS-10 `calendar.createEvent` and `mail.open(ref)` (2788 "Produced"); WS-14 interview mode takes an opaque `briefId` (D1), which breaks the WS-7 ↔ WS-14 cycle.
- **Waves:** WS-13 Stack A (Slack transport fix and scrub) moves to Wave 1, so 7D-L1 (Wave 2) has its transport.
- **Ownership:** WS-7 owns `gateway/src/onboarding/**` except `gemini-live.ts` (WS-14 contract step).
