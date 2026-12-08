# 2795 plan: Messaging v2 (WS-13)

Ticket: ENG-769. Each stack is a GitHub native stack that shares ENG-769 and is linked from every layer.

Every layer:

- is a vertical slice (contract → platform/gateway → SDK → UI → tests);
- works behind `studio-v2` + `studio-v2-messaging` plus its kill switch;
- stays within 50 files and 3,000 additions;
- writes its failing tests first (red run recorded in the PR), following `docs/dev/testing-effectiveness.md`;
- fakes external providers (Slack, Meta, Telegram, STT/TTS vendors) at the HTTP boundary, with real Postgres for repositories.

## Ownership

**Owned exclusively by WS-13:**

- `packages/platform/src/`:
  - `slack/**`, `slack-home-transport.ts`, `slack-startup.ts`
  - `whatsapp/**`
  - `telegram/**` (new)
  - `messaging-rabbit/**` (new)
  - `messaging-bridge/**` (after #3555 lands)
  - `database/migrations/{whatsapp,messaging-v2}.ts`, `database/{whatsapp,messaging-v2}-migration-revision.ts`
- `packages/gateway/src/`:
  - `slack/**`, `messages/**`, `messaging-rabbit/**` (new)
  - `channels/{telegram,telegram-stream,format,types}.ts`
  - `startup/{slack-bridge,slack-company,slack-owner,slack-owner-client,messaging-rabbit}.ts`
- `packages/contracts/src/{messaging-v2,messaging-settings,messaging-origin,messaging-bridge,slack-bridge}.ts`
- `packages/client/src/namespaces/messaging.ts`
- `packages/ui/src/messaging/**`
- `shell/src/components/settings/sections/{MessagingSection,ChannelsSection}.tsx`, `shell/src/components/settings/ChannelCard.tsx`, `shell/src/app/slack/**`, `shell/src/app/approve/**` (new), `shell/src/components/auth/SlackOAuthCompletion.tsx`, `shell/src/lib/slack-oauth-completion.ts`
- `desktop/src/renderer/src/features/settings/sections/MessagingSection.tsx`
- `distro/messaging-bridge-host/**` (D6), `home/apps/messages/**` (deleted in D5)
- `scripts/messaging/**`
- Tests:
  - `tests/platform/{slack,whatsapp,telegram,messaging}-*`
  - `tests/gateway/{slack,messages,messaging}-*` and `tests/gateway/channels/telegram*`
  - `tests/ui/messaging/**`, `tests/e2e/messaging/**`, `tests/perf/messaging/**`, `tests/integration/messaging/**`
- `specs/2795-messaging-v2/**`, plus amendment pointer sections appended to specs 540, 546 and 2701.

**Shared files, additive single-line changes only:**

- `packages/contracts/src/index.ts` and `packages/contracts/package.json` (one export each)
- `packages/gateway/src/server.ts` (one import + one call; the file is at 1,970 of 2,000 lines, so the coordinator checks the budget across workstreams), `packages/platform/src/platform-startup.ts` (at most four lines through `createMessagingRuntimes()`), `packages/platform/src/database/run-migrations.ts` (one registration)
- The platform-served app-shell route list (one entry for `/approve`, C5)
- `packages/platform/src/feature-flags/server-flags.ts` (new keys in `PLATFORM_FEATURE_FLAGS`)
- `packages/platform/src/account-deletion/adapters.ts` (cleanup entries)
- `packages/client/src/index.ts` (namespace registration)
- Settings section registry (WS-15) and `shell/src/components/Settings.tsx` (D5 removes one hidden entry)

**Not touched; consumed through interfaces:**

- `gateway/src/chat/**` (WS-5)
- `gateway/src/company-brain/**` (WS-7)
- `gateway/src/voice/**` (WS-14), except removing dead hosts in `channel-voice.ts:8-14`, coordinated with WS-14 in D5

## Waves and order

| Stack | Wave | Base | Note |
|---|---|---|---|
| A | 1 (recommended; program default 3, see spec Q10) | main | Independent compliance fix. A1 needs only the WS-5 port, or ships the degradation |
| B | 3 | main after A | B1 needs WS-2 `packages/client` (wave 0). B3's group option and B4 need WS-11 asks (same wave: B4 starts after the WS-11 org-host layer merges). B5 needs the WS-6 handle lookup |
| C | 3 | main | C1 needs WS-2 `packages/client`. C3 needs OGG transcription (spec Q13; WS-14 is wave 2 but has no OGG item). C4 needs WS-4 inbox (wave 1) and WS-6 `rabbit.needs_you` (wave 1). C5 needs canonical Chat approvals (exist) and WS-4 approvals for agent kinds. C6 needs the WS-5 origin slot |
| D | 3 | main after ENG-535 #3552–#3558 + #4068 merge | Hamed approval + live evidence |
| E | 3, gated | main after C2 | Standalone PR E1, gated on 14 days of zero legacy Telegram use |

Stacks A, B, C and D are independent of each other, except that B builds on A's `messaging-v2.ts` contract file. Stacks B and C both touch `messaging-v2.ts` and the migration file; whichever lands second rebases (additive sections only, no reordering).

Every dependency marked "asks" in the spec's "Cross-workstream asks" table goes through the coordinator as a WS-2 contract PR before the dependent layer leaves draft.

---

## Stack A: `messaging-v2-slack-storage` (2 layers)

### A1 `fix(slack): store only messages sent to Matrix`

Frames: 42.0 compliance row 3141:87644; B8 3161:111423.

**Files:**

- `packages/contracts/src/messaging-v2.ts` (new): `SLACK_STORED_CONTENT = ["mention","dm","matrix_reply"]` and `SLACK_THREAD_CONTEXT_MARKER`
- `packages/contracts/src/index.ts`, `packages/contracts/package.json` (+1 line each)
- `packages/gateway/src/slack/company-service.ts`:
  - `request_text` = mention only;
  - thread context goes to the ephemeral port;
  - the Brain capture gets mention text only.
- `packages/gateway/src/slack/ephemeral-context.ts` (new). Adapter over WS-5 `ChatEphemeralContextPort`:
  - in-memory map, 256 entries × 16 KiB, 30 min TTL, `close()` clears it;
  - without the port, it adds the existing "context unavailable" marker and stores nothing.
- `packages/gateway/src/slack/README.md`
- `specs/540-slack-company-brain/spec.md` (appended "Amendment (2795)" pointer)
- Tests:
  - `tests/gateway/slack-company-service.test.ts`
  - `tests/gateway/slack-ephemeral-context.test.ts` (new)
  - `tests/integration/messaging/slack-storage-audit.test.ts` (new)

**Failing tests first:**

1. The storage audit seeds 20 thread messages with unique canaries and runs a route-2 request through the real company service, real repositories on real Postgres and a deterministic fake model. It then scans all text/jsonb columns, captured stdout/stderr and text files under the test `$MATRIX_HOME`. It must assert that the mention canary is present and that non-mention canaries are absent. Today it fails: the canaries are found in `slack_company_inbox.request_text`, `company_brain_documents.text` and the canonical Chat user turn. The red run is recorded in the PR.
2. `request_text` equals the truncated mention.
3. A retry after restart re-fetches context and never reads it from storage.

**Acceptance:**

- The audit is green, and it is non-vacuous: at least one canary is seeded and the mention canary is found.
- Route-2 answers still cite thread context when the port is present.

**Dependencies:** WS-5 `ChatEphemeralContextPort`. If it has not landed, the coordinator adds the interface through a WS-2 contract PR, and A1 ships the documented degradation.

### A2 `feat(slack): scrub stored Slack context and show what Matrix stores`

Frames: 42.0 3141:87648; B5 3161:110165 (the copy only).

**Files:**

- `packages/gateway/src/slack/storage-scrub.ts` (new): idempotent, batches of 100, revisioned Brain writes, `slack_storage_scrub_version`
- `packages/gateway/src/startup/slack-company.ts` (runs the scrub after the schema ensure)
- `scripts/messaging/slack-storage-audit.ts` (new): read-only CLI for test VPSes
- `packages/ui/src/messaging/SlackStorageNotice.tsx` (new), `packages/ui/src/messaging/index.ts`
- `shell/src/components/settings/sections/MessagingSection.tsx`, `desktop/src/renderer/src/features/settings/sections/MessagingSection.tsx` (render the notice)
- Tests:
  - `tests/gateway/slack-storage-scrub.test.ts`
  - `tests/ui/messaging/slack-storage-notice.test.tsx`

**Failing tests first:**

1. Seed a legacy request with retrieved Brain context and no fetched thread. Recover the exact mention in the inbox, canonical turn and Brain copy from the stored event and source identities. Include literal generated headings in the mention and verify that all three copies preserve the whole owner text while removing derived context. After enqueue succeeds and inbox acknowledgment is interrupted, retry settles the same canonical turn.
2. A second run makes no writes.
3. Brain sources get a new revision, and their old revision is not searchable.
4. A crash mid-batch resumes.

**Acceptance:**

- The audit script reports 0 on the preview VPS.
- The notice matches B8 copy on Web Desktop and Electron.

---

## Stack B: `messaging-v2-slack-routes` (6 layers)

### B1 `feat(slack): route switches, connect DM and replay for unlinked people`

Frames: 42.2 3141:87813; 42.0 3141:87648.

**Files:**

- `packages/contracts/src/messaging-v2.ts`: `SlackRouteSettings`, `SlackWorkspaceSummary`, `MessagingError`, `MessagingChangedEvent`
- `packages/platform/src/database/migrations/messaging-v2.ts` (new: `slack_route_settings`, `slack_pending_replays`), `packages/platform/src/database/run-migrations.ts` (+1), `packages/platform/src/database/messaging-v2-migration-revision.ts` (new), `packages/platform/src/slack/database.ts` (same new binding columns in its ensure)
- `packages/platform/src/slack/`:
  - `route-settings.ts` (new; revision-checked)
  - `replay.ts` (new; encrypted, 3 per user, 24 h, sweep)
  - `settings-routes.ts` (new: `GET`/`PUT` routes, `GET` summary)
  - `routes.ts`: unlinked sender → connect DM + hold; disabled route → one notice; replay on `link/complete`
- `packages/platform/src/feature-flags/server-flags.ts` (+`studioV2Messaging`, `messagingSlackRoutes`)
- `packages/client/src/namespaces/messaging.ts` (new: `overview`, `slack.routes`, `slack.summary`), `packages/client/src/index.ts` (+1)
- `packages/ui/src/messaging/slack/SlackWorkspacePanel.tsx`, `packages/ui/src/messaging/slack/SlackRouteToggles.tsx` (new)
- The two `MessagingSection.tsx` wrappers
- Tests:
  - `tests/platform/slack-route-settings.test.ts`, `tests/platform/slack-replay.test.ts`
  - `tests/ui/messaging/slack-workspace-panel.test.tsx`
  - `tests/e2e/messaging/m5-unlinked-replay.e2e.test.ts`, `tests/e2e/messaging/m6-guests.e2e.test.ts`

**Failing tests first:**

1. An unlinked DM produces exactly one connect DM in 24 h.
2. After linking, the held message is admitted once, and the replay row is deleted in the same transaction (two independent Postgres connections race the replay and a new message).
3. A fourth held message from the same user is refused, also under concurrent inserts.
4. A stale `PUT` returns 409.
5. A non-admin `PUT` returns 403.
6. The toggle paints optimistically and keeps the user's value with a keep-mine/use-theirs prompt on 409.
7. The migration and the `slack/database.ts` ensure succeed in both orders on an empty database, and the previous host bundle's queries still work after the expand.

**Acceptance:** M5 and M6 pass, and R-P1 passes for the Slack panel. Figma side-by-side: 42.2 3141:87813 (Workspace and Routes groups).

### B2 `feat(slack): in-place progress checklist, requester-only approvals and teleport`

Frames: 42.1 3141:87652; 42.0.

**Files:**

- `packages/platform/src/slack/`:
  - `api.ts` (+`updateMessage`, `postEphemeral`, `setAssistantStatus`)
  - `interaction-routes.ts` (new `/webhooks/slack/interactions`; returns 200 within the 3 s Slack limit, then relays)
  - `progress-routes.ts` (new `/internal/slack/progress`)
  - `security.ts` (interaction signature)
- `packages/gateway/src/slack/`:
  - `progress-reporter.ts` (new; throttle 1.5 s, 40 edits, 12 items)
  - `company-service.ts`, `personal-service.ts` (emit progress and approval prompts)
  - `liveness-watchdog.ts` (new; 10 min "still working", 30 min failure; consumes WS-4 `watchdog.stall` when present, local timer until then)
- `packages/gateway/src/startup/slack-company.ts`
- Tests:
  - `tests/platform/slack-interactions.test.ts`
  - `tests/gateway/slack-progress-reporter.test.ts`
  - `tests/perf/messaging/slack-ack.perf.test.ts` (R-P2, R-P3, R-P9)
  - `tests/e2e/messaging/m1-dm.e2e.test.ts`, `tests/e2e/messaging/m2-bound.e2e.test.ts`

**Failing tests first:**

1. A non-requester click gets an ephemeral denial and no decision.
2. A double click decides once (R-X3).
3. The checklist uses `chat.update`, never a second `postMessage`.
4. The teleport link uses `matrixChatHandoffUrl`.
5. The watchdog fires at 10 and 30 min (fake timers).
6. An interaction whose relay takes 5 s still gets its 200 within 3 s, and the prompt is edited only after the owner confirms.

**Dependencies:** canonical Chat `submitApproval` (exists on main); WS-4 `agents.approvals.decide` for coding-agent approvals.

### B3 `feat(slack): bind channels to routes with who-can-ask and tool grants`

Frames: 42.3 3141:88153.

**Files:**

- Migration: `slack_channel_bindings` expand + backfill, and `slack_channel_grants`
- `packages/platform/src/slack/`: `repository.ts`, `channel-routes.ts` (new: list paginated, `PUT` binding, grants `PUT`/`DELETE`), `people-routes.ts` (new: linked people, R-S12), `channel-directory.ts` (new: live `users.conversations`, name LRU), `routes.ts` (who-can-ask check)
- `packages/gateway/src/slack/grant-policy.ts` (new): run-scoped tool allowlist from grants
- `packages/contracts/src/messaging-v2.ts`: `SlackChannelRouteRow`, `SlackChannelGrant`
- Client namespace: `slack.channels`, `slack.grants`
- `packages/ui/src/messaging/slack/SlackChannelsTable.tsx`, `BindChannelDialog.tsx`, `SlackLinkedPeopleList.tsx` (new; WS-3 virtualised list; Web Mobile stacked cards), `SlackAdminTabs.tsx` (Workspace / Channels / Spend)
- Tests:
  - `tests/platform/slack-channel-routes.test.ts`
  - `tests/gateway/slack-grant-policy.test.ts`
  - `tests/ui/messaging/slack-channels-table.test.tsx`

**Failing tests first:**

1. A group-only channel refuses a non-member.
2. Grant removal takes effect on the next message.
3. The old binding row still routes as `project` after the backfill (expand compatibility with the previous host bundle).
4. "Bind a channel" lists only channels the bot is in; a channel the bot left shows the invite hint.
5. The linked-people list with 0 members shows "No members yet".

**Acceptance:** Figma side-by-side for 42.3 3141:88153 and the 42.2 "View" list. R-P5 for the people list.

**Dependencies:** WS-11 group-membership check (an ask). Until it lands, the group option is hidden and the channel-members default is used.

### B4 `feat(slack): answer unbound channels on the org agent computer`

Frames: 42.1 3141:87652 (Slack window 3141:87734).

**Files:**

- `packages/platform/src/slack/`:
  - `home-resolver.ts` (unbound → WS-11 `OrgComputerRef`, the org host)
  - `elevation.ts` (new; 15 min, requester-only)
  - `interaction-routes.ts` (opt-in action)
- Migration: `slack_request_elevations`
- `packages/gateway/src/slack/org-service.ts` (new): company flow with the org service principal (WS-11 ask), public reply, channel grants only, elevation merge for one run, "Use my access once" / "Skip"
- Flag `messaging-slack-routes`
- Tests:
  - `tests/platform/slack-elevation.test.ts`
  - `tests/gateway/slack-org-service.test.ts`
  - `tests/e2e/messaging/m3-unbound.e2e.test.ts`

**Failing tests first:**

1. A missing org computer produces one "not set up" notice per channel per day.
2. The opt-in prompt states that the answer is public.
3. The elevation is revoked when the run ends.
4. A tool outside the grants is refused.

**Dependencies:** WS-11 `OrgComputerRef` (org host, 2789 R-30) and the org service principal (an ask). Hard blocker; the layer stays draft until they land.

### B5 `feat(slack): route @Matrix +rabbit to that rabbit's computer`

Frames: 42.0 row 4.

**Files:**

- `packages/platform/src/slack/`: `mention-parser.ts` (new; `+<handle>` with `SAFE_SLUG`), `home-resolver.ts`
- `packages/gateway/src/slack/rabbit-route.ts` (new)
- Contracts: `slack.mention` event (the name WS-6 consumes)
- Tests:
  - `tests/platform/slack-mention-parser.test.ts`
  - `tests/e2e/messaging/m4-rabbit-route.e2e.test.ts`

**Failing tests first:**

1. An unknown handle gets a fixed reply.
2. A rabbit in another org is refused.
3. Route 4 turned off falls back to no dispatch.

**Dependencies:** WS-6 rabbit lookup by handle within an org (an ask); WS-11 `PersonRef` `ai_employee` link.

### B6 `feat(slack): attribute spend per requester with monthly caps`

Frames: 42.4 3141:88506.

**Files:**

- Migration: `slack_requester_spend`, `slack_spend_events`
- `packages/platform/src/slack/`:
  - `spend.ts` (new): reserve via conditional `UPDATE`, settle idempotently, 24 h reservation sweep; reserve and settle write `slack_spend_events` and `slack_requester_spend` in one transaction
  - `spend-policy.ts` (new): org default cap, ceiling, `at_cap_action`
  - `spend-routes.ts` (new: list by month, set cap, policy, `/internal/slack/spend`)
  - `routes.ts` (at-cap `refuse` or `ask_admin` hold through the replay table)
- `packages/gateway/src/slack/spend-reporter.ts` (new)
- Client: `slack.spend`
- `packages/ui/src/messaging/slack/SlackSpendTable.tsx` (new)
- Tests:
  - `tests/platform/slack-spend.test.ts`
  - `tests/perf/messaging/settings-tables.perf.spec.ts` (R-P5)
  - `tests/e2e/messaging/m7-admin.e2e.test.ts`

**Failing tests first:**

1. With $18 already spent against the $20 monthly cap, two concurrent requests each reserving $2 admit exactly one. With $19.50 already spent, both are refused.
2. A duplicate settle callback is a no-op.
3. A leaked reservation is released after 24 h.
4. An empty month shows the empty state, not "$0 under cap".
5. `ask_admin` holds the request, creates one admin needs-you item and replays once after the cap is raised; expiry deletes the hold.
6. The reply's spend line shows the settled amount and the requester's cap.

**Acceptance:** Figma side-by-side for 42.4 3141:88506 (month select, bars, Caps group).

**Dependencies:** WS-15 ai-usage `attribution` field (optional emit); WS-4 inbox for the admin item (`ask_admin` stays hidden without it).

---

## Stack C: `messaging-v2-rabbit-channels` (6 layers)

### C1 `feat(whatsapp): EU-first kill switch, Matrix-code linking and STOP`

Frames: 41.0 3140:86585; 41.1 3140:86930; 3g.3 3048:11353.

**Files:**

- `packages/platform/src/whatsapp/`:
  - `kill-switch.ts` (new; `messaging-whatsapp-rabbit`, `whenUnknown: false`)
  - `service.ts` (switch checks, STOP, non-EEA pointer, greeting only as a reply)
  - `repository.ts` (`matrix_code` challenges bound to `declared_sender`)
- Migration: `whatsapp_link_challenges` expand, `messaging_rabbit_preferences`
- `packages/platform/src/messaging-rabbit/`: `overview-routes.ts`, `link-routes.ts`, `preferences-routes.ts`, `startup.ts` (new)
- `packages/platform/src/platform-startup.ts` (+1)
- Contracts: `RabbitChannel`, `RabbitConnectionStatus`, `RabbitLinkStart`, `RabbitPreferences`, `MessagingOverview`
- Client: `overview`, `rabbit.*`
- `packages/ui/src/messaging/`:
  - `MessagingOverviewList.tsx` (new, 3g.3)
  - `RabbitChannelPanel.tsx` (new, 41.1 right; supersedes `WhatsAppSettingsPanel.tsx`, which is deleted in this layer after its tests move)
- Tests:
  - `tests/platform/whatsapp-kill-switch.test.ts`, `tests/platform/whatsapp-matrix-code-link.test.ts`
  - `tests/ui/messaging/messaging-overview-list.test.tsx`
  - `tests/e2e/messaging/m9-whatsapp-link.e2e.test.ts`, `tests/e2e/messaging/m14-overview-states.e2e.test.ts`

**Failing tests first:**

1. A code sent from a number other than the declared one is rejected and counts toward the 5 attempts.
2. With the flag unknown, nothing is admitted.
3. STOP revokes queued jobs.
4. The overview shows "stale" after 5 min without a check.
5. "Connected" is never shown without a verified link.
6. Settings offers the `wa.me` link with the code prefilled, and no WhatsApp message is sent before the user's first message.

**Acceptance:** Figma side-by-side for 41.1 3140:86930 (WhatsApp group 3140:86650) and 3g.3 3048:11353.

### C2 `feat(telegram): Telegram rabbit on the canonical Chat`

Frames: 41.4 3158:148770.

**Files:**

- `packages/platform/src/telegram/` (all new): `config.ts` (rejects a bot username that does not end in `bot`), `bot-api.ts` (10 s timeouts, `redirect: "error"`), `repository.ts` (mirrors `whatsapp/repository.ts`), `service.ts` (reuses `whatsapp/agent-client.ts` through an injected channel), `routes.ts` (webhook + confirm), `startup.ts`
- Migration: `telegram_*`
- `packages/platform/src/account-deletion/adapters.ts` (+Telegram cleanup)
- Flag `messaging-telegram-rabbit`
- `packages/gateway/src/startup/channels.ts` (deprecation log and the `legacy_telegram_channel_active` event, for E1's gate)
- `RabbitChannelPanel.tsx` (Telegram variant: deep link + confirm)
- Tests:
  - `tests/platform/telegram-bot-api.test.ts`, `tests/platform/telegram-repository.test.ts`, `tests/platform/telegram-service.test.ts`
  - `tests/perf/messaging/webhook-ack.perf.test.ts` (R-P4)
  - `tests/e2e/messaging/m13-telegram.e2e.test.ts`

**Failing tests first:**

1. A wrong secret token returns 401.
2. A start without the owner's confirm does not link.
3. A replayed `update_id` is a no-op.
4. Per-sender order is serialized.
5. Account deletion erases Telegram rows.

### C3 `feat(messaging): voice notes both ways on WhatsApp and Telegram`

Frames: 41.2 3140:87453.

**Files:**

- `packages/gateway/src/messaging-rabbit/` (new):
  - `inbound-media.ts`: 10 MiB `bodyLimit`, store under `~/data/messaging/voice/` (async `fs/promises`, `{ flag: 'wx' }`), transcribe through the Q13 path
  - `speak.ts`: ≤ 600 characters → OGG/Opus ≤ 1 MiB
  - `temp-files.ts`: `matrix-voice-*` cleanup, `lstat` sweep
- `packages/gateway/src/startup/messaging-rabbit.ts` (new), `packages/gateway/src/server.ts` (+1)
- `packages/platform/src/whatsapp/cloud-api.ts` (media download/upload, audio send)
- `packages/platform/src/telegram/bot-api.ts` (`getFile`, `sendVoice`)
- `packages/platform/src/messaging-rabbit/voice.ts` (new)
- Tests:
  - `tests/gateway/messaging-rabbit-media.test.ts`
  - `tests/platform/messaging-rabbit-voice.test.ts`
  - `tests/integration/messaging/voice-turn.test.ts` (R-P6)
  - `tests/e2e/messaging/m10-voice.e2e.test.ts`

**Failing tests first:**

1. An 11 MiB note is refused with the text reply.
2. STT failure keeps the audio and asks for text.
3. A 601-character reply goes out as text.
4. Temp files are gone after a thrown transcode.

**Dependencies:** WS-14 `speech:synthesize` (2791 SY-1, Opus output) for replies. OGG/Opus **transcription** has no owner: platform speech is WAV-only (`speech/DOMAIN.md:23`) and 2791 has no OGG input item. Spec Q13 decides between WS-14 adding OGG input and WS-13 transcoding to WAV on the owner computer; a bounded decoder spike runs first either way. Until then C3 ships replies-as-voice only, and inbound voice gets the "please send text" reply.

### C4 `feat(messaging): the rabbit messages first`

Frames: 41.2 3140:87453 (reminder, done, needs-you bubbles).

**Files:**

- `packages/platform/src/messaging-rabbit/` (new): `notify-routes.ts` (`/internal/messaging/notify`), `outbox.ts` (leased, fenced), `quiet-hours.ts`, `channel-choice.ts`
- `packages/platform/src/whatsapp/templates.ts` (new)
- Migration: `messaging_rabbit_outbox`
- `packages/gateway/src/messaging-rabbit/notify-client.ts` (new; subscribes to WS-4 inbox items on `agents.stream.subscribe` and WS-6 `rabbit.needs_you`)
- Tests:
  - `tests/platform/messaging-rabbit-outbox.test.ts`, `tests/platform/messaging-quiet-hours.test.ts`
  - `tests/e2e/messaging/m11-message-first.e2e.test.ts`

**Failing tests first:**

1. A ping at 23:00 owner time is sent at 08:00.
2. The 4th ping in an hour is deferred.
3. A WhatsApp send at 23 h 55 min uses a template.
4. When WhatsApp is not allowed, the ping goes to Telegram.
5. "Message first" off sends nothing.
6. A duplicate `dedupeKey` within 7 days is dropped.

**Dependencies:** WS-4 inbox items (2782 INB-2); WS-6 `rabbit.needs_you` (2784). Meta template approval is an external blocker; the Telegram path ships first.

### C5 `feat(messaging): approvals in chat and approval links for purchases`

Frames: 41.3 3140:87956 (approval page 3140:87519).

**Files:**

- `packages/platform/src/messaging-rabbit/`: `approval-links.ts` (pending → submitting → decided with a 30 s lease), `approval-routes.ts` (new; GET renders only, POST decides), `approval-relay.ts` (new; decision to the owner gateway through `whatsapp/agent-client.ts`)
- The platform-served app-shell route list (+`/approve`)
- Migration: `messaging_approval_links`
- `packages/platform/src/whatsapp/cloud-api.ts` (interactive buttons), `packages/platform/src/telegram/bot-api.ts` (inline keyboard)
- `shell/src/app/approve/[token]/page.tsx` (new), `packages/ui/src/messaging/ApprovalLinkCard.tsx` (new; hitstop on approve)
- Client: `messaging.approvals.view` / `messaging.approvals.decide`
- Tests:
  - `tests/platform/messaging-approval-links.test.ts`
  - `tests/ui/messaging/approval-link-card.test.tsx`
  - `tests/e2e/messaging/m12-approvals.e2e.test.ts`

**Failing tests first:**

1. A spending approval never gets an in-chat button.
2. A token is used once; the second use shows "Already decided in Studio".
3. A mismatched action digest is refused.
4. A spending link expires after 1 h.
5. A signed-out visitor is sent to sign-in without consuming the token.
6. A link-preview GET (no session, preview user agent) changes nothing.
7. A relay failure returns the link to `pending` after its lease, and a retry applies the decision once.

**Acceptance:** M12 on the Web Mobile profile and Web Desktop; R-P8. Figma side-by-side for 41.3 3140:87956 (card 3140:87517). The PR notes that `/approve` needs the platform/app-shell deploy.

**Dependencies:** canonical Chat `submitApproval` (exists); WS-4 `agents.approvals.decide` for agent approvals; WS-6 action class `spend_money`.

### C6 `feat(messaging): show the channel conversation in Matrix`

Frames: 41.2 Matrix 3140:87017; 41.4 Matrix 3158:148817.

**Files:**

- `packages/contracts/src/messaging-v2.ts`: `MessageOrigin` (channel + masked sender). The field on canonical Chat messages comes through a WS-2 contract PR.
- `packages/platform/src/whatsapp/agent-client.ts` and `packages/platform/src/telegram/service.ts` (send the origin)
- `packages/ui/src/messaging/ChannelOriginChip.tsx`, `packages/ui/src/messaging/ChannelChatHeader.tsx` (new; mounted in the WS-5 header slot)
- Tests:
  - `tests/ui/messaging/channel-origin.test.tsx`
  - `tests/e2e/messaging/m13-telegram.e2e.test.ts` (extended: the Matrix side shows the same turns)

**Failing tests first:**

1. The header shows "Chat · via WhatsApp +49 •••• 2210".
2. The chip never shows a raw number.

**Dependencies:** WS-5 header slot and message metadata.

---

## Stack D: `messaging-v2-bridge` (6 layers; after ENG-535 lands)

The bridge host is a running primary machine, so D-layer live evidence uses an allowlisted test owner.

### D1 `feat(messaging): Your chat apps in the Messaging list, on the SDK`

Frames: 3g.3 3048:11353 (no bridge frame; spec Q4).

**Files:**

- `packages/ui/src/messaging/bridge-client.ts`: moves onto `@matrix-os/client` `messaging.bridge.*` (lint boundary)
- `packages/client/src/namespaces/messaging.ts`
- `packages/ui/src/messaging/MessagingOverviewList.tsx` ("Your chat apps" row)
- `packages/ui/src/messaging/ChatAppsPanel.tsx` (Web Mobile full-screen)
- `specs/2701-shared-messaging-bridge/spec.md` (amendment pointer; rename per Q7)
- Tests: `tests/ui/messaging/chat-apps-row.test.tsx`, `tests/e2e/messaging/m15-bridge.e2e.test.ts`

**Failing tests first:**

1. A non-allowlisted owner sees "Not available yet" and no action.
2. The row shows a stale badge after 5 min.

### D2 `fix(messaging): erase bridge data on account deletion and make unlink durable` (ENG-750, ENG-752)

**Files:**

- `packages/platform/src/messaging-bridge/`: `identity.ts`, `routes.ts`, plus a new deletion adapter
- `packages/platform/src/account-deletion/adapters.ts` (+1)
- `packages/gateway/src/messages/`: `bridge-service.ts`, `bridge-store.ts`
- Tests: `tests/platform/messaging-bridge-deletion.test.ts`, `tests/gateway/messages/bridge-unlink-durable.test.ts`

**Failing tests first:**

1. Deleting the account logs out every bridge account and revokes the owner token.
2. An unlink survives a gateway crash.

### D3 `fix(messaging): bridge delivery status and inbox refresh races` (ENG-746, ENG-755)

ENG-755 is listed under WS-5 in the program table, but its code (`packages/ui/src/messaging/ChatInbox.tsx`) is owned here. The coordinator confirms the owner before this layer starts (spec Q16).

**Files:**

- `packages/gateway/src/messages/`: `bridge-sync.ts`, `bridge-store.ts`
- `packages/ui/src/messaging/`: `ChatInbox.tsx`, `use-bridge-changes.ts`
- Tests

**Failing tests first:**

1. "Delivered" is shown only after the bridge status event.
2. A refresh in flight never overwrites a newer revision.

### D4 `fix(messaging): sync budget, backfill past the cap, link-step deadline` (ENG-747, ENG-753, ENG-754)

**Files:**

- `packages/gateway/src/messages/bridge-sync.ts`
- `packages/platform/src/messaging-bridge/host-client.ts`
- Tests

**Failing tests first:**

1. A `/sync` over 16 MiB is retried with a smaller timeline.
2. A gap beyond 10 pages resumes on the next pass.
3. A step that completes at 49 s reports linked.

### D5 `refactor(messaging): remove dead messaging code`

**Files (deletions):**

- `shell/src/components/settings/sections/ChannelsSection.tsx`, `shell/src/components/settings/ChannelCard.tsx`, and the "channels" entry in `shell/src/components/Settings.tsx`
- `ChannelId` values `whatsapp`, `discord`, `slack` (`packages/gateway/src/channels/types.ts`) and their branches in `format.ts`
- The Discord, Slack and WhatsApp hosts in `packages/gateway/src/voice/channel-voice.ts:8-14` (with WS-14's ack)
- `apps/mobile/lib/gateway-client.ts` `getChannelStatus` (with WS-17's ack)
- `home/apps/messages/**` and its template references

Tests: update `tests/gateway/channels/*` and `tests/default-apps/*`.

**Failing tests first:** a test asserting that none of these exports or paths is imported anywhere, using `rg`-based repository tests (the `tests/repository` pattern).

**Acceptance:** typecheck, `check:patterns` and the production shell build pass.

### D6 `fix(messaging-bridge-host): rotate credentials, restore without reviving tokens, cap media` (ENG-748, ENG-749, ENG-751)

**Files:**

- `distro/messaging-bridge-host/**` (rotation script that revokes the old secret, restore procedure that re-applies revocations, media quota and off-Postgres media store)
- `packages/platform/src/messaging-bridge/host-client.ts` (accept two secrets during rotation)
- `docs/dev/` runbook pointer (public-safe; private details stay in the private support system)
- Tests: `tests/platform/messaging-bridge-rotation.test.ts`, `tests/integration/messaging/bridge-restore-revocation.test.ts`

**Failing tests first:**

1. After rotation, a request signed with the old secret is refused.
2. A restore from a backup taken before a revocation keeps that token revoked.
3. An upload past the media quota is refused with a fixed error and nothing lands on the Postgres volume.

**Gate:** together with D2–D4, this layer is required before the allowlist widens (spec R-B2, Q8).

---

## Standalone E1 `refactor(channels): remove the legacy bring-your-own Telegram bot` (gated)

Moved out of stack D: it is unrelated to the bridge, and its 14-day gate would otherwise block the bridge stack's merge. It is a standalone PR on ENG-769.

**Files (deletions):**

- `packages/gateway/src/channels/{telegram,telegram-stream}.ts`
- The telegram branch in `packages/gateway/src/startup/channels.ts`
- `/channels` routes in `packages/gateway/src/routes/settings.ts:330-370`
- `packages/gateway/src/index.ts` export (`createTelegramAdapter`)

**Before this layer:** C2 adds a one-release deprecation log, plus the `legacy_telegram_channel_active` PostHog event, emitted when `config.json` `channels.telegram.enabled` is set.

**Gate:** the event is at 0 for 14 days, or Hamed approves. The PR stays draft until then.

---

## Size estimates (additions, files)

| Layer | Additions | Files |
|---|---|---|
| A1 | ~900 | 9 |
| A2 | ~800 | 9 |
| B1 | ~2,400 | 18 |
| B2 | ~2,200 | 14 |
| B3 | ~2,600 (people list and bind dialog added) | 18 |
| B4 | ~2,000 | 10 |
| B5 | ~900 | 7 |
| B6 | ~2,700 (spend policy and `ask_admin` added) | 15 |
| C1 | ~2,600 | 20 |
| C2 | ~2,800 | 16 |
| C3 | ~2,200 | 13 |
| C4 | ~2,300 | 11 |
| C5 | ~2,700 (relay and lease added) | 15 |
| C6 | ~800 | 8 |
| D1 | ~900 | 7 |
| D2 | ~1,100 | 7 |
| D3 | ~1,000 | 6 |
| D4 | ~1,200 | 5 |
| D5 | deletion-heavy | < 30 |
| D6 | ~1,100 | 8 |
| E1 | deletion-heavy | < 10 |

Any layer that grows past 3,000 additions is split on the platform/UI boundary before review. B6, C2 and C5 are within 10 % of the cap, so their split lines are fixed now:

- B6 → `ask_admin` (hold, admin item, replay) moves to a follow-on layer if needed; the stack then has 7 layers, so B5 would move to its own stack after B merges (the 6-layer rule holds).
- C2 → the Telegram link-and-confirm UI moves into C6 (which is ~800 additions).
- C5 → the Telegram inline keyboard moves into C6.

If a split would push a stack past 6 layers, the overflow becomes a follow-on stack after the first merges, never a seventh layer.

## Per-layer gates (all layers)

- `bun run typecheck`, `bun run check:patterns` and the focused tests (`pnpm exec vitest run <paths>`).
- react-doctor on `packages/ui` and `shell` for React changes.
- `bun run build:shell:production` when `shell/` changes.
- A Figma side-by-side for the named frames.
- Live evidence on a preview VPS (Web Canvas, Web Desktop, Web Mobile) and on Electron on the Mac.
  - The bridge needs a running primary machine (preview VPSes are refused), so D-layer evidence uses an allowlisted test owner.
- Greptile 5/5 on the current head. Hamed approves merges; agents never merge.
- Zero-bug rule: no WS-13 feature layer is marked ready while a high WS-13 bug is open (spec "Quality bar").
- Each layer emits its PostHog events from the spec list and adds its panel to the "Messaging" SLO dashboard.
- Every new React file uses only `packages/ui` components and `@matrix-os/brand` tokens; ⌘K entries (spec R-U4) ship with the UI that they open.
- Bug fixes record red/green proof (the failing test on the original fault, then green), per `docs/dev/testing-effectiveness.md`.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering connecting Slack, WhatsApp and Telegram, what the rabbit does in each, limits, and the bridge. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-13 builder (ENG-769), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_messaging` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-769 and from that last layer's PR body.
