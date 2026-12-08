# 2790 plan: Discover & automate (WS-12)

Spec: `spec.md` · Ticket: ENG-768 (all stacks share it; each PR links ENG-768 and its native stack) · Waves: the spikes run in Wave 2 (no PR; S2 after WS-14 B2 lands), and all four stacks ship in Wave 3 (program spec) · Worktree: `../matrix-os-ws12-discover`

**Stack bases.** Every stack is its own GitHub native stack based on `main`. A stack that depends on another stack's layer starts only after that layer has **merged to `main`** (never based on an unmerged branch of another stack). Order: A1 merged → Stack C starts; A6 merged → Stack B starts; A6 and C4 merged → Stack D starts.

**Same-wave dependencies (Wave 3).** WS-11 (2789) and WS-14 Stack D (2791 D1, interview mode) land in the same wave. The layers that need them (A1 org principal, A4 voice, D5 app sharing) ship with the dependency stubbed behind the flag and are acceptance-checked only once the dependency merges. The "Needs from other workstreams" items in the spec go to the WS-2 coordinator as contract PRs at the start of Wave 3.

## Ownership

**Owned exclusively by WS-12**
- `packages/contracts/src/discovery/**`
- `packages/gateway/src/discovery/**`, `packages/gateway/src/startup/discovery.ts`
- `packages/platform/src/discovery/**`
- `packages/ui/src/discovery/**`
- `desktop/src/main/discovery-capture/**`, `desktop/src/renderer/src/features/discovery/**`
- `shell/src/app/talk/**`, `shell/src/app/q/**`, `shell/src/components/discovery/**`
- `tests/{contracts,gateway,platform,ui,desktop,e2e,perf}/discovery/**`

