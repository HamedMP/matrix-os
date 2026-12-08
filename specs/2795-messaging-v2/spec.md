# 2795: Messaging v2 (Studio v2 WS-13)

Status: Draft · Owner: Hamed · Ticket: ENG-769 (parent ENG-756) · Related: ENG-535, ENG-85, ENG-746–755, ENG-126, ENG-372, ENG-703, ENG-734 · Design: Figma `USFVlYYFZ3WKJBAzFZSceC`, sections 61 and 62 (+ 3g.3) · Amends specs 540, 546 and 2701 (see "Amendment notes"; those specs are not rewritten)

## Goal and users

Talk to your rabbit from the apps you already use, and keep your own chats in Matrix:

- **Employees and admins** mention @Matrix in Slack. Four routes decide which computer runs the request and as whom. Matrix stores only the messages sent to it.
- **Individuals** text or voice-note their rabbit on WhatsApp (EU/EEA numbers first, behind a kill switch) or Telegram (everywhere). The rabbit can message first and asks for approval through links.
- **Allowlisted owners** link their own WhatsApp, Telegram and LinkedIn accounts through the shared bridge (ENG-535) and read or reply to them in Matrix.

Done when boards 61 and 62 pass as e2e journeys, and the storage audit (R-S8) shows zero stored Slack messages that were not sent to Matrix.

## Verified baseline (code wins over the gap reports)

- **Slack routes 1 and 2 exist, and are off in production.**
  - Platform routing: `packages/platform/src/slack/routes.ts:150-214`.
  - Home company service: `packages/gateway/src/slack/company-service.ts`.
  - Personal DM service: `packages/gateway/src/slack/personal-service.ts`.
  - Today the router silently drops unlinked senders (`routes.ts:180`) and mentions in unbound channels (`routes.ts:182`). Only the literal DM text `connect` starts linking (`routes.ts:170-178`).
  - Only `app_mention` and DM `message` events are admitted (`routes.ts:154`). A reply in a Matrix thread without an @mention is never received, so "a thread it is in" (42.0, B8 copy) is not handled today (Q11).
  - Thread context is read through the platform route `POST /internal/slack/context` (`platform/src/slack/context-routes.ts`): at most 20 messages and 16 KiB, never persisted on the platform. That transient path is kept.
  - Platform Slack tables are created at startup by `CREATE TABLE IF NOT EXISTS` in `platform/src/slack/database.ts:24-68`, not by the migration runner.
- **Compliance defect:** fetched Slack thread context is stored today.
  - The context is appended to `request_text` (`company-service.ts:170-183`).
  - `request_text` is persisted in `slack_company_inbox` (`slack/repository.ts:71`).
  - It is submitted as the canonical Chat user turn (`company-service.ts:213`).
  - It is captured into the Company Brain as `capturedText` (`company-service.ts:178,189-193`; `company-brain/service.ts:203-219`).
- **WhatsApp is text only.**
  - Other message types get a fixed reply (`platform/src/whatsapp/service.ts:167`).
  - EEA eligibility already exists (`whatsapp/config.ts:42-56`).
  - The only runtime switch is the env config: unset disables the feature, and there is no PostHog kill switch.
  - Linking is URL-first: the user messages first, gets a link, and a code is then sent to WhatsApp (spec 546 U1).
  - When a run needs approval, the reply today is only "Your Matrix agent needs your attention. Open this Chat to continue" plus the Chat URL (`whatsapp/service.ts:151-152`). There are no in-chat buttons.
  - The platform reaches the owner gateway through `whatsapp/agent-client.ts` (public `/api/chats/*` routes, 10 s timeout, `redirect: "error"`). R-W7 reuses this client for approval decisions.
  - The migration is registered in `platform/src/database/run-migrations.ts:18-19` with a fingerprint file (`whatsapp-migration-revision.ts`), not in `migrate.ts`.
- **Settings today:** `shell/src/components/settings/sections/MessagingSection.tsx` renders only `WhatsAppSettingsPanel`. A self-hosted runtime shows "WhatsApp connection settings are available in your hosted Matrix account."
- **Not on main yet:** `packages/client` (`@matrix-os/client`, WS-2 wave 0). Every SDK item below waits for it.
- **Shared-file budgets:** `gateway/src/server.ts` is 1,970 lines (the `large-file` check fails past 2,000), and `platform/src/platform-startup.ts` is 1,556 lines.
- **Telegram exists only as a legacy bring-your-own bot.** `gateway/src/channels/telegram.ts` runs on the old `dispatcher` with the file-based `ConversationStore` and `system/sessions.json` (`startup/channels.ts:73-120`), not the canonical Chat. It is configured only through the hidden Settings "channels" section (`shell/src/components/Settings.tsx:90-96`).
- **Bridge:** native stack #3552–#3558 plus #4068 (8 layers, above the program's 6-layer rule but within the repo's 10-layer maximum; it predates the program) is open and ready except for human approval and live UI evidence.
  - Bridge host hardening tickets ENG-748 (credential rotation), ENG-749 (backups that keep revoked tokens revoked) and ENG-751 (media quota) are open and were missing from this spec. They join R-B2.
  - Hamed signed off the Principle I exception on 2026-12-07, for allowlisted owners in phase 0.
  - The spec lives on a branch at `specs/2701-shared-messaging-bridge/`, and that number collides with `specs/2701-herdr-self-host` on main (see Q7).
- **The ENG-85 stack #3609–#3617 persists "shortened Slack excerpts" from enrolled channels** (#3609 body), which conflicts with the storage decision. #2333 (Brain Slack bridge source) is closed.
- **Voice:**
  - Gateway STT and TTS exist (`gateway/src/voice/stt/whisper.ts`, `tts/*`).
  - Platform speech accepts PCM WAV only (`platform/src/speech/DOMAIN.md:23`).
  - WhatsApp and Telegram voice notes are OGG/Opus.
  - WS-14 (spec 2791 SY-1) adds `speech:synthesize` (≤ 2,000 chars → Opus or MP3). No workstream owns OGG/Opus **transcription**: 2791 has no OGG input item (Q13).

## Scope by Figma frame

| Frame (node id) | Requirement |
|---|---|
Every frame in section 61 (`3142:108007`) and section 62 (`3142:108011`) is listed (checked with `get_metadata` on 2026-12-07).

| Frame (node id) | Requirement |
|---|---|
| 61 section 3142:108007 · header 3142:108008 · 41.0 decision table 3140:86585 (table 3140:86581, rows 3140:86560/86565/86570/86575/86580, region note 3158:148767) · note 3140:86588 | R-W1, R-W2, R-W9 |
| 41.1 onboarding by phone number 3140:86930 (phone 3140:86613: greeting 3140:86598, code 3140:86601, linked 3140:86604; settings 3140:86651, WhatsApp group 3140:86650 with rows Phone number 3140:86614, Link code 3140:86625, Voice notes 3140:86634, Matrix can message first 3140:86640) · note 3140:86936 | R-W3, R-W4, R-U2 |
| 41.2 text, voice notes, messaging first 3140:87453 (phone 3140:86989: reminder 3140:86946, voice note 3140:86965, done 3140:86971, needs-you with Approve 3140:86980; Matrix 3140:87017, channel header 3140:87014) · note 3140:87459 | R-W5, R-W6, R-W7, R-W8 |
| 41.3 actions with approval links 3140:87956 (phone 3140:87499: in-chat Approve 3140:87478, "Open approval link" 3140:87490; approval page 3140:87519, card 3140:87517 with Decline 3140:87503 and "Approve $310" 3140:87509) · note 3140:87962 | R-W7 |
| 41.4 Telegram, the same conversation 3158:148770 (phone 3158:148771, header 3158:148775; Matrix 3158:148817, channel header 3158:148829) · note 3158:149305 | R-T1–R-T3, R-W8 |
| 62 section 3142:108011 · header 3142:108012 · 42.0 routing decisions 3141:87648 (table 3141:87607 rows 3141:87588/87594/87600/87606; "Every route" card 3141:87633; storage decision 3141:87643) · note 3141:87651 | R-S1–R-S8 |
| 42.1 @Matrix in an unbound channel 3141:87652 (Slack window 3141:87734: request 3141:87680, reply 3141:87726 with checklist 3141:87695, opt-in 3141:87711, teleport and spend line 3141:87719; route info 3141:87733) · note 3141:87737 | R-S3, R-S4, R-S5, R-S6, R-S9, R-S11 |
| 42.2 Settings · Messaging · Slack install and link 3141:87813 (status pill 3141:87742; Workspace group 3141:87783 rows 3141:87745/87756/87765/87771; Routes group 3141:87812 rows 3141:87784/87790/87796/87802) · note 3141:88094 | R-S1, R-S2, R-S3, R-S12, R-U3 |
| 42.3 Settings · Messaging · channels, projects and grants 3141:88153 (tabs Workspace/Channels/Spend 3141:88109, "Bind a channel" 3141:88102, table 3141:88147, "Not enabled" row 3141:88146) · note 3141:88434 | R-S10, R-U3 |
| 42.4 Settings · Messaging · Slack spend per requester 3141:88506 (month select 3141:88442, table 3141:88479, Caps group 3141:88505: default cap 3141:88485, "When a cap is reached" 3141:88493) · note 3141:88787 | R-S11, R-U3 |
| 3g.3 Settings · Messaging (section 53) 3048:11353 (Channels group 3048:11334 rows 3048:11294/11306/11318/11332; "Who can message Matrix" 3048:11352 rows 3048:11335/11343) · note 3102:57507 | R-U1, R-B1 |
| Cross-section, owned by WS-7 (the storage rule applies): B4 3160:129322, B5 3161:110165, B8 3161:111423, A4 3158:157706 | R-S8 |

**Figma conflicts.** Each is resolved here and listed in Q1–Q4 and Q11–Q12:

- 3g.3 says "Link a number with a QR code". 41.1 (newer, and matches spec 546) uses a code, so this spec follows 41.1.
- The Telegram bot is `@matrix_os_bot` in 3g.3 and `@matrix_rabbit` in 41.4.
- 3g.3 shows a Discord row that has no adapter and no decision behind it.
- The bridge ("Your chat apps") has no frame.
- Telegram requires every bot username to end in `bot`, so `@matrix_rabbit` (41.4) cannot be registered. The design log also bans "Bot" in user-facing copy. The display name can be "Matrix", but the visible `@username` must end in `bot` (Q2).
- 42.0 storage card 3141:87643 and B8 say Matrix stores "a thread it is in". Today a thread reply without @Matrix never reaches Matrix (`routes.ts:154`). This spec stores only DMs and @mentions until Q11 is answered.
- 41.1 shows Matrix greeting first ("Hi! I'm Matrix. To link this number…"). WhatsApp allows a business-initiated message only with an approved template. R-W3 therefore has the user send the code first (a `wa.me` link with the code prefilled), and the greeting is sent only as a reply to a first message that is not a code (Q1).
- 42.4 shows "When a cap is reached: Ask an admin", while the 42.1/42.0 boards and the earlier draft only refuse. R-S11 adds both behaviors (Q12).
- 42.0 row 4 and 42.2 say "AI employee"; WS-6 copy says "rabbit". This spec uses "rabbit" in Matrix copy and keeps `+<handle>` as the Slack syntax (Q2 covers naming).
- 3g.3 "Ask before acting on messages" says "Matrix confirms in Studio". R-W7 also allows in-chat approval on the phone. The copy changes to "Matrix asks before running anything a message asks for" (Q1).
- 41.4 Matrix frame 3158:148817 is named "Matrix · chat via WhatsApp" but shows Telegram. This is a layer-name slip and needs no product decision.

## Requirements

### Slack (amends 540)

- **R-S1 Routes.** An admin turns each route on or off per workspace. Every route defaults to off until the admin turns it on.

  | Route | Trigger | Runs on | As | Reply |
  |---|---|---|---|---|
  | 1 | DM | The employee's own computer | The employee | Private DM |
  | 2 | Mention in a bound channel | The project's computer | The company rabbit | Thread = one shared Chat |
  | 3 | Mention in an unbound channel | The org agent computer | `org_service:<orgId>` | Public, in the thread |
  | 4 | `@Matrix +<rabbit-handle>` | That rabbit's computer | The rabbit | In the thread |

  A disabled route answers with one fixed explanation per channel per 24 h and dispatches nothing.
- **R-S2 Unlinked sender.** The sender gets one "connect" DM per Slack user per 24 h, with a single-use link (10 min TTL).
  - The original message is held encrypted for up to 24 h (at most 3 per user) and replayed exactly once after the link completes.
  - It is deleted on replay, expiry or uninstall.
  - The admin toggle "Connect DM for unlinked people" (42.2) turns this off.
- **R-S3 Guests.** Slack Connect guests and external-shared channels are denied (unchanged from `routes.ts:153`). 42.2 shows this as a read-only "Denied" row in v1 (Q5).
- **R-S4 Progress checklist.** The first reply is posted within the ack budget (R-P2), then edited in place with `chat.update`, never reposted.
  - At most 12 items of 120 characters each.
  - At most one edit per 1.5 s, and at most 40 edits per run.
  - DMs also use `assistant.threads.setStatus`.
- **R-S5 Requester-only approvals.** Approval and opt-in buttons go through a new signed interactions webhook. A click counts only if the Slack user equals the requester's linked Slack user. Anyone else gets an ephemeral "Only <name> can approve this." A decision applies exactly once (R-X3).
  - Each prompt shows the hint "Only <first name> can click" (42.1 3141:87709).
  - Slack requires the interaction response within 3 s. The webhook verifies, records the receipt and returns 200 within that budget; the decision is relayed to the owner computer afterwards, and the prompt is edited to "Approved"/"Skipped" only after the owner confirms. A relay failure edits the prompt to "Couldn't reach Matrix. Try again" and keeps the buttons.
- **R-S6 Teleport.** Each Matrix reply includes "Open the live session in Matrix", an `/open?chat=` handoff URL from `matrixChatHandoffUrl` (`contracts/src/messaging-settings.ts`). The URL grants no access on its own.
- **R-S7 Membership.** Membership and link are rechecked on every message and again before publication (unchanged 540 fences).
- **R-S8 Store only messages sent to Matrix.**
  - **What is stored:** the DM or @mention text, plus Matrix's own replies. A thread reply without @Matrix is neither received nor stored in v1 (Q11).
  - **What is never written to any table, log or Brain source:**
    - fetched thread or channel history;
    - search or real-time search results;
    - MCP or data-access results from Slack.
  - **During a run**, fetched context is held only in memory, through the run-scoped ephemeral context port requested from WS-5 (working name `ChatEphemeralContextPort`; not yet in spec 2783, see "Cross-workstream asks").
  - **Slack read tools** (thread read, search, MCP) return content to the model in memory only. The persisted Chat activity row for such a call holds a content-free summary (`{tool, itemCount, redacted: true}`), never the result. Nothing is written first and scrubbed later.
  - **Matrix's replies** may paraphrase or quote context the run read. That is accepted by the 2026-12-07 decision ("plus Matrix's own replies"). The reply is capped at Slack's message limit and is the only derived text stored.
  - **What changes:**
    - `request_text` becomes the mention text only.
    - The Brain capture records the mention only.
    - Historical rows are scrubbed (plan A2).
  - **Audit:** the e2e test seeds unique canary strings into a 20-message thread and runs with a deterministic fake model that never echoes context. After the run it scans:
    - every text/jsonb column in owner and platform Postgres;
    - the captured gateway and platform stdout/stderr;
    - text files under the test `$MATRIX_HOME`.

    It asserts zero non-mention canaries and exactly one mention canary location class (the inbox row and the Chat user turn), so the test cannot pass vacuously.
- **R-S9 Route 3 opt-in.** When the org identity lacks a grant, the rabbit asks the requester to use their own access for this one request.
  - The prompt says the answer will be posted in the channel.
  - Only the requester can approve.
  - The approval creates a run-scoped elevation (TTL 15 min) that is revoked when the run ends.
  - Buttons: "Use my access once" and "Skip" (42.1 3141:87711). Skip continues without the elevation; the blocked checklist item stays unchecked and the answer says what it could not check. No answer within 15 min counts as Skip.
  - The checklist names the grant each step used ("Read CRM pilots (channel grant: HubSpot read)").
- **R-S10 Channels (42.3).** Each channel has:
  - a route: project, org agent or disabled;
  - who can ask: channel members or one org group;
  - per-channel tool grants (integration id + read/write), used only by route 3.

  The table is paginated (50 rows) and lists only channels the bot is in. The list comes live from Slack `users.conversations` (bot token, 10 s timeout, cursor pages), merged with stored bindings. Only channel ids are stored; names are cached in memory (see Resource management).
  - "Bind a channel" (3141:88102) opens a picker of channels the bot is in, then route and who-can-ask. Channels the bot is not in show the hint "Invite @Matrix to the channel in Slack first".
  - A channel with route `disabled` shows "Not enabled" and "—" (3141:88146).
  - The Slack detail has three tabs: Workspace (42.2), Channels (42.3), Spend (42.4).