**Shared files, touched additively only (single-line mounts)**
- `packages/contracts/package.json`: export `"./discovery"`.
- The WS-2 App OS registry (`packages/contracts/src/app-os/operations.ts`, its `PUBLIC_API_BINDINGS`, and `scopes.ts` for `discovery.automation`; PR #3948): one import line each, with the Discover operations defined in `packages/contracts/src/discovery/operations.ts` (owned here).
- `packages/gateway/src/server.ts`: `startDiscovery(...)` plus one shutdown line.
- `packages/gateway/src/auth.ts`: one pattern for `/ws/discovery/live/{sessionId}` (session id validated by its schema) in `WS_QUERY_TOKEN_PATH_PATTERNS` (line 129), because `WS_QUERY_TOKEN_PATHS` matches exact paths only.
- `packages/platform/src/main.ts`: route-registration line.
- `packages/platform/src/feature-flags/server-flags.ts`: the Discover flags in `PLATFORM_FEATURE_FLAGS` (line 21).
- `shell/src/components/Desktop.tsx` and `shell/src/components/canvas/CanvasWindow.tsx`: one `__discover__` case each.
- `shell/src/lib/proxy-routes.ts` (`isPublicShellPath`) and `shell/src/lib/pilot-cohort-access.ts` (`isPublicPilotShellPath`): `/talk/` and `/q/`.
- The WS-3/WS-11 Team sidebar Discovery slot (2789 R-05): one entry.
- `desktop/src/main/index.ts`: one register line; `desktop/src/preload/index.ts`: the `discovery-capture:*` channels in the preload allowlist.
- `packages/gateway/package.json`: `@react-pdf/renderer` and `csv-parse`.
- `desktop/package.json`: `uiohook-napi`, only if spike S1 passes.
- `pnpm-lock.yaml`. Pinned versions must respect `minimumReleaseAge`.

Every layer: failing tests (red proof recorded in the PR) → implementation → `typecheck`, `check:patterns`, `test`, react-doctor, `build:shell:production` (when shell is touched) → Figma comparison against the frame ids listed for the layer (agent, then human) → live evidence per affected surface (preview VPS for Web Canvas, Web Desktop and Web Mobile; the Mac for Electron Desktop; real phones for public pages) shared in Slack #tech → Greptile 5/5 → risk-tiered approval. Every layer is a vertical slice (contract → gateway → SDK → UI → tests), adds its PostHog events from the spec's Observability list, works behind `studio_v2 && studio_v2_discover`, and with the flag off its routes return 404 and its UI is absent (one flag-off test per layer). Tests follow `docs/dev/testing-effectiveness.md`: real Postgres with independent connections for concurrency, the real platform relay for public routes, and WS-14's `mock` adapter only at the provider boundary.

## Spikes (Wave 2, throwaway code under `tests/spikes/discovery/`, findings recorded in `research.md` in this folder)

- **S1 Capture:**
  - prove a per-click screenshot with `uiohook-napi` and `desktopCapturer` on macOS;
  - prove AX focused-element bounds for blur;
  - check the permission prompts (Accessibility, Screen Recording) and frontmost-app detection for the never-record list.
  - Exit: 30 clicks yield 30 frames with ≤150 ms capture lag, and a secure field is blurred or withheld.
  - If it fails, fall back to frame-diff sampling (≤1 fps).
- **S2 Voice relay:**
  - browser ↔ platform relay ↔ host gateway (Discover) ↔ WS-14 `voice.sessions` (interview mode) ↔ platform speech relay `/internal/speech/live-sessions/:id/relay`;
  - measure first audio, caption lag and barge-in at 150 ms RTT.
  - Exit: the spec budgets are met, or the numbers go to Hamed (spec Risk 5).

## Stack A `ws12-discover-core` (6 layers)

**A1: feat(discover): programmes, discovery home and first run**
- Frames: 78.1, 78.1d, 78.34, 78.35 (tiles shown for the empty lists). Requirements R0–R3, R41, R42.
- Files:
  - `contracts/src/discovery/{index,programme,events,settings}.ts`
  - `gateway/src/discovery/{database,migrations/v1-core,programme-service,overview-service,routes/programmes,events,attribution}.ts`
  - `gateway/src/startup/discovery.ts`
  - `ui/src/discovery/{primitives/{Stat,EvidenceChip,BrowserBar,BookmarkIcon},home/{DiscoveryHome,CoverageTable,RabbitsCard,TopOpportunities,FirstDiscovery},empty/EmptyTiles,sidebar/DiscoverySidebarGroup}.tsx`
  - `shell/src/components/discovery/DiscoverWindow.tsx`, `desktop/src/renderer/src/features/discovery/DiscoveryRoute.tsx`
  - shared mounts
- Tests first:
  - `tests/gateway/discovery/migrations.test.ts`: real Postgres; migrations are idempotent and versions recorded.
  - `programmes.routes.test.ts`: admin vs member vs anonymous → 200/403/401; `bodyLimit` 413; revision conflict 409.
  - `overview.test.ts`: every stat carries an evidence href; an empty programme returns empty states, not 0% coverage (vacuous truth); a team with 0 invited shows "—".
  - `startup.test.ts`: `startDiscovery` with a missing required dependency fails at registration; `close()` runs before the pool closes and leaves no timers.
  - `tests/ui/discovery/home.test.tsx`: real store and fixture server.
  - E1 part 1.
- Acceptance:
  - Programme host = WS-11 `OrgComputerRef`, else the creator's computer.
  - With the flag off, `/api/discovery/*` returns 503 `unavailable` through the shared `featureGate` (never 404) and the sidebar group is absent.
  - The perf test `overview.perf.ts` passes.
- Depends on WS-2 (client, registry, event stream), WS-3 (ui primitives, sidebar registry), WS-11 (`resolveOrgPrincipal`; stubbed to owner-only when absent).

**A2: feat(discover): create and publish interviews with a programme rabbit**
- Frames: 78.2, 78.3 (internal members part). Requirements R4, R5 (member invites via the inbox).
- Files: `contracts/src/discovery/interview.ts`, `gateway/src/discovery/{interview-service,invitation-service,routes/interviews,rabbits-adapter}.ts`, `ui/src/discovery/interviews/{InterviewWizard,InterviewerCard,InviteManager,InvitationTable}.tsx`.
- Tests first:
  - schema bounds (goals ≤10, topics ≤12);
  - publish is revision-checked;
  - invitation batch idempotent under two concurrent requests (independent connections);
  - remind ≤2 and ≥24 h;
  - organiser projection carries status but no content.
- Acceptance:
  - Tully, Ledger and Quill are hatched through `client.rabbits.drafts.create({ source: "discovery" })` + `drafts.hatch` after the programme commits, falling back to built-in personas when WS-6 is off; a failed hatch leaves "Retry hatch" (test with the WS-6 contract fixture validated by WS-6's real `HatchDraftSchema`).
  - The persona picker reads `voice.capabilities().talk.personas`.
- Depends on WS-6, WS-14 (catalog), WS-4 (inbox push).

**A3: feat(discover): public interview link, email code, consent and decline**
- Frames: 78.4, 78.36, 78.3 (share link and email invites). Requirements R5–R7.
- Files:
  - `platform/src/discovery/{migration,public-routes,email-codes,respondent-session,relay,mailer,wiring}.ts`
  - `gateway/src/discovery/routes/respondent.ts`, `gateway/src/discovery/consent-service.ts`
  - `shell/src/app/talk/[slug]/page.tsx`, `ui/src/discovery/public/{JoinAndConsent,ConsentDeclined,MicCheck}.tsx`
  - the flag line
- Tests first:
  - code TTL and attempts;
  - rate limit 5/min/IP;
  - HMAC assertion rejects expired or tampered values;
  - decline writes a consent row and no session content;
  - relay offline machine → generic 503;
  - the cookie has `Path=/api/discovery/public/<slug>`, is sent to the public API and live WS for its slug and to nothing else;
  - a POST with a foreign `Origin` → 403;
  - `verify` responds identically for invited and unknown emails;
  - a replayed assertion `jti` → 401;
  - `/talk/<slug>` is public in `isPublicShellPath` and is not routed to a customer VPS;
  - rate buckets are shared across two platform instances (Postgres, not memory).
- Acceptance:
  - E3 passes on Web Desktop and Web Mobile viewports.
  - The `discover_public_links` kill switch shows "This link is paused".
  - A platform/app-shell deploy note is in the PR (pre-VPS rule).
- Depends on the platform `sites/machine-upstream.ts`; WS-16 Gmail send (optional, platform mailer otherwise).

**A4: feat(discover): live voice interview with captions and text fallback**
- Frames: 78.5, 78.5d, 78.37, 78.38 (connection lost, mic blocked). Requirements R8, R9, R40.
- Files: `contracts/src/discovery/live.ts`, `gateway/src/discovery/live/{session-actor,ws-route,registry,prompt,notes-extractor}.ts`, `ui/src/discovery/public/{LiveInterview,CaptionStream,TopicProgress,CapturedSoFar,ResumeInterview}.tsx`.
- Tests first:
  - the session state machine (exhaustive transition table);
  - single writer with revisions;
  - registry cap 8 → `discovery_capacity`, stale sweep, shutdown drain;
  - frame schema rejects >64 KiB;
  - WS-14's `mock` adapter provides captions and barge-in, and every frame Discover forwards parses with the real `VoiceServerFrame`/`VoiceClientFrame` schemas;
  - no WS-14 session is opened (and no audio leaves the browser) before the consent row commits;
  - `allowance_exhausted` pauses the session, keeps the transcript and offers writing;
  - a browser connection to `/ws/discovery/live/<sessionId>` with a query ticket is accepted through the pattern list, a malformed session id is refused, and the member path rejects a ticket bound to another principal;
  - a fault injection drops the socket → reconnecting at 800 ms, lost at 5 s, resume at the same topic;
  - hard stop at limit + 2 min.
- Acceptance: E2 (through live), E4; the voice perf budgets with the fake adapter.
- Depends on WS-14 D1 (interview mode) plus the host-internal `openForRespondent` opener (spec "Needs from other workstreams" 1), and spike S2.

**A5: feat(discover): respondent transcript review and share**
- Frames: 78.6. Requirement R10.
- Files: `gateway/src/discovery/{transcript-service,share-service,retention-sweeper}.ts`, `shell/src/app/talk/[slug]/review/page.tsx`, `ui/src/discovery/public/TranscriptReview.tsx`.
- Tests first:
  - before Share, admin routes cannot read segments (403/empty);
  - Share commits visibility, findings and consent in one transaction (crash between steps leaves nothing visible);
  - keep-audio off deletes the file and a sweeper retry covers failures;
  - Delete everything is typed-confirm only;
  - edits discard the original.
- Acceptance: E2 complete, and the organiser sees `done`.

**A6: feat(discover): interview analysis, results and anonymous findings**
- Frames: 78.7, 78.8. Requirements R11, R12 (attribution only), R13.
- Files: `contracts/src/discovery/{analysis,findings}.ts`, `gateway/src/discovery/jobs/{worker,analyze-session,synthesize-programme}.ts`, `gateway/src/discovery/{findings-service,analytics-service}.ts`, `ui/src/discovery/results/{ResultsTabs,KeyFindings,TopicCoverage,InterviewAnalytics}.tsx`.
- Tests first:
  - the job lease expiry retries; 3 attempts then `failed`;
  - analysis output with an unresolved evidence ref is dropped;
  - the contract rejects sentiment/emotion fields;
  - k-anonymity table (role-team ≥3, team ≥3, else anonymous);
  - `needs_credit` state;
  - port finna's `voice-interview-workflow.ts` pure functions (`resolveEvidence`, `aggregateFindings`, `buildWorkflowComparison`, `buildProcessMap`, `sanitize*`) with hand-written expected outputs, not outputs copied from the port;
  - analysis output naming a person in `participants` or `entities` is stored as a role label;
  - CSV export escapes formula cells (`= + - @`) and quotes;
  - cross-programme analytics returns only programmes the principal administers.
- Acceptance: E13 (interviews part); the 10k findings list is virtualised.
- Depends on WS-6 `rabbits.tasks.run` (spec "Needs" 2; fallback: the Matrix AI model route with the persona prompt), WS-15 readiness.

## Stack B `ws12-discover-insight` (5 layers, after A6)

**B1: feat(discover): name reveal with consent, consent record, withdraw and erase**
- Frames: 78.7b, 78.7c, 78.33, plus the "People and roles" nav item (no frame). Requirements R12, R38b, R39, R43.
- Files: `gateway/src/discovery/{name-reveal-service,consent-record,erase-service,settings-service,participants-service}.ts`, `shell/src/app/talk/[slug]/{name-request,withdraw}/page.tsx`, `ui/src/discovery/{findings/NameRevealDialog,public/{NameRequest,Withdraw},settings/{PrivacySettings,PeopleAndRoles}}.tsx`.
- Tests first:
  - a reveal is applied once under a concurrent double-click (two independent connections);
  - declined hides the reason from the organiser;
  - erase and withdraw recount findings in one transaction, with files after commit; a crash after commit leaves the sweeper to finish files;
  - a role-label edit recomputes attribution, and k<3 falls back to `team`;
  - the retention change sweeps on the next run;
  - consent CSV (formula-escaped).
- Acceptance: E5, E14 (privacy part), E16, E17. Inbox kind `discovery.name_request`.

**B2: feat(discover): questionnaire builder, preview and public form**
- Frames: 78.9, 78.10. Requirements R14, R15.
- Files: `contracts/src/discovery/questionnaire.ts`, `gateway/src/discovery/{questionnaire-service,routes/questionnaires}.ts`, `gateway/src/discovery/catalog/questionnaire-templates.json` (3 ported from finna, Sales/IT/HR written new and reviewed in this PR), `shell/src/app/q/[slug]/page.tsx`, `ui/src/discovery/questionnaires/{Builder,QuestionEditor,PublicForm}.tsx`.
- Tests first: question discriminated union; preview makes zero writes (assert row counts); autosave idempotent; desktop-only types fall back to text on mobile.
- Acceptance: E6 (build and answer); Lighthouse mobile TTI < 2 s.

**B3: feat(discover): questionnaire responses, reminders, exports and integrations settings**
- Frames: 78.11, 78.32. Requirements R16, R38.
- Files: `gateway/src/discovery/{responses-service,integrations-status}.ts`, `ui/src/discovery/questionnaires/Responses.tsx`, `ui/src/discovery/settings/IntegrationsSettings.tsx`.
- Tests first:
  - summaries for scale/multi/number against independent expected values; empty-set summaries show the empty state, not "avg 0";
  - with one completed respondent, progress is visible and the overall answer summary, team summaries and CSV answer cells are withheld. Verify cells at and below three distinct respondents. With four respondents split 3+1, the API, UI and CSV together must not reveal the single answer through totals or counts. Cover overlapping team and role cuts and keep their export identical to the permitted cells. The CSV carries aggregate answers only and applies R12 labels to completion metadata;
  - remind idempotency;
  - a missing connector shows "Connect"; the Slack row is hidden while WS-13 is off; "Require SSO for staff" is read-only; no provider name is rendered (Risk 8 default).
- Acceptance: E6 complete; E14 (integrations part).

**B4: feat(discover): event log import and process mining**
- Frames: 78.15, 78.38 (import stopped). Requirement R20.
- Files: `gateway/src/discovery/mining/{csv-reader,xlsx-reader,mapping-guess,dfg,variants,metrics,compare-interviews}.ts`, `routes/log-imports.ts`, `ui/src/discovery/process/{ImportWizard,ColumnMapping,LogSummary}.tsx`.
- Tests first:
  - streaming parse of a 50 MiB cap file;
  - the 200k-row cap;
  - bad row → `stopped_at_row` then resume;
  - user ids become roles and the raw id is not stored in events;
  - DFG/median/rework on a hand-computed fixture;
  - temp sweep is symlink-safe.
- Acceptance: E8 (import part); 200k rows < 60 s.
- Depends on WS-10 `@matrix-os/office/xlsx`; optional WS-11 connector and an integration `eventLog` capability (hidden when absent).

**B5: feat(discover): process map with evidence and team compare**
- Frames: 78.14, 78.14d. Requirement R21.
- Files: `gateway/src/discovery/{map-service,routes/maps}.ts`, `ui/src/discovery/process/{ProcessMap,StepPanel,CompareTeams,ExceptionsTab}.tsx`.
- Tests first: map gating (≥3 interviews or ≥1 capture); disputed steps where log and interview differ; the step panel's evidence resolves.
- Acceptance: E8 complete; map compute on 50k events < 3 s.

## Stack C `ws12-discover-capture-sop` (5 layers, after A1; parallel with B)

**C1: feat(discover): capture request and consent on Electron**
- Frames: 78.12, 78.38 (paused for privacy). Requirement R17.
- Files: `contracts/src/discovery/capture.ts`, `gateway/src/discovery/{capture-service,routes/captures}.ts`, `desktop/src/main/discovery-capture/{index,recorder,ax-blur,never-record,pending-store,ipc}.ts`, `desktop/src/renderer/src/features/discovery/CaptureConsent.tsx`, `ui/src/discovery/capture/{CaptureList,CaptureRequestDialog}.tsx`.
- Tests first:
  - IPC payload validation;
  - a never-record app pauses;
  - ⌥⌘P toggles pause;
  - pending store ≤300 MB with pruning;
  - a secure field is withheld when AX is unavailable (fail closed);
  - Web shows "Open Matrix Desktop".
- Acceptance: E7 (consent part) on Electron with the S1 result. The `discover_capture` kill switch. Because `uiohook-napi` is a native module, the packaged macOS build (arm64 and x64) must start and record one click on a real Mac; a DOM test does not qualify it. Its pinned version respects `minimumReleaseAge`.
- Depends on WS-4 inbox; WS-9 routed-browser hook for "Browser only".

**C2: feat(discover): capture timeline, steps and share**
- Frames: 78.13. Requirement R18.
- Tests first: per-frame idempotent upload; frames are not readable before share; Ledger steps carry frame evidence; "Good fit" labels its estimate source.
- Acceptance: E7 (timeline part).

**C3: feat(discover): captured-work analytics**
- Frames: 78.31. Requirement R19.
- Tests first: k≥3 role merge; "Show names" shows only consenting people; no per-person ranking endpoint exists; CSV.
- Acceptance: E13 complete.

**C4: feat(discover): SOP library, viewer and bookmarks**
- Frames: 78.16, 78.17. Requirements R22, R23.
- Files: `contracts/src/discovery/sop.ts`, `gateway/src/discovery/{sop-service,routes/sops}.ts`, `ui/src/discovery/sops/{SopLibrary,SopViewer,SopCard}.tsx`.
- Tests first: source on every card; bookmark optimistic toggle with 409 reconciliation; "who uses it" reads WS-6 rabbits.
- Acceptance: E9 (library part); MCP tool `discovery.get_sop`.

**C5: feat(discover): Quill-written SOPs and block editor**
- Frames: 78.18, 78.17 (from capture). Requirement R24.
- Files: `gateway/src/discovery/jobs/write-sop.ts`, `ui/src/discovery/sops/{SopEditor,FrameGallery,BlockToolbar}.tsx`.
- Tests first:
  - autosave revision conflict keeps the local edit visible;
  - publish creates an immutable version;
  - swap screen only from the capture's frames;
  - keystroke input-to-paint < 50 ms.
- Acceptance: E9 complete, E7 complete (SOP draft).

## Stack D `ws12-discover-decide-act` (6 layers, after A6 and C4)

**D1: feat(discover): opportunities matrix and idea detail with ROI**
- Frames: 78.19, 78.19d, 78.20. Requirements R25, R26.
- Files: `contracts/src/discovery/decide.ts`, `gateway/src/discovery/{idea-service,roi,routes/ideas}.ts`, `ui/src/discovery/decide/{OpportunityMatrix,RankedIdeas,IdeaDetail,RoiCard,RisksCard}.tsx`.
- Tests first: the ranking formula table; confidence tiers by measured-source count; ROI labelled "estimate" without a measured baseline; 200-dot input-to-paint.
- Acceptance: E10 (first part).

**D2: feat(discover): adoption projects board and automations library**
- Frames: 78.22, 78.23. Requirements R27, R28.
- Files: `gateway/src/discovery/{project-service,pattern-matcher}.ts`, `gateway/src/discovery/catalog/automation-patterns.json` (11 ported from finna `SEED_PATTERNS`, `automations.ts:464`, plus any new patterns per spec Risk 9), `ui/src/discovery/decide/{ProjectsBoard,AutomationsLibrary,PatternDetail}.tsx`.
- Tests first: a stage move is revision-checked (two connections, one winner); "seen in your discovery" matches only shared findings; every catalogue entry passes the schema, ids are unique, and the header count equals the catalogue length.

**D3: feat(discover): readiness check, playbooks and maturity**
- Frames: 78.21, 78.24, 78.25. Requirements R29–R31.
- Files: `gateway/src/discovery/{readiness-service,website-reader,maturity}.ts`, `catalog/playbooks.json` (6 ported from finna `playbooks.ts`, 5 new), `ui/src/discovery/adoption/{ReadinessCheck,Playbooks,Maturity}.tsx`.
- Tests first: the SSRF table (private, loopback, link-local, metadata, IPv6-mapped, redirect → rejected; 10 s timeout; 2 MiB cap); only the verified domain; "Not sure" adds an optional topic to the next draft interview; maturity signal adjustments; playbook progress persists.

**D4: feat(discover): versioned report with PDF**
- Frames: 78.26 (plus 78.7 Export PDF). Requirement R32.
- Files: `gateway/src/discovery/{report-service,pdf/report.tsx}`, `ui/src/discovery/report/{ReportPreview,ReportVersions}.tsx`.
- Tests first: the snapshot is immutable; the share link is member-only (external → 403); PDF prune ≤20; compare v2/v3.
- Acceptance: E10 complete.

**D5: feat(discover): turn into automation, hatch a rabbit, build an app, schedule**
- Frames: 78.27, 78.28, 78.29. Requirements R33–R36.
- Files: `contracts/src/discovery/bridge.ts`, `gateway/src/discovery/{bridge-service,routes/automations}.ts`, `ui/src/discovery/bridge/{TurnIntoAutomationDialog,HatchHandoff,AppBriefHandoff}.tsx`.
- Tests first:
  - brief schemas round-trip into the WS-6 and WS-5 fixtures;
  - the automation row is written (`draft`, with `draftId`) before `HatchFlow` opens;
  - WS-6's `rabbit.hatched` links exactly one automation (replayed event → no duplicate; an event for an unrelated draft → ignored);
  - a cursor gap triggers the reconcile job, which finds the hatched rabbit through `drafts.get`;
  - an unconfirmed hatch draft is discarded at 7 days → `abandoned_draft`;
  - connectors default to draft-only.
- Acceptance: E11 (hatch part), E12.
- Depends on WS-6 (`drafts.*`, `rabbit.hatched` with `draftId`, spec "Needs" 2), WS-5 (`chats.create`), the routines API (`bots/routine-routes.ts`), WS-11 app sharing.

**D6: feat(discover): measured impact and the findings loop**
- Frames: 78.30. Requirement R37.
- Files: `gateway/src/discovery/{impact-service,mcp-tools}.ts`, `ui/src/discovery/bridge/{AutomationsImpact,ImpactChart}.tsx`.
- Tests first:
  - `discovery.report_outcome` requires a `discovery.automation` token bound to that automation (another automation's token → 403);
  - a scheduled automation's outcomes come from the routine's run history ("0 failures" only with ≥1 run);
  - weekly upsert `ON CONFLICT`;
  - "Saved" is absent until ≥1 measured week;
  - "0 failures" requires ≥1 run;
  - a new finding → idea.
- Acceptance: E11 complete; E15 (all 78.38 tiles) passes in the final daily integration run.

## Remaining frames

- **78.32** ships in B3 (above); "People and roles" ships in B1.
- **78.0 and 78.0b** are the acceptance index: `tests/e2e/discovery/coverage.test.ts` asserts every frame id in spec §Scope maps to at least one e2e test, and that the list has all 47 content frame ids (it fails if a frame is added to section 78 without a mapping).

## Size check

Each layer is estimated at 25–45 files and 1,500–2,800 additions (lockfile excluded). A1, A4, B1, B4 and D5 are the largest; A1 carries contracts, migrations, primitives and home, so it is checked first. If one exceeds 50 files or 3,000 additions, split it into two vertical halves (for example A1a programmes + home API with the primitives, then A1b home UI and first run; or A4a text-mode live, then A4b voice). The layer cap still holds:
- The first split in Stack A moves A6 to the bottom of Stack B (Stack B becomes 6 layers). A second split in Stack A moves A5–A6 to a follow-on stack after Stack A merges.
- If B1 or B4 splits, the last layer of Stack B moves to a follow-on stack after Stack B merges.
- If D5 splits, D6 moves to a follow-on stack.

No stack ever exceeds 6 layers, and a follow-on stack is based on `main` after its parent merges. Spec-only or test-only layers are not allowed: each half is a working slice behind the flag.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering Discover programmes, interviews and public interview links, automation patterns and playbooks, and the privacy notes for admins. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-12 builder (ENG-768), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_discover` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-768 and from that last layer's PR body.