- **R-S11 Spend (42.4).** Every request is attributed to its requester.
  - Monthly cap, default $20, set per person or as an org default ("Default monthly cap per person", 3141:88485).
  - Admission reserves a per-request ceiling (default $2) in one conditional `UPDATE`. The home settles actual spend when the run ends.
  - **At the cap** ("When a cap is reached", 3141:88493), the org chooses:
    - `refuse` — a fixed message, and the row shows "At cap";
    - `ask_admin` (the Figma value) — the request is held like a replay (R-S2 storage, 24 h), org admins get a WS-4 needs-you item "Allow this request" / "Raise <name>'s cap", and the requester sees "Waiting for an admin to raise your cap." Expiry sends one fixed notice. Q12 confirms the default.
  - The month select (3141:88442) shows the current month and the 12 before it. Monthly totals are kept 13 months; per-event rows 90 days.
  - The usage bar is green below 50 % of the cap, amber from 50 % and red from 90 %, with the percentage as its accessible label.
  - Every Slack reply ends with the spend line "$0.04 · billed to <first name> · cap $20/month" (42.1 3141:87718), from the settled amount, or "billing…" until settlement.
  - Route 1 spends the employee's own funding. Routes 2–4 bill the computer owner, attributed to the requester.
- **R-S12 Linked people (42.2 "View").** "34 of 40 members linked" opens a paginated list (50 per page, search by name) of workspace members with their link state. Unlink by an admin uses the 5 s undo. With 0 members the row says "No members yet", never "All members linked".

### Rabbit channels (amends 546)

- **R-W1 Kill switch.** Flag `messaging-whatsapp-rabbit` (`whenUnknown: false`) is checked at link start, at each inbound admission and before each send.
  - When it is off, no AI processing happens.
  - An inbound message gets one fixed, non-AI service notice per sender per 7 days pointing to Telegram (Q6).
- **R-W2 Region.** Senders outside the EU/EEA (`isWhatsAppSenderEligible`) are refused at linking and get a Telegram pointer. The 41.0 region note copy is shown in Settings.
- **R-W3 Matrix-code linking (41.1).**
  1. The owner enters a phone number in Settings.
  2. Matrix shows a code `XXX-XXX` (10 min TTL, single use, 5 attempts) with "Copy code" and an "Open WhatsApp" link `https://wa.me/<matrix-number>?text=<code>`, so the user sends first (row copy: "Send K7Q-4MD to the Matrix WhatsApp number. Expires in 10 minutes.").
  3. The code is accepted only from that declared number.
  4. On success the phone says "Linked to <name>'s Matrix. You can text or send voice notes any time. Reply STOP to unlink."

  Matrix never sends the first WhatsApp message during linking. The 41.1 greeting is sent only as the reply to a first inbound message that is not a valid code.

  The spec 546 URL-first flow stays for senders who message first.
- **R-W4 STOP.** `STOP` (case-insensitive, either channel) unlinks immediately, revokes pending jobs and confirms the unlink once.
- **R-W5 Voice notes.**
  - **Incoming:** stored as an owner file and transcribed on the owner computer. The transcript is the Chat turn, with the audio attached.
  - **Replies:** a reply is a voice note when the preference is on and the inbound message was voice, capped at 600 characters. Anything longer is sent as text.
  - **Limits:** 10 MiB and 5 min.
  - **STT failure:** the reply is "I couldn't transcribe that voice note; please send text." The audio is kept.
- **R-W6 Messaging first.** Reminders, "done" and "needs you" pings arrive through `POST /internal/messaging/notify`.
  - **Sources:** the owner gateway forwards WS-4 inbox items of kind `approval`, `question`, `decision`, `failed` and `done` (spec 2782 INB-2) and WS-6 `rabbit.needs_you` events (spec 2784 FR-15). Reminders come from WS-6 routines through the same call.
  - **Quiet hours:** default 22:00–08:00 in the owner's time zone. Pings during quiet hours are deferred to the end of the quiet window and dropped after 24 h.
  - **Rate limit:** 3 per hour and 20 per day.
  - **Deduplication:** by `dedupeKey` for 7 days.
  - **WhatsApp outside the 24 h window:** approved utility templates `matrix_reminder`, `matrix_done` and `matrix_needs_you`. The window is treated as closed at 23 h 50 min.
  - **Channel choice:** WhatsApp if it is linked and allowed, otherwise Telegram, otherwise a Slack DM when the owner has a linked Slack user in an installed workspace (WS-6 FR-15 promises "Also in your inbox, Slack and phone"; Q14), otherwise none. Nothing is sent when the owner disabled "Matrix can message first".
- **R-W7 Approval links.**
  - **Approve in chat:** canonical approvals with `risk` low or medium that are not spending get native buttons (WhatsApp interactive reply, Telegram inline keyboard).
  - **Approval page:** spending (WS-6 action class `spend_money`, "Spend money or buy things", 34.13) and `risk: high` always open `GET /approve/:token`. The page shows the amount, vendor, payment method (last 4 only), requester, channel and time ("Requested from WhatsApp at 14:02 by Hamed", 41.3). Buttons: "Decline" and "Approve <amount>". It requires a Clerk sign-in as the owner.
  - **Tokens:** single use, 24 h TTL (1 h for spending), with the action digest pinned.
  - **The GET never changes state.** WhatsApp and Telegram fetch link previews, so the page only renders. The decision is a `POST` with an exact Origin check. Links are sent with previews off (`preview_url: false`, `link_preview_options.is_disabled`). The page sends `Referrer-Policy: no-referrer` and `Cache-Control: no-store`.
  - **Where it runs:** `/approve/:token` is served by the platform app shell on `app.matrix-os.com` (like `/auth/device`), because the token lives in platform Postgres and the owner may not be on their computer's session. A change to it needs a platform/app-shell deploy, not only a host bundle.
  - **Delivery to the owner computer:** the platform relays the decision through `whatsapp/agent-client.ts` (shared with Telegram) to the canonical Chat approval route `POST /api/chats/:chatId/runs/:runId/approvals/:approvalId` (`gateway/src/chat/routes.ts:891`), with provenance naming the surface.
- **R-W8 The same conversation.** Channel messages and replies are canonical Chat turns. The Chat header shows "Chat · via WhatsApp +49 •••• 2210" or "via Telegram @handle", and each message carries an origin chip.
- **R-W9 Not this board.** Reading your own WhatsApp chats is the bridge (R-B*), never the rabbit.
- **R-T1 Telegram rabbit.**
  - One platform-owned bot (username Q2; Telegram requires it to end in `bot`).
  - Per-sender admission: at most 30 messages per minute and the same backlog caps as `whatsapp_jobs`. Excess gets one fixed "Slow down" reply per minute.
  - A webhook verified with `X-Telegram-Bot-Api-Secret-Token`.
  - It routes to the owner's canonical Chat, exactly like WhatsApp.
- **R-T2 Telegram linking.**
  - Settings shows `https://t.me/<bot>?start=<code>` (10 min TTL).
  - Start binds `from.id`. Settings then shows "Link @handle?" and the owner confirms, so a leaked code cannot link a stranger.
- **R-T3 Telegram parity.** Telegram supports text, voice, messaging first and approvals, the same as R-W5–R-W7.

### Bridge (amends 2701)

- **R-B1 Land and surface.** Land #3552–#3558 and #4068 as they are, through `gh stack merge` with Hamed's approval. Surface "Your chat apps" as a row in the 3g.3 list. Access stays behind `messaging-bridge` and the allowlist.
- **R-B2 Hardening before the allowlist widens.**
  - ENG-750: erase on deletion or loss of access.
  - ENG-752: durable unlink.
  - ENG-746: delivery status.
  - ENG-755: inbox refresh races.
  - ENG-747 and ENG-753: sync budget and backfill.
  - ENG-754: link-step deadline.
  - ENG-748: credential rotation that revokes the old secret.
  - ENG-749: backups and restores that keep revoked tokens revoked.
  - ENG-751: bridged media kept off the Postgres disk, with a quota.

  Widening also needs a new Principle I sign-off (Q8). ENG-755 (inbox refresh races) is listed under WS-5 in the program table but its code (`packages/ui/src/messaging/ChatInbox.tsx`) is owned here; the coordinator assigns it (plan D3).

### Settings UI

- **R-U1 Messaging list (3g.3).** One row per channel (Telegram, WhatsApp, Slack, Your chat apps). Each row has a state badge, a one-line description with counts and one action. The header line names the computer: "Talk to Matrix from other apps. Messages run on <primary computer name>." (rabbit channels run on the owner's primary computer, the existing `whatsapp/primary-handoff.ts` rule). Under the list:
  - "Allowed senders: Only me" (read-only in v1; the select shows one option);
  - "Ask before acting on messages", default on. It runs channel-originated Chats at WS-6 autonomy `ask_all` (spec 2784 FR-16).
  - **Self-hosted runtime:** rows show "Available with a Matrix account" and a sign-in action, the current behavior generalized. A self-hosted machine linked to a Matrix account (spec 2707, #3563) is not a rabbit-channel target in v1 (Q15).
- **R-U2 WhatsApp and Telegram detail (41.1 right).** Phone number (masked, Change), Link code (Copy code, countdown), Voice notes toggle, "Matrix can message first" toggle with quiet hours.
- **R-U3 Slack admin (42.2–42.4).** Status pill "Installed · <workspace>", Workspace ("<workspace> · installed by <name> on <date>", Reinstall), Linked people ("34 of 40 members linked", View), Connect DM toggle, Guests row, four route toggles with their one-line explanations, the channel table and the spend table. Org admins only; everyone else sees read-only state.
- **R-U4 Keyboard and accessibility.** ⌘K has "Open Messaging settings", "Link WhatsApp", "Link Telegram", "Slack routes", "Slack spend". Every toggle, select and table row is reachable by Tab with visible focus rings, toggles have labels naming the route or channel, and the spend bar has a text equivalent.

### Cross-cutting

- **R-X1 Liveness.** Every inbound event ends in a reply, a "needs you" or a fixed failure notice.
  - At 10 min of silence a watchdog edits the checklist or sends "Still working…".
  - At 30 min it sends the failure notice.
  - The timer consumes the WS-4 watchdog (`watchdog.stall`, spec 2782 LIV-2: 10 min stall, 30 min re-ping). Until WS-4 lands, a local timer in the Slack and rabbit services applies the same thresholds; it is removed when WS-4 ships.
- **R-X2 One writer per state.** Route settings, bindings, grants, caps, preferences and connections are revision-checked (`WHERE revision = :base`).
- **R-X3 Exactly-once approvals.** Slack buttons, WhatsApp and Telegram buttons, approval pages and Studio all decide through one writer per approval kind:
  - Chat approvals: the canonical service `submitApproval` (`gateway/src/chat/routes.ts:246`, route at `:891`).
  - Coding-agent approvals: WS-4 `agents.approvals.decide` (the `ApprovalDecisionPort`, spec 2782 APR-8) with `revision`, `decision`, `actionDigest`, `sessionGeneration` and `clientRequestId`.

  The first decision wins, and the others show "Already decided in <surface>".

## UX rules from the quality bar, applied

- **Perceived latency:**
  - Toggles and selects paint within 1 frame.
  - Skeletons appear only after 150 ms.
  - Hovering the Slack row prefetches `overview` and `routes`.
  - In Slack, the "eyes" reaction and checklist arrive within 2 s p95. On WhatsApp, the processing reaction (`sendWhatsAppReaction`) arrives within 2 s.
- **Optimistic UI:**
  - Toggles, bindings, grants, caps and preferences apply instantly and reconcile with the server's revision.
  - On a 409, the user's value stays visible next to "Changed elsewhere: keep mine / use theirs".
  - Unlink, uninstall and grant removal use a 5 s undo before the request. The row is removed only after the server confirms.
- **Coyote time:**
  - Bridge sync status shows "reconnecting" after 800 ms and "offline" after 5 s.
  - The WhatsApp window closes at 23 h 50 min (R-W6).
  - The link-code countdown shows "expired" 5 s before the server does. The server never accepts a code late.
- **Hitstop:**
  - Two moments only: approving on the approval page, and "Linked" in Settings.
  - A 70 ms settle plus one accent pulse.
  - Never on messages or toggles, and skipped under reduced motion.
- **Graceful degradation:**
  - Kill switch off: a Telegram suggestion.
  - STT down: ask for text. TTS down: text reply.
  - Org agent computer missing: route 3 says "This channel isn't set up for Matrix yet" once per channel per day.
  - Bridge host down: the inbox stays readable and the status says Unavailable.
  - Thread context unavailable: the answer carries a marker.
  - One failing channel never blanks the Messaging page; each row has its own error state.
- **Progressive disclosure:** 3g.3 shows one row and one action per channel. Routes, channels, grants, spend, voice and quiet hours are one click away.
- **Information scent:**
  - Rows show counts ("2 chats", "34 of 40 linked"), masked identities and the last message time.
  - The channel table shows "Runs on".
  - Spend shows requests, $, cap and the share of the cap used.
- **Liveness:**
  - Every status badge carries a `checkedAt`. Data older than 5 min shows "stale".
  - R-X1 is the system half.
- **Deadlock freedom:**
  - Platform lock order: app install lock, then event receipt, then link, then spend row.
  - No Slack, Meta or Telegram call inside a transaction.
  - Every wait (replay 24 h, elevation 15 min, approval 24 h) has a timeout and an owner.
- **Linearizability:**
  - R-X2 and R-X3.
  - Connection state has one writer (the platform repository). Studio, mobile and Settings read the same ordered `messaging.changed` stream (platform SSE, resumable by revision cursor; see Contracts), so two surfaces never show different link states for longer than R-P7.
- **Vacuously true:**
  - No "All members linked" when there are 0 members.
  - An empty spend table shows its empty state, never "$0, under cap ✓".
  - An empty channel table shows "Matrix isn't in any channel yet" with the invite hint, never "All channels bound".
  - The bridge row never says "Synced" with zero linked accounts.
  - "Connected" requires a verified link.
  - The storage audit asserts at least one seeded canary and a found mention (R-S8).

## Quality bar: zero bugs, observability, design fidelity

- **Zero-bug policy.** A messaging bug found in the dev build is fixed within 2 days (high) or 7 days (low), or closed won't-fix with a reason. While a high bug is open, no new WS-13 feature layer is marked ready. Any stored non-mention Slack text, a double-applied approval, or a message sent with the kill switch off is always high.
- **PostHog events** (ids and states only, never text, numbers or Slack ids): `messaging_slack_route_admitted`, `messaging_slack_route_refused` (reason), `messaging_slack_connect_sent`, `messaging_slack_replayed`, `messaging_slack_at_cap`, `messaging_rabbit_linked` (channel, method), `messaging_rabbit_unlinked`, `messaging_rabbit_voice_note` (direction, outcome), `messaging_notify_sent` (channel, kind, template yes/no), `messaging_notify_dropped` (reason), `messaging_approval_decided` (surface, kind), `messaging_kill_switch_notice`, `legacy_telegram_channel_active`.
- **SLO dashboard "Messaging"** (PostHog, provisioned with the alerts script): Slack ack p95 (R-P2), first progress p95 (R-P3), webhook ack p95 (R-P4), notify delivery success ≥ 99 % over 7 days, approval-decision relay success ≥ 99.5 %, and R-X1 failure notices per 1,000 runs. Error tracking tags every exception with `ws13` and the channel.
- **Design fidelity.** Each UI layer names its frame ids from the table above and attaches an agent-then-human side-by-side. Only `packages/ui` components and `@matrix-os/brand` tokens; missing primitives (page tabs, usage bar) are built in `packages/ui` first through WS-3.

## Data model (Kysely, expand → migrate → contract)

**Platform** (new migration `packages/platform/src/database/migrations/messaging-v2.ts`, registered in `run-migrations.ts` with a `MESSAGING_V2_SCHEMA_REVISION` fingerprint file, the WhatsApp pattern). Slack tables today are created by `slack/database.ts`; new tables use the migration runner.

- **Ordering:** the migration runner can run before `slack/database.ts` creates `slack_channel_bindings` on a fresh database. The migration therefore adds the new binding columns with `ALTER TABLE IF EXISTS … ADD COLUMN IF NOT EXISTS`, and `slack/database.ts` gains the same columns in its `CREATE TABLE IF NOT EXISTS`. A test runs both orders on an empty database.

- **Expand.**

  | Table | Columns | Notes |
  |---|---|---|
  | `slack_route_settings` | (app_id, team_id) PK, route_dm, route_bound, route_unbound, route_rabbit, connect_dm, revision, updated_by, updated_at | |
  | `slack_channel_bindings` | adds `route` ('project' \| 'org_agent' \| 'disabled'), `who_can_ask` ('members' \| 'group'), `group_id`, `revision` | Backfill `route='project'` |
  | `slack_channel_grants` | (app, team, channel, grant_id) PK, access, granted_by, revision | |
  | `slack_pending_replays` | event_id PK, app, team, slack_user_id, channel, ts, thread_ts, text_cipher (AES-GCM), reason ('unlinked' \| 'at_cap'), expires_at | Caps enforced in the insert under a per-(app, team, user) advisory lock |
  | `slack_request_elevations` | event_id PK, actor_id, grant_ids, state, expires_at | |
  | `slack_requester_spend` | (org_id, actor_id, month) PK, requests, spend_microusd, reserved_microusd, cap_microusd (null = org default), revision | 13-month retention |
  | `slack_spend_policy` | org_id PK, default_cap_microusd, request_ceiling_microusd, at_cap_action ('refuse' \| 'ask_admin'), revision, updated_by, updated_at | |
  | `slack_spend_events` | (app, team, event_id) PK, actor_id, reserved_microusd, microusd, state ('reserved' \| 'settled' \| 'released'), settled_at | 90-day retention; reserve and settle change this row and the spend row in one transaction |
  | `telegram_connections`, `telegram_link_challenges`, `telegram_jobs` | | Mirror the `whatsapp_*` shapes (`migrations/whatsapp.ts:5-45`); `sender` = Telegram user id |
  | `messaging_rabbit_preferences` | owner PK, voice_replies, message_first, quiet_start, quiet_end, timezone, revision | |
  | `messaging_rabbit_outbox` | id PK, owner, channel, kind, payload_cipher, dedupe_key, state, attempts, fence, available_at, expires_at | UNIQUE (owner, dedupe_key); insert uses `ON CONFLICT DO NOTHING` |
  | `messaging_approval_links` | token_hash PK, owner, machine_id, chat_id, run_id, approval_id, action_digest, channel, state ('pending' \| 'submitting' \| 'decided' \| 'expired'), lease_until, revision, expires_at, decided_at, decided_surface | Partial UNIQUE (owner, approval_id) WHERE state IN ('pending', 'submitting') |
  | `whatsapp_link_challenges` | adds `direction` ('inbound_url' \| 'matrix_code'), `declared_sender` | |
- **Migrate:**
  - Backfill the bindings.
  - The owner-side scrub (below).
- **Contract:** the next release, after both bundles have run R-S8. Nothing is dropped before then. The previous host bundle ignores the new columns.

**Owner gateway** (in `gateway/src/slack/database.ts`; no new tables).

- `request_text` now means the mention text only.
- One idempotent scrub job (`slack/storage-scrub.ts`) runs at startup, in bounded batches of 100:
  - reconstructs the original Slack mention from the stored event envelope using the producer's existing normalization and cap. Replace the derived request text while retaining a one-way digest of its original enqueue identity for reconciliation. Coordinate with the inbox claim so a resumed worker can reconcile an already accepted exact turn or enqueue the clean mention once. The existing owner, chat, actor and request ID fence still applies;
  - rewrites each attributable `company_brain_documents` row of kind `slack_thread` with the authorized Matrix-addressed mention recovered by its source identity, through the normal revisioned write. Leave ambiguous rows out of search until repaired;
  - rewrites the exact canonical user turn identified by the inbox request and accepted-turn identity with the recovered mention. Leave rows whose original mention or turn cannot be established out of normal reads and report them for repair. Do not infer the original text from a heading that the author could have typed.
- Regressions cover a legacy request with Brain excerpts and no fetched thread, a literal generated heading inside the author's mention, and a restart after canonical enqueue but before inbox acknowledgment. Verify the owner text remains, retrieved context is gone, and the same request settles once.
- It records `slack_storage_scrub_version` in owner state.

## Contracts

**Schemas.** New `packages/contracts/src/messaging-v2.ts` (subpath `#messaging-v2`, export `./messaging-v2`). All Zod 4, `.strict()`, bounded:

- `SlackRouteSettings`, `SlackChannelRouteRow`, `SlackChannelGrant`, `SlackRequesterSpendPage` (`month` `YYYY-MM` within the last 13 months, cursor, limit ≤ 50), `SlackSpendPolicy`, `SlackLinkedPeoplePage` (cursor, limit ≤ 50, `q` ≤ 64), `SlackWorkspaceSummary`.
- `RabbitChannel` (`whatsapp` | `telegram`), `RabbitConnectionStatus` (with `checkedAt`), `RabbitPreferences`, `RabbitLinkStart` (`code`, `expiresAt`, `deepLink?`), `RabbitLinkPending` (masked handle).
- `MessagingNotifyRequest`: `kind` (reminder | done | needs_you), `text` ≤ 600, `chatId?`, `approvalRef?` (chat or agent approval id, for buttons), `dedupeKey` ≤ 128.
- `MessagingApprovalLinkView`, `MessagingOverview`.
- Event `MessagingChangedEvent` (`channel`, `revision`, `at`; no content).
- Event `SlackMentionEvent` (`slack.mention`: `chatId`, `requesterActorId`, `route`, `eventId`; no text), the name WS-6 consumes (spec 2784 B6).
- Action payloads (Slack interactions, WhatsApp button replies, Telegram callback data) are a Zod discriminated union keyed by `type` (`approve`, `decline`, `opt_in`, `skip`), never a generic record.
- Error `MessagingError` codes: not_enabled, unavailable, misconfigured, forbidden, conflict, rate_limited, at_cap, invalid.

**Owner-facing platform routes** (published in OpenAPI via WS-2):

| Methods | Path |
|---|---|
| `GET` | `/api/messaging/overview` |
| `GET`, `PUT` | `/api/slack/workspaces/:teamId/routes` |
| `GET` | `/api/slack/workspaces/:teamId/summary` |
| `GET` | `/api/slack/workspaces/:teamId/channels` |
| `PUT` (extended) | `/api/slack/workspaces/:teamId/channels/:channelId` |
| `PUT`, `DELETE` | `/api/slack/workspaces/:teamId/channels/:channelId/grants/:grantId` |
| `GET` | `/api/slack/workspaces/:teamId/spend` |
| `PUT` | `/api/slack/workspaces/:teamId/spend/caps/:actorId` |
| `GET`, `PUT` | `/api/slack/workspaces/:teamId/spend/policy` |
| `GET` | `/api/slack/workspaces/:teamId/people` |
| `GET` (SSE) | `/api/messaging/events?cursor=<revision>` |
| `POST` | `/api/messaging/rabbit/:channel/link` |
| `POST` | `/api/messaging/rabbit/telegram/link/:linkId/confirm` |
| `DELETE` | `/api/messaging/rabbit/:channel/connection` |
| `GET`, `PUT` | `/api/messaging/rabbit/preferences` |
| `GET` (page) | `/approve/:token` |
| `POST` | `/api/messaging/approvals/:token/decision` |

**Machine routes:**

- `POST /webhooks/slack/interactions`
- `POST /webhooks/telegram/:pathSecret`
- Home to platform: `POST /internal/slack/progress`, `POST /internal/slack/spend`, `POST /internal/messaging/notify`
- Platform to home (gateway): `POST /api/messaging/rabbit/inbound-media`, `POST /api/messaging/rabbit/speak`, and decisions on the existing `POST /api/chats/:chatId/runs/:runId/approvals/:approvalId` through `whatsapp/agent-client.ts` (R-W7)

**SDK** (`@matrix-os/client`, namespace module `packages/client/src/namespaces/messaging.ts`):

- `messaging.overview()`, `messaging.subscribe({cursor}, cb)`
- `messaging.slack.{routes.get, routes.update, summary, people.list, channels.list, channels.update, grants.set, grants.remove, spend.list, spend.setCap, spend.policy.get, spend.policy.update}`
- `messaging.approvals.{view, decide}`
- `messaging.rabbit.{link, confirm, unlink, preferences.get, preferences.update}`
- `messaging.bridge.*`, wrapping the 2701 `/api/messages/bridge/*` routes

**Events.**

- `messaging.changed` on a platform SSE stream (`GET /api/messaging/events`), because connection state lives in platform Postgres, not on a computer. It resumes from a revision cursor; a cursor older than the 1,000-event ring returns `resync` and the client refetches the overview. Heartbeat every 25 s. This is a recorded exception to "one WS-2 owner stream": the owner gateway does not hold this state.
- `slack.mention` on the WS-2 owner stream of the computer that ran the request, consumed by WS-6 triggers.

## Security architecture

| Route | Credential | Authority |
|---|---|---|
| `/api/messaging/overview`, `/api/messaging/events`, rabbit link/confirm/unlink/preferences | Clerk session via the platform request-principal helper; exact Origin on writes | The owner |
| Slack `routes`, `channels`, `grants`, `spend` `PUT`/`DELETE` | Clerk + CSRF Origin | Current org admin (`requireOrgAdmin`, fresh) |
| Slack `summary`, `channels`, `spend`, `people` `GET` | Clerk | Org member: read-only; spend rows show only your own unless you are an admin; `people` is admin-only |
| Slack `spend/policy` `PUT` | Clerk + CSRF Origin | Current org admin |
| `/webhooks/slack/interactions` | Raw-body HMAC + 5 min timestamp, `api_app_id` match | Clicker = requester's linked Slack user |
| `/webhooks/telegram/:pathSecret` | Path secret + constant-time `X-Telegram-Bot-Api-Secret-Token` | Linked `from.id` only |
| `/approve/:token` (GET, render only), decision (POST) | Clerk session; token hash single-use; exact Origin on POST | Owner of the pinned Chat; action digest must match; token never consumed by GET |
| `/internal/slack/progress`, `/spend`, `/internal/messaging/notify` | The machine's sync runtime token + machine id + slot (2701 contract) | Owner derived from the machine, never from the body |
| Gateway `inbound-media`, `speak` | Fresh owner sync JWT (546 U3 pattern) | The owner of this runtime |

**Rules:**

- Every mutating route, including `DELETE`, uses `bodyLimit`:
  - 16 KiB for JSON;
  - 64 KiB for interactions;
  - 10 MiB for `inbound-media`.
- Path params, query params and bodies are parsed with the contract schemas at the boundary.
- Action ids are `mx:<kind>:<token>`, matched against `/^[A-Za-z0-9_-]{43}$/`.
- Meta media URLs are fetched only from Graph API responses, with `redirect: "error"`, a 30 s timeout and a byte cap. Telegram files are fetched only through `getFile` on `api.telegram.org`.
- Clients get only `MessagingError` codes. Provider errors, phone numbers and Slack ids are logged redacted and never returned.
- Message text, codes and tokens are never logged. The Telegram `:pathSecret` and `/approve/:token` path segments are redacted in request logs and PostHog `$current_url`.
- Inbound webhooks (Slack interactions, Telegram) are rate limited per source before parsing; Telegram per sender as in R-T1.

**Credential handling.** All secrets come from Secret Manager through env, never URLs, logs or client responses:

| Secret | Use | Rotation |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | Bot API calls | Re-issue with BotFather, then `setWebhook` |
| `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_WEBHOOK_PATH_SECRET` | Webhook verification | Two values accepted during rotation |
| `MESSAGING_PAYLOAD_KEY` (AES-256-GCM, key id in each row) | `text_cipher`, `payload_cipher` | Old key kept read-only until rows expire (≤ 24 h) |
| Existing Slack signing secret and token key | Interactions HMAC, bot token | Unchanged (540) |
| Existing WhatsApp app secret and access token | Media, templates, buttons | Unchanged (546) |

Approval link tokens are 32 random bytes; only their SHA-256 is stored.

**Third-party data flow.**

- Slack: mention text and thread context leave Slack to the owner computer and the model provider for one run only (R-S8).
- Meta and Telegram: replies, voice notes and approval prompts. Purchase details stay on the approval page and are not sent to the chat.
- Speech: voice-note audio goes to the WS-14 transcription provider and reply text to the WS-14 synthesis provider. Neither may retain it (provider terms recorded in 2791).

## Integration wiring

- **Platform startup.** `messaging-rabbit/startup.ts` and `telegram/startup.ts` follow the WhatsApp runtime pattern in `platform-startup.ts` (`:1331` create, `:1401` route mount, `:1442` start under `backgroundWorkersEnabled`, `:1494` shutdown). To keep that 1,556-line file from growing four lines per runtime, the two runtimes are created by one `createMessagingRuntimes()` helper, so `platform-startup.ts` gains at most four lines in total. Shutdown stops the workers and drains SSE subscribers before the database pool. Routes mount before session routing (like 546).
- **Platform app shell.** `/approve/:token` is added to the platform-served route list (like `/auth/device`). Releasing it needs the platform/app-shell deploy.
- **Gateway startup.**
  - `startup/messaging-rabbit.ts` mounts `inbound-media` and `speak`. `server.ts` is at 1,970 lines, so the mount is one import and one call, and the coordinator checks the 2,000-line budget across workstreams before merge (or the mount moves into an existing startup composer).
  - The notify forwarder subscribes to WS-4 inbox items and WS-6 `rabbit.needs_you` after their startup, and forwards with a 10 s timeout.
  - It constructs the STT and TTS ports at registration time and fails closed with 503 `misconfigured` when they are missing.
  - The Slack scrub runs from `startup/slack-company.ts`.
- **Flags** (PostHog, kebab-case like `PLATFORM_FEATURE_FLAGS`, `server-flags.ts:21`). Env capability AND flag:
  - `studio-v2` (the program's `studio_v2` flag; PostHog keys are kebab-case) AND `studio-v2-messaging` (this workstream, for the UI and new routes).
  - Every kill switch uses `whenUnknown: false`, so a PostHog outage before definitions load fails closed. Rollback of any layer is a flag flip.
  - Kill switches: `messaging-whatsapp-rabbit`, `messaging-telegram-rabbit`, `messaging-slack-routes` (routes 3–4), `messaging-bridge` (existing).

**Consumed interfaces:**

| Workstream | Interfaces |
|---|---|
| WS-2 | `@matrix-os/client` codegen + OpenAPI registry, import-boundary lint |
| WS-3 | `packages/ui` primitives (`SettingsRow`, `Toggle`, `Select`, `Badge`, `PageTab`, and the virtualised list on `@tanstack/react-virtual`, spec 2781) |
| WS-4 (2782) | Inbox items (`agent_inbox_items`, INB-2) on `agents.stream.subscribe({cursor})`; `agents.approvals.decide` (APR-2); the watchdog `watchdog.stall` (LIV-2) |
| WS-5 (2783) | Canonical Chat `approvals.respond` (chat-run approvals); `ChatEphemeralContextPort`, `CanonicalChatActivityRetention` (`retention: "run"`) and the chat-header origin slot (all now in 2783 "Interfaces produced"); message `origin` metadata (`MessageOrigin`) lands through the WS-2 contract PR |
| WS-6 (2784) | `rabbit.needs_you`; autonomy `ask_all` (FR-16); action class `spend_money`; `rabbits.resolveHandle` (Slack handle within an org, `+<handle>`) |
| WS-11 (2789) | `OrgComputerRef` (the org host, R-30) "for WS-13: Slack route 3"; `resolveOrgPrincipal(actorId, orgId)`; groups (`team.groups.*`, `team.group.changed`); the `org_service` principal, `resolveOrgAgentComputer(orgId)` and `resolveGroupMembership(orgId, actorId)` (now in 2789 §10) |
| WS-14 (2791) | `speech:synthesize` (SY-1, Opus); **unowned:** OGG/Opus transcription (Q13) |
| WS-15 (2792) | Settings mount table (LC-11, 3g.3 → WS-13); optional `attribution` field on ai-usage records (added to 2792 by 2780 reconciliation) |
| WS-17 | Native Mobile Messaging screen (built on this SDK) |

**Produced interfaces:**

- `POST /internal/messaging/notify` and needs-you delivery to channels (WS-4, WS-6 FR-15)
- `messaging.changed`
- `slack.mention` (WS-6 B6 triggers)
- the `messaging.*` SDK namespace
- `MessagingOverview` (WS-15 Settings search)

**Cross-workstream asks** (status after the 2780 reconciliation on 2026-12-07; see `specs/2780-studio-v2-program/interfaces.md`):

| Ask | Owner | Needed by | Without it |
|---|---|---|---|
| `ChatEphemeralContextPort` + `CanonicalChatActivityRetention` (now produced in 2783) | WS-5 | A1 | A1 ships the "context unavailable" degradation: no thread context, nothing stored |
| Chat header origin slot (produced in 2783) and message `origin` field (`MessageOrigin`, WS-2 contract PR) | WS-5 | C6 | C6 waits; channel turns still appear as normal turns |
| `rabbits.resolveHandle` (produced in 2784) | WS-6 | B5 | Route 4 stays off |
| `org_service` principal, `resolveOrgAgentComputer(orgId)`, `resolveGroupMembership(orgId, actorId)` (produced in 2789 §10) | WS-11 | B3 group option, B4 | Group option hidden; route 3 stays off |
| OGG/Opus transcription: assigned to WS-14 (platform speech accepts `audio/ogg; codecs=opus`, D2, Wave 3) by 2780 reconciliation, which answers Q13 | WS-14 | C3 | Voice notes get the "please send text" reply |
| WS-6 name alignment: WS-6 calls this event `slack.mention`; this spec now uses that name | WS-6 | B5 | — |

## Failure modes

| Failure | Behavior |
|---|---|
| Home unreachable inside the Slack ack budget | 503, so Slack retries. Deduplication by `event_id` and payload digest (existing). |
| Replay after linking races the user's new message | Both are admitted, ordered by `ts`. The replay is deleted in the same transaction as admission. |
| Interaction click arrives twice | Payload-hash receipt; the second click gets "Already decided". |
| Approval decision relay fails after the link moved to `submitting` | The link returns to `pending` when `lease_until` (30 s) passes; the page shows "Couldn't reach your computer. Try again". The owner route is idempotent by approval id (first decision wins), so a retry cannot apply twice. |
| Owner computer asleep or offline at decision time | The page shows "Your computer is waking up" and retries for 60 s, then the retry message. The token is not consumed. |
| Slack interaction relay exceeds 3 s | The webhook already returned 200; the prompt shows "Working…" and is edited when the owner confirms, or to the retry message after 30 s. |
| Payload key rotated while replays or outbox rows are pending | Rows carry their key id; the old key stays readable until the last row expires (≤ 24 h). |
| `ask_admin` hold expires with no admin answer | The held request is deleted and the requester gets one fixed notice. |
| Two admins change the same cap or policy | The second write gets 409 and the keep-mine/use-theirs prompt. |
| Migration runs before the Slack table ensure on a fresh database | `IF EXISTS`/`IF NOT EXISTS` on both sides; tested in both orders. |
| Spend reservation leaked by a crash | The sweep releases reservations older than 24 h. Settlement is idempotent by `event_id`. |
| Ambiguous Meta or Telegram send | Marked `unknown`, never resent (546 rule). The outbox surfaces it in Settings. |
| Quiet-hours deferral outlives 24 h | Dropped. The inbox item remains in Matrix. |
| STT timeout (30 s) or TTS timeout (15 s) | Text fallback (R-W5). |
| Telegram webhook down | Telegram retries. Jobs are leased and fenced like `whatsapp_jobs`. |
| Platform restart mid-link | Challenges are durable. Gateway link sessions (bridge) expire after 10 min. |
| Gateway crash mid-run with ephemeral context | Context is lost. The run continues with the "context unavailable" marker or calls the Slack read tool again. |
| Offline renderer | Settings shows cached state as stale. Writes are queued in the UI only while the page is open and never claim success. |

## Resource management

| Resource | Cap | Eviction or cleanup |
|---|---|---|
| Pending replays | 3 per user, 1,000 per workspace | 24 h TTL, 60 s sweep |
| Elevations | 1 per requester per thread | 15 min |
| Checklist (R-S4) | 12 items, 40 edits per run | |
| Spend events | | 90 days |
| Approval links | 100 pending per owner (count and insert under a per-owner advisory lock) | Expired at TTL; rows deleted 30 days after a decision |
| Outbox | 200 pending per owner | 24 h expiry |
| Telegram jobs | WhatsApp backlog caps | Same lease and sweep as `whatsapp_jobs` |
| `messaging.changed` SSE subscribers (platform) | 5 per owner, 5,000 total | Evict on send failure; sweep connections idle past 2 heartbeats; drain on shutdown before the pool closes |
| Event ring for SSE resume | 1,000 events per process | Oldest evicted; older cursors get `resync` |
| Slack channel-name cache | 1,000 channels per workspace, 200 workspaces | LRU, 15 min TTL |
| Held at-cap requests | Same as pending replays (they share the table) | 24 h TTL |
| Ephemeral context map (gateway) | 256 runs × 16 KiB | 30 min TTL; cleared on shutdown |
| Transcode temp files | | `matrix-voice-*` in tmp, unlinked in `finally`; startup sweep (`lstat`, skip symlinks) of files older than 1 h |

Voice files are owner data under `~/data/messaging/voice/`.

## Performance budgets (each with a CI test under `tests/perf/messaging/`)

| ID | Budget | Measured by |
|---|---|---|
| R-P1 | Settings Messaging: switch < 100 ms warm; toggle input-to-paint < 50 ms | Playwright performance marks, Web Desktop + Electron |
| R-P2 | Slack events handler p95 < 1.5 s with a fake home at 200 ms; platform overhead < 150 ms | 200-event bench on real Postgres |
| R-P3 | First progress signal p95 < 2 s | Fake Slack server timestamps |
| R-P4 | WhatsApp and Telegram webhook ack p95 < 300 ms | Bench |
| R-P5 | Spend and linked-people tables with 10k rows scroll at 60 fps (≤ 5 % frames over 16.7 ms) | CDP trace |
| R-P6 | Voice note to transcript turn < 4 s with fake STT at 200 ms | Integration test |
| R-P7 | A link-state change reaches a second open Settings surface p95 < 1 s | Two Playwright pages on one platform; SSE timestamps |
| R-P8 | Approval page interactive p95 < 1.5 s on a throttled mobile profile (4× CPU, Fast 3G); Approve input-to-paint < 50 ms | Playwright Web Mobile profile |
| R-P9 | Slack interactions webhook 200 p95 < 500 ms (Slack's limit is 3 s) | 200-click bench on real Postgres |

A budget regression fails the PR. Each perf test asserts it measured at least one sample.

## Surface matrix

| Surface | Scope |
|---|---|
| Web Canvas, Web Desktop, Electron Desktop | Full: Settings Messaging and the Slack admin. Shared `packages/ui/src/messaging` components, so these three must match. |
| Web Mobile | Full-screen Settings list with Back navigation. The Slack channel and spend tables become stacked cards. |
| Native Mobile | Overview, rabbit link/unlink and preferences, delivered by WS-17 on this SDK. The Slack admin (42.2–42.4) shows "Manage on desktop". Recorded parity exception: admin tables need a wide layout; needs reviewer approval. Bridge on Web Mobile and Native Mobile stays deferred (2701). |
| Approval page (`/approve/:token`) | Its main surface is **Web Mobile**: users open it from WhatsApp or Telegram on the phone. Also Web Desktop. Electron Desktop opens it in the system browser (recorded exception: the link comes from a phone app). Native Mobile opens it in the in-app browser until WS-17 adds a universal-link handler. |
| Self-hosted runtime (any surface) | Rows show "Available with a Matrix account" (R-U1). Recorded exception: rabbit channels and Slack routes are platform services. |

WhatsApp, Telegram and Slack themselves are the external surfaces, and they are verified in e2e with fake provider servers.

## Acceptance: journey e2e tests (`tests/e2e/messaging/`)

Each row names its starting state, the failure or recovery it covers and the authority boundary, following `docs/dev/testing-effectiveness.md`. Provider servers (Slack, Meta, Telegram, speech) are fakes at the HTTP boundary that validate requests against the real provider request shapes; platform and owner Postgres, the gateway and the platform are real.

| Test | Actor and start | Journey | Failure/recovery | Authority boundary | Frames |
|---|---|---|---|---|---|
| M1 | Linked employee, route 1 on | DM route 1 | Owner computer restarts mid-run; reply still arrives once | Runs as the employee on their computer | 42.0 |
| M2 | Member in a bound channel | Mention, answer in the thread | Membership revoked before publish → nothing posted | Project computer, company rabbit | 42.0 |
| M3 | Member in an unbound channel, org host present | Checklist edits, opt-in, requester-only button, teleport, spend line | Non-requester click denied; Skip path; elevation revoked at run end | Org principal + one-run elevation | 42.1 |
| M4 | Member, rabbit in the same org | `+rabbit` route | Rabbit in another org refused | That rabbit's computer | 42.0 |
| M5 | Unlinked Slack user | Connect DM, link, replay exactly once | Link after 24 h → nothing replayed | Link completes as the Clerk user | 42.0, 42.2 |
| M6 | Slack Connect guest | Mention | Denied, nothing stored | Guest never admitted | 42.2 |
| M7 | Org admin, then a member | Install, routes, bind a channel, grants, caps, at-cap (`refuse` and `ask_admin`) | Stale write → 409 prompt; member sees read-only | `requireOrgAdmin` on every write | 42.2–42.4 |
| M8 | Seeded 20-message thread | Storage canary audit | Gateway crash mid-run; audit still finds zero non-mention canaries | Owner and platform Postgres, logs, home files | 42.0 storage card, B8 |
| M9 | EEA and non-EEA numbers | Code link, kill switch, STOP | Code from another number rejected; flag unknown → nothing admitted | Declared number only | 41.0, 41.1 |
| M10 | Linked WhatsApp owner | Voice both ways | STT down → text request, audio kept | Owner computer only | 41.2 |
| M11 | Linked owner, quiet hours set | Messaging first | Template outside the window; Telegram fallback; duplicate dropped | Owner derived from the machine | 41.2 |
| M12 | Linked owner with a booking and a purchase | In-chat approval vs purchase page | Exactly once across WhatsApp and Studio; GET preview does not consume; owner computer asleep | Clerk owner + action digest | 41.3 |
| M13 | Telegram user | Link with confirm, same conversation in Matrix | Leaked code without confirm does not link | Confirmed `from.id` | 41.4 |
| M14 | Owner with mixed channel states | Messaging list | Loading, empty, error, offline, stale; one failing row does not blank the page | Owner | 3g.3 |
| M15 | Allowlisted owner | Bridge link, receive, reply, unlink | Unlink survives a gateway crash | Allowlist + primary computer | 2701 US1–US4; no frame |

Lanes: every test runs on Web Desktop and Electron Desktop in the required e2e lane. M7 and M14 also run on Web Canvas and a Web Mobile viewport; M12 runs on the Web Mobile profile (its main surface). Native Mobile coverage is WS-17's lane on this SDK. Each lane asserts it executed at least one test.

## Dead code removed

| Item | Evidence | When |
|---|---|---|
| `shell/src/components/settings/sections/ChannelsSection.tsx`, `shell/src/components/settings/ChannelCard.tsx`, and the "channels" entry in `Settings.tsx` | The section is hidden (`Settings.tsx:90-96`). Its Discord, Slack and WhatsApp fields have no adapters (`startup/channels.ts:80-84` registers only telegram and push). | D5 |
| `ChannelId` values `whatsapp`, `discord`, `slack` (`channels/types.ts:1`) | No adapters | D5 |
| Their branches in `channels/format.ts:65-70` | Unreachable | D5 |
| Discord, Slack and WhatsApp hosts in `voice/channel-voice.ts:8-14` | Not used by any adapter | D5, with WS-14's ack |
| `apps/mobile/lib/gateway-client.ts:906` `getChannelStatus` | No callers | D5, with WS-17's ack |
| `home/apps/messages` (077 app) | No manifest; unreachable (2701 "Left in place") | D5, with its template entry |
| `packages/ui/src/messaging/WhatsAppSettingsPanel.tsx` | Replaced by `RabbitChannelPanel` | C1, after its tests move |
| Legacy BYO Telegram adapter: `channels/telegram.ts`, `channels/telegram-stream.ts`, the telegram branch in `startup/channels.ts`, `/api/settings/channels*` (`routes/settings.ts:330-370`) | Superseded by R-T1 | Standalone PR E1 (plan), contract step only, after the Telegram rabbit ships and `legacy_telegram_channel_active` is 0 for 14 days, or Hamed approves. Push stays on the channel manager. |

## Amendment notes

**Spec 540.**

- R-S8 replaces "automatically capture … bounded thread evidence" (requirement 7, and the gateway Slack README) with "mention only; fetched context is transient".
- R-S1–R-S11 add routes 3–4, grants, replay and spend. Settings UI is now in scope (540 requirement 10 said none).
- The ENG-85 stack #3609–#3617 must not persist non-mention Slack text before it merges (Q9).

**Spec 546.**

- Adds the kill switch, the Telegram fallback, Matrix-code linking, STOP, voice, messaging first with templates, and approval links.
- This lifts 546's "text first, no template or media" exclusions for EU/EEA under the flag.

**Spec 2701.**

- WS-13 takes over landing, surfacing and R-B2.
- Widening the allowlist needs a new Principle I sign-off.
- The `home/apps/messages` removal moves here.

## Risks and open questions for Hamed

- **Q1** Copy fixes: 3g.3 "QR code" → the 41.1 code flow; 41.1 greeting only as a reply (WhatsApp forbids a business-first message without a template); 3g.3 "confirms in Studio" → "asks before running". (All recommended.)
- **Q2** Telegram bot username. It must end in `bot`, so `@matrix_rabbit` (41.4) is not possible. Options: `@matrix_os_bot` (3g.3) or e.g. `@MatrixRabbitBot`. Also: "AI employee" (42.0, 42.2) vs "rabbit" in Slack admin copy.
- **Q3** The Discord row in 3g.3: remove for v1? (Recommended: no adapter exists.)
- **Q4** The bridge has no Figma frames. Accept the 2701 "Your chat apps" panel as the design?
- **Q5** Slack Connect guests: keep "Denied" read-only in v1? (The dropdown implies choices.)
- **Q6** With the WhatsApp kill switch off: send a non-AI notice pointing to Telegram, or nothing at all (the safest reading of the EU order)?
- **Q7** Spec number collision: rename the bridge spec to `2796-shared-messaging-bridge` before #3552 lands?
- **Q8** Studio v2 launch audience for the bridge: allowlist only, or a new sign-off to widen?
- **Q9** The ENG-85 stack: amend it to transient reads, or close it in favor of route 3 plus R-S8?
- **Q10** Wave: ship stack A (compliance) in wave 1 rather than wave 3? (Recommended: it fixes stored data today.)
- **Q11** "A thread it is in" (42.0, B8): should Matrix also answer and store thread replies without @Matrix in threads it already joined? That needs the `message.channels` event scope, so Slack would send Matrix every channel message (dropped unless in a Matrix thread). Recommended for v1: no, @mention only, and change the board copy.
- **Q12** At the cap: default `ask_admin` (Figma 42.4) or `refuse`? And should Ask-an-admin ship in v1?
- **Q13** OGG/Opus transcription has no owner. WS-14 adds OGG input to platform speech, or WS-13 transcodes to WAV on the owner computer (needs a bundled decoder on the VPS)?
- **Q14** Should "needs you" pings also go to a Slack DM (WS-6 FR-15 promises "inbox, Slack and phone"), and in which order relative to WhatsApp and Telegram?
- **Q15** Self-hosted machines linked to a Matrix account (spec 2707): can they be rabbit-channel targets in v1? Recommended: no, show "Available with a Matrix account".
- **Q16** ENG-755 (inbox refresh races): WS-13 (owns `ChatInbox.tsx`) or WS-5 (program table)?
- **Risk: Meta.** The approval of templates and the EU order can block R-W6. Telegram covers this.
- **Risk: Slack Marketplace review.** Assistant APIs and history rate limits for non-Marketplace apps.
- **Risk: dependencies.** Route 3 depends on the WS-11 org host computer (R-30, wave 3, same wave as this work) plus an org service principal that 2789 does not yet define. Voice depends on an OGG transcription path nobody owns yet (Q13). The SDK waits for WS-2 `packages/client` (wave 0).
- **Risk: Telegram naming.** The bot username cannot match the 41.4 copy (Q2).


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Waves (Q10 answered):** Stack A moves to Wave 1; WS-7 7D-L1 depends on it.
- **Asks answered:** WS-5 produces `ChatEphemeralContextPort`, `CanonicalChatActivityRetention` and the chat-header origin slot; `MessageOrigin` lands in WS-5's `packages/contracts/src/messaging-origin.ts` through the WS-2 contract PR. WS-6 produces `rabbits.resolveHandle` and, added here, `rabbit.routine.completed`. WS-11 produces the `org_service` principal, `resolveOrgAgentComputer` and `resolveGroupMembership`. WS-14 adds OGG/Opus transcription in D2 (Q13 answered). WS-15 adds an optional `attribution` field on ai-usage records for B6.
- **Names:** events are dot form (`messaging.changed`, `slack.mention`); the SDK module moves to `packages/client/src/messaging/**`.
- **Ownership (Q16 answered):** ENG-755 and the messaging-bridge `ChatInbox.tsx` belong to WS-13. `ChannelsSection.tsx` and `ChannelCard.tsx` are WS-13's (WS-15 no longer claims them).
- **Approvals:** agent approvals write through WS-4 `ApprovalDecisionPort` with `actor.via = "channel_link"`; chat-run approvals use the existing canonical `submitApproval`.
- **Moved to Hamed:** Q1–Q9, Q11, Q12, Q14, Q15 (open questions 6, 13, 14, 46, 55, 57).
