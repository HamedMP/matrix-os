# 2789 plan: Team, org, invites, sharing, org-owned apps, FDE fleets

Ticket: ENG-767 (parent ENG-756) · Spec: `spec.md` · Flags: `studio-v2` AND `studio-v2-team-org`, plus kill switches `team-invite-links`, `org-apps`, `org-app-roles`, `org-connectors`, `task-sources`, `fde-fleets`
Worktree: `../matrix-os-ws11-team-org` (manual `git worktree add`). Six GitHub native stacks (5 + 5 + 4 + 6 + 3 + 3 = 26 layers). Each stack has at most 6 layers, and each PR stays within 50 files and 3,000 additions (lockfile excluded). A layer that grows past either limit splits before review, never after.

Why six stacks: the earlier four-stack draft had A6 (task sources) depending on C2 (vault) in a later stack, C3 (connectors) depending on B3 (org host) without saying so, and A6 and B3 each too large for one PR. Task sources and the vault now form Stack E, the gated role layers form Stack F, and the org host splits into backend (B3) and UI (B4).

## Ownership

**Owned exclusively by WS-11** (no other workstream edits these paths):

- `packages/contracts/src/team-org.ts`, `org-apps.ts`, `fleet.ts` (new); `organization-management.ts` (existing); `organization-billing.ts` (deleted in D3)
- `packages/platform/src/organizations/**` (existing, including the new `organizations/actor.ts`), `packages/platform/src/team/**`, `packages/platform/src/org-apps/**`, `packages/platform/src/fde-fleet/**` (new)
- `packages/gateway/src/collaboration/collaborative-app-*.ts` (the app-share service, repository, readiness and access), `packages/gateway/src/org-apps/**`, `packages/gateway/src/connectors/**`, `packages/gateway/src/task-sources/**` (new)
- `packages/ui/src/team/**`, `packages/ui/src/org-apps/**`, `packages/ui/src/fleet/**` (new); `packages/ui/src/share/**`, `packages/ui/src/organization-management/**` (existing)
- `shell/src/app/join/[code]/page.tsx`, `shell/src/app/a/[appRef]/page.tsx` (new; the second is a thin resolver into the existing `shared/app/[scopeId]` launch)
- `shell/src/components/organization/**` and `desktop/src/renderer/src/features/organization/**` (reduced to thin adapters, then deleted)
- `packages/client/src/{team,org-apps,fleet}/**` (namespace folders inside WS-2's package; WS-2 owns top-level `packages/client/src/*.ts`, spec 2773 S7)
- Tests: `tests/platform/team/**`, `tests/platform/org-apps/**`, `tests/platform/fde-fleet/**`, `tests/gateway/org-apps/**`, `tests/gateway/connectors/**`, `tests/gateway/task-sources/**`, `tests/ui/team/**`, `tests/ui/share/**`, `tests/ui/org-apps/**`, `tests/ui/fleet/**`, `tests/contracts/team-org.test.ts`, `tests/contracts/org-apps.test.ts`, `tests/contracts/fleet.test.ts`, `tests/e2e/team/**`, `tests/e2e/sharing/**`, `tests/e2e/fde/**`

**Shared files, small additive edits only (the named owner or the coordinator reviews):**

- `packages/contracts/src/index.ts` and `packages/contracts/package.json`: import map and exports
- `packages/platform/src/main.ts`: one `app.route` mount line
- `packages/platform/src/platform-startup.ts` and `shutdown-platform-app.ts`: start and stop lines
- `packages/platform/src/feature-flags/server-flags.ts`: flag keys
- `packages/platform/src/collaboration/routes.ts` and `collaboration/direct-routes.ts`: replace the private `resolveValidatedActor` copy with an import (A1)
- `packages/platform/src/collaboration/ticket-issuer.ts`: optional `level` and `appRole` claims (B3)
- `packages/platform/src/internal-integration-route-registration.ts`: one `recordCredentialUse` hook (E1)
- `packages/gateway/src/server.ts`: one guarded mount line that calls `mountWs11Runtimes()` (org apps, task sources) from `packages/gateway/src/org-apps/mount.ts`. The file is 1,970 lines on `origin/main` and the `large-file` rule fails at 2,000, so WS-11 adds exactly one line and the coordinator tracks the remaining headroom across workstreams.
- `packages/platform/src/main.ts` (1,069 lines): the one mount line above; no behavior.
- `packages/gateway/src/project-tasks/database.ts` and `service.ts`: nullable `source`/`source_ref` columns plus a mirror-upsert port (E2). The program table names no owner for `project-tasks`; the coordinator reviews.
- `packages/ui/src/index.ts`: exports
- `packages/client/src/index.ts` (WS-2): namespace registration
- WS-3 rail and sidebar-pane registries: one `team` entry each
- WS-15 Settings registry: section entries
- `shell/src/components/settings/sections/SkillsSection.tsx`: Share skills entry point (C4)
- `packages/platform/src/legacy-container-routes.ts` and `tests/platform/api.test.ts` (D4 deletes one route and its case)

## Every layer

- Write the failing tests first and confirm they fail for the intended reason (an assertion, not a missing module). Each test names the user outcome and the fault it catches, exercises production code, and keeps the failing boundary real: independent Postgres connections for races, the real producer with the real consumer parser for DTOs, HTTP stubs only at provider boundaries (`docs/dev/testing-effectiveness.md`).
- Implement, then run `bun run typecheck`, `bun run check:patterns`, `bun run test`, and react-doctor on `packages/ui`, `shell` and `desktop` when React files change.
- Run `bun run build:shell:production` when `shell/` or shell-facing platform code changes.
- Compare against the named Figma frames side by side (agent, then human).
- Capture live evidence per affected surface on the preview VPS (Web Canvas, Web Desktop), on the Mac (Electron Desktop), and on WS-17's lanes for mobile once M11 is designed.
- Get Greptile 5/5 on the current head. Hamed approves and merges.

Every layer is a vertical slice (contract, server, client, UI, tests) behind its flag, and turning the flag off is the rollback. A layer whose cross-workstream dependency is missing ships with that section hidden, not stubbed.

---

## Stack A: Team and invites (`ws11-team`), Waves 2–3

### A1 · Team roster, empty state, rail entry, shared actor helper (Wave 2, proposed; spec Q5)

- **Frames:** 15.1 (3081:30306), people column only; L6.2 (3185:127144); rail `Active=Team` (3088:39250)
- **Files:**
  - `packages/contracts/src/team-org.ts` (`TeamRosterPageSchema`, `TeamMemberSchema`)
  - `packages/platform/src/organizations/actor.ts` (the shared `resolveValidatedActor`), with the two `collaboration/` copies switched to it
  - `packages/platform/src/team/roster-routes.ts`, `team/roster-read.ts`, `team/wiring.ts`
  - `packages/platform/src/feature-flags/server-flags.ts` (+1 key), `main.ts` (+1 mount)
  - `packages/client/src/team/index.ts`
  - `packages/ui/src/team/TeamPage.tsx`, `TeamEmptyState.tsx`, `team-roster-model.ts`, `useTeamRoster.ts`
  - WS-3 rail registry entry and `registerSidebarPane("team")` with the Search row only
- **Failing tests first:**
  - `tests/platform/team/team-roster-postgres.test.ts`: real Postgres. A removed member never appears. A member not verified within 60 s is refreshed before listing. Paging returns 100 rows plus a cursor. p95 is under 150 ms with 2,000 rows.
  - `tests/platform/team/roster-routes.test.ts`: an unauthenticated request gets 401; a non-member gets 404 with the generic body; with the flag off the route is 404; a missing Clerk dependency gets 503.
  - `tests/ui/team/team-page.test.tsx`: one member renders L6.2, not "0 AI employees". A `org.membership.changed` event with a second member renders 15.1 without a reload. The stale timestamp renders when `observedAt` is older than 2 min.
  - `tests/contracts/team-org.test.ts`: real producer output parses with the client parser.
- **Acceptance:** Team opens from the rail on Web Desktop, Web Canvas and Electron, with the flag on only. Existing collaboration route tests still pass after the actor-helper extraction.
- **Dependencies:** WS-2 `defineApiRoute` and the client core; WS-3 `registerRailItem`, `registerSidebarPane`.

### A2 · Groups, batch invites with role and group, invite links (Wave 2)

- **Frames:** L8.1 (3186:132999), L8.2 (3186:133711)
- **Files:**
  - `packages/platform/src/team/database.ts` (groups, group_members, invites, redemptions, settings; `TEAM_ORG_SCHEMA_REVISION`)
  - `team/groups-routes.ts`, `team/invite-routes.ts`, `team/invite-codes.ts`, `team/invite-sweeper.ts`
  - `packages/platform/src/organizations/clerk-resolver.ts` (hosted Clerk email acceptance while D51 is pending), `organizations/projection.ts` (binds groups to the accepted invitation and the same current membership in one transaction)
  - `packages/contracts/src/team-org.ts` (+ group and invite schemas)
  - `packages/client/src/team/index.ts`
  - `packages/ui/src/team/InvitePeopleDialog.tsx`, `InviteList.tsx`, `GroupPicker.tsx`
- **Failing tests first:**
  - `tests/platform/team/invites-postgres.test.ts` (independent connections):
    - Two concurrent accepts of a 1-use link produce one winner.
    - A revoked link is refused; undo-revoke within 5 s restores the same invite once, and a second concurrent undo loses on revision.
    - A duplicate pending email in the same org is refused by the index.
    - Only the code hash is stored, and the code never appears in captured logs.
    - A batch that would pass 2,000 members plus pending invites is refused.
    - A signed event with the accepted invitation and matching current membership marks the invitation Joined and applies its groups once. Replays, an email-only match, another invitation and a stale membership cannot assign groups or FDE access. A Clerk-confirmed join after revoke preserves membership and exposes the Clerk-backed Remove action.
  - `tests/platform/team/groups-postgres.test.ts`: concurrent creates of "Finance" produce one row (`ON CONFLICT`); the 200-group cap holds; a deleted group is absent from reads and a second delete is a no-op.
  - `tests/platform/team/invite-routes.test.ts`: a non-admin gets 403; an oversize body gets 413, including on DELETE; a Clerk failure gets a generic 503 with no provider text; an unknown `decision` value gets 422.
  - `tests/ui/team/invite-dialog.test.tsx`: optimistic Pending row; on a 409 the user's entry stays with "Changed elsewhere · Review"; unused Matrix link revoke offers 5 s Undo; ⌘K "Invite people" opens the dialog with focus in the email field.
- **Acceptance:** E2E-01 passes.
- **Dependencies:** A1.

### A3 · Join page and acceptance (Wave 2)

- **Frames:** L8.3 (3186:134386), L8.4 (3186:134455), L8.5 (3186:134500)
- **Files:**
  - `packages/platform/src/team/join-routes.ts`, `team/join-accept.ts`, `team/access-requests.ts` (the `new_invite` kind and the hourly Postgres cap)
  - `shell/src/app/join/[code]/page.tsx` (sets `Referrer-Policy: no-referrer`; platform request logging redacts `/join/*`)
  - `packages/ui/src/team/JoinCard.tsx`, `JoinDeadLink.tsx`, `WelcomeTour.tsx`
  - `packages/client/src/team/index.ts` (`join.*`)
- **Failing tests first:**
  - `tests/platform/team/join-postgres.test.ts`:
    - The email must match a verified Clerk email.
    - An approval-required link yields `awaiting_approval`.
    - A Clerk outage leaves `awaiting_upstream`; the sweeper completes it; after 5 failures it is `failed` and the seat is returned.
    - A webhook that lands before the redemption row still ends Joined exactly once.
  - `tests/platform/team/join-routes.test.ts`: the public landing returns only the bounded fields; per-IP and per-code rate limits hold; request-new always returns 202 and the 4th request in an hour notifies nobody.
  - `tests/e2e/team/join.spec.ts`: E2E-02, E2E-03 and E2E-04, against the platform-served shell with no computer.
- **Acceptance:** a new user signs up with the email locked. Onboarding and provisioning never run for that user. They land on Team with the tour. Release note in the PR: this layer reaches users only after a platform/app-shell deploy (Hamed).
- **Dependencies:** WS-15 LC-1 resumes a Matrix shareable-link join after sign-in. Clerk hosts email invitation acceptance until the isolated D51 callback and deployed log policy are verified.

### A4 · Shared OrgSwitcher, Settings › Organization and Org analytics, with dead-code removal (Wave 3)

Academy for teams (#4268) consumes the current host organization ID behind `studio_v2_academy_teams`. Personal context has no organization ID. On a switch or loss of access, clear the previous organization's Academy data before rendering. The Academy platform operations authorize current org admins. Team-lead access and assignment by role remain unavailable until the platform defines those roles and targets.

- **Frames:** 23.1 (3123:69671), Personal and Your organization groups; 3g.17 (3050:15940); L8.1 Members list; 33.1 (3138:85252)
- **Files:**
  - `packages/ui/src/team/OrgSwitcher.tsx`, `OrganizationSettings.tsx`, `org-switcher-model.ts`, `OrgAnalyticsTab.tsx`
  - Delete `shell/src/components/organization/OrganizationSwitcher.tsx` and `desktop/src/renderer/src/features/organization/OrganizationSwitcher.tsx`
  - Delete `shell/src/components/settings/sections/OrganizationSection.tsx` and `desktop/src/renderer/src/features/organization/OrganizationSection.tsx`, replaced by thin mounts
  - WS-15 Settings registry entry
- **Failing tests first:**
  - `tests/ui/team/org-switcher.test.tsx`: one derivation feeds both surfaces; switching keeps the per-org cache (LRU of 5 orgs); switching never calls sign-out.
  - `tests/e2e/team/perf.spec.ts`: warm switch under 100 ms; Invite dialog input-to-paint under 50 ms.
  - `tests/ui/team/org-analytics.test.tsx`: admin only; with no data it shows "Not enough activity yet", never zero-valued KPIs; with `usage.orgRoi` absent the tab is hidden.
  - `tests/shell/organization-settings-mount.test.tsx` and `tests/desktop/organization-settings-mount.test.tsx`: each real mount renders the shared component and a member action round-trips through the shared actions.
- **Acceptance:** identical Web and Electron behavior; the net LOC is negative.
- **Dependencies:** WS-15 LC-11 Settings mount table; WS-15 `usage.orgRoi` (spec Q7; the tab stays hidden until it exists).

### A5 · Team board, assignment, AI employee profile, Teleport, Team sidebar sections (Wave 3)

- **Frames:** 5.7 (3065:20582), 15.4 (3081:31430), 15.2 (3081:30765), 15.3 (3081:31110), 15.1 AI-employee column, Studio/Sidebar `Variant=team` (3189:150918)
- **Files:**
  - `packages/ui/src/team/TeamBoard.tsx`, `AssigneePicker.tsx`, `WhoIsOnWhat.tsx`, `AiEmployeeProfile.tsx`, `TeleportBanner.tsx`, `team-board-model.ts`
  - `packages/ui/src/team/TeamSidebar.tsx`, `team-sidebar-model.ts` (Overview, Board, Analytics, group sections, Handoffs, Customer orgs), `TeamSidebarGroupSlot.tsx`
  - `packages/platform/src/team/roster-read.ts` (adds AI employees via WS-6 `rabbitId`; `PersonRef` in `team-org.ts`)
  - `packages/client/src/team/index.ts`
- **Failing tests first:**
  - `tests/ui/team/team-board.test.tsx`: the picker shows load for people, AI employees and agents; assigning to an AI employee calls the real `agents.spawn` client once and links the run; with no task source the header shows "Connect Linear, GitHub, GitLab or Jira", never "Synced"; Watch on a person appears only with their watch-only share.
  - `tests/ui/team/team-sidebar.test.tsx`: sections follow 3189:150918 order with counts; members in no group land in "Everyone else"; Handoffs lists only tickets where the user is next; a registered Discovery group renders in the slot, and nothing renders when none is registered; 10,000 fixture rows stay virtualized (DOM row count bounded).
  - `tests/e2e/team/board.spec.ts`: E2E-11, including that the Teleport surface rejects input.
- **Acceptance:** the AI employee column renders WS-6 data, Teleport opens view-only, and WS-12 can mount Discovery.
- **Dependencies:** WS-6 org rabbits read; WS-4 `agents.spawn` and spawn targets; WS-3 `clientFor`; WS-9 D-19 view-only Desktop surface.

---

## Stack B: Sharing, org-owned apps and releases (`ws11-org-apps`), Waves 2–3

### B1 · One share dialog for every app (Wave 2, proposed)

- **Frames:** L9.1 (3186:134649), people, org and public rows
- **Files:**
  - `packages/ui/src/share/ShareDialog.tsx`, `share-audience-model.ts`, `AudienceRow.tsx`
  - Retire the tab layout in `SharePanel.tsx`, `OrganizationTab.tsx`, `PrivateTab.tsx` and `PublicTab.tsx`; logic moves to the model
  - `packages/contracts/src/org-apps.ts` (`AppShareStateSchema`)
  - `packages/gateway/src/collaboration/collaborative-app-share-service.ts` (a read that aggregates org, allowlist and public state)
  - `packages/client/src/org-apps/index.ts` (`sharing.get` / `sharing.update`, plus `sharing.sharedWithMe` and `sharing.openDialog` for WS-10, Q31)
- **Failing tests first:**
  - `tests/platform/team/shared-with-me-postgres.test.ts`: lists only items shared with the caller, filtered by `kinds`, paged with an opaque cursor; an item whose share was removed disappears; another member's shares never show.
  - `tests/ui/share/share-dialog.test.tsx`: `sharing.openDialog({ ref })` opens the same dialog as the Share button; for a creator-hosted app the org row is on/off and shows Can use only when readiness is `ready` and View only when `blocked`, with no level picker; the public toggle is off by default; an optimistic org change keeps the user's value on a 409.
  - `tests/gateway/collaborative-app-share-state.test.ts`: the real service output parses with the client schema.
  - `tests/e2e/team/perf.spec.ts` (extends): share dialog input-to-paint under 50 ms.
- **Acceptance:** E2E-05 first half. Behavior is identical on Web Desktop, Web Canvas and Electron.

### B2 · Viewer card, request access, approve and remove, access removed (Wave 2)

Scope: creator-hosted apps (R-24). With explicit confirmation the owner starts approval, enables the org audience from their session, then settles the approval. Remove turns the org audience or link off. This flow writes no `organization_app_grants` rows. Per-person grants, levels and grant-based remove for org-owned apps move to F1.


- **Frames:** L9.2 (3186:135519), L9.3 (3186:135671), L9.4 (3186:136510), A.2 (3145:92450)
- **Files:**
  - `packages/platform/src/team/access-requests.ts` (the `app_access` kind), `team/access-request-routes.ts`, `team/inbox-source.ts`
  - `shell/src/app/a/[appRef]/page.tsx` (resolver into `shared/app/[scopeId]`)
  - `packages/ui/src/share/ViewerFirstOpen.tsx`, `RequestAccessCard.tsx`, `AccessRemoved.tsx`, `RequestsBanner.tsx`
  - `packages/client/src/org-apps/index.ts`
- **Failing tests first:**
  - `tests/platform/team/access-requests-postgres.test.ts` (independent connections): a duplicate pending request is deduplicated by the index; a concurrent approve and deny produces one winner; the owner starts `approving` under a revision check and settlement writes the `approved` state and audit row together once the org audience is active; no grant row is written; a pending request expires at 14 days.
  - `tests/platform/team/access-request-routes.test.ts`: a non-owner, including an org admin, gets 403 on list and decide; approval without `confirmOrgWide: true` is refused; a non-member resolving `/a/<appRef>` gets the same generic body for an existing and a missing app.
  - `tests/e2e/sharing/request-remove.spec.ts`: E2E-06, including L9.4 within 60 s for an open session.
- **Acceptance:** requests appear in the WS-4 inbox and at the top of the dialog.
- **Dependencies:** WS-4 `InboxSource`.

### B3 · Org host computer and promote (backend) (Wave 3)

- **Frames:** 40.3 (3139:86134) data model; 6.10 org host row (context only)
- **Files:**
  - `packages/platform/src/org-apps/database.ts` (`organization_computers`, `organization_apps`, `organization_app_promotions`, `organization_audit`), `org-apps/org-host.ts`, `org-apps/promote.ts` (durable job), `org-apps/promote-routes.ts`
  - `packages/platform/src/collaboration/ticket-issuer.ts` (+ optional `level`, `appRole` claims)
  - `packages/gateway/src/org-apps/runtime.ts`, `org-apps/promote-receiver.ts`, `org-apps/migrations.ts`
  - `packages/gateway/src/org-apps/mount.ts` (`mountWs11Runtimes`) and the one `server.ts` line
  - `packages/client/src/org-apps/index.ts` (`orgApps.promote`, `orgApps.promotion`)
- **Failing tests first:**
  - `tests/platform/org-apps/promote-postgres.test.ts`: the creator's confirmation is required; a second org host is refused by the partial unique index; a job killed after "copying" resumes and creates exactly one catalog row; a failed job unfreezes the source share and leaves no catalog row.
  - `tests/gateway/org-apps/promote-receiver.test.ts`: the snapshot is written to a temp directory and renamed; path validation uses `resolveWithinHome`; an oversize archive is refused.
  - `tests/platform/org-apps/ticket-claims.test.ts`: a ticket without the new claims still verifies on an old bundle (backward compatibility).
- **Acceptance:** an app promoted through the API opens for members from the org host, and still opens after the creator's membership is removed.
- **Dependencies:** WS-15 `billing.organizationAccount` (the org host payer; spec Q2, Q7).

### B4 · Catalog, launcher tab, Apps sidebar groups, leaver reassignment (Wave 3)

- **Frames:** A.1 (3145:91937), A.3 (3145:92895), Studio/Sidebar `Variant=apps` (3145:90339), 40.3 (3139:86134) catalog and banner
- **Files:**
  - `packages/platform/src/org-apps/catalog-routes.ts`, `org-apps/reassign-on-leave.ts` (hooked to the revocation outbox)
  - `packages/ui/src/org-apps/OrgAppsCatalog.tsx`, `OrgAppsLauncherTab.tsx`, `OrgAppsSidebarGroup.tsx`, `PromoteDialog.tsx`, `catalog-model.ts`
  - `packages/client/src/org-apps/index.ts` (`orgApps.catalog`)
- **Failing tests first:**
  - `tests/platform/org-apps/reassign-postgres.test.ts`: when the sole `own` holder leaves, ownership moves to the group's admins, or org admins when the group is empty, in one transaction with one audit row.
  - `tests/ui/org-apps/catalog.test.tsx`: locked apps show "No access" and open Request access; an offline org host keeps rows with "Org computer offline · Reconnect"; an empty catalog shows Promote an app.
  - `tests/e2e/sharing/org-apps.spec.ts`: E2E-07.
- **Acceptance:** catalog, launcher tab and Apps sidebar show the same apps from one model on Web Desktop, Web Canvas and Electron.
- **Dependencies:** B3; A2 (groups); WS-9 D-17 launcher mount; WS-8/WS-9 Apps pane for `OrgAppsSidebarGroup`.

### B5 · Releases: draft, publish, approve, rollback (Wave 3)

- **Frames:** 40.2 (3139:85579), releases list; L9.1 "Draft changes since v1.3 · Publish v1.4"
- **Files:**
  - `packages/gateway/src/org-apps/releases.ts`, `org-apps/release-routes.ts`
  - `packages/platform/src/org-apps/release-projection.ts`
  - `packages/ui/src/org-apps/ReleasesPanel.tsx`, `PublishButton.tsx`
  - `packages/contracts/src/org-apps.ts`
- **Failing tests first:**
  - `tests/gateway/org-apps/releases-postgres.test.ts`: two concurrent publishes yield one pointer update (`WHERE revision`); rollback never deletes the published or previous snapshot; a member's launch resolves only the published release; the author cannot approve their own release; with no other `own` holder an org admin can; enabling `releaseApproval` with no possible approver is refused.
  - `tests/ui/org-apps/publish.test.tsx`: the hitstop pulse runs on Publish and is skipped under reduced motion.
  - `tests/e2e/sharing/releases.spec.ts`: E2E-08.
- **Acceptance:** members never see draft edits.

---

## Stack C: Shared links, connectors and shared skills (`ws11-connectors`), Wave 3

### C1 · Settings › Shared links, plus the legacy-share decision

- **Frames:** 18.14 (3088:36915)
- **Files:**
  - `packages/contracts/src/team-org.ts` (`ShareLinkSchema`, `ShareLinkSource`)
  - `packages/platform/src/team/share-links.ts`, `team/share-link-routes.ts`
  - `packages/ui/src/team/SharedLinksSettings.tsx`
  - Source adapter for app public links (WS-11-owned kind)
  - Possible deletion of the `Legacy*AccessButton.tsx` trio (spec §16 evidence gate, and WS-5's agreement for `ChatSharingButton.tsx`)
- **Failing tests first:**
  - `tests/platform/team/share-links.test.ts`: paged merge across sources; a failing source marks only its rows "Unavailable" and the page still renders; revoke reaches the owning source; only the creator sees and revokes a link.
  - `tests/e2e/sharing/shared-links.spec.ts`: E2E-12.
- **Acceptance:** the defaults are 24 h expiry and sign-in required.
- **Dependencies:** WS-5 (chats), WS-1 (terminals), WS-16 (run pages), WS-6 (templates) and WS-9 (previews, artifacts) register `ShareLinkSource`. Rows of an unregistered kind are hidden, not faked.

### C2 · Connector registry, Postgres connector, connector audit

- **Frames:** 40.4 (3139:86673)
- **Files:**
  - `packages/gateway/src/connectors/registry.ts`, `connectors/sealing.ts` (AES-256-GCM, host-env key, `key_id`), `connectors/postgres.ts` (pool of 2, 60 s idle, destroyed on shutdown), `connectors/audit.ts`, `connectors/routes.ts`
  - `packages/contracts/src/org-apps.ts` (`ConnectorSchema`, `ConnectorAuditEntrySchema`)
  - `packages/ui/src/org-apps/ConnectorsSettings.tsx`, `ConnectorAuditLog.tsx`
- **Failing tests first:**
  - `tests/gateway/connectors/postgres-connector.test.ts`: real Postgres target; the 10 s statement timeout and the 5,000-row cap hold; read-only mode refuses writes; `connectors.query` read-only access works for a WS-12 caller and refuses writes.
  - `tests/gateway/connectors/audit-postgres.test.ts`: each call writes exactly one audit row with actor kind, app role and approval; a sealed value never appears in a route response, a bridge result or captured logs; retention deletes rows older than 400 days.
  - `tests/gateway/connectors/shutdown.test.ts`: shutdown aborts an in-flight query and leaves no open pool.
- **Acceptance:** an app reads only through `connectors.query(id, …)`. The private-address exception carries a dated `pattern-allow` line approved by Hamed.
- **Dependencies:** B3 (org host runtime).

### C3 · REST connector with SSRF policy; MySQL, Salesforce, NetSuite and SAP OData presets

- **Frames:** 40.4 (connector list rows)
- **Files:** `packages/gateway/src/connectors/rest.ts`, `connectors/ssrf.ts` (reuses the existing SSRF helpers and pins the resolved address), `connectors/presets/{mysql,salesforce,netsuite,sap-odata}.ts`
- **Failing tests first:**
  - `tests/gateway/connectors/rest-ssrf.test.ts`: loopback, link-local and private DNS answers are refused; a redirect errors; a second DNS answer after validation is not used (pinned dispatcher).
  - `tests/gateway/connectors/presets.test.ts`: each preset builds a bounded request from config and refuses an unknown field.
- **Acceptance:** spec Q4 decides whether this layer ships at launch.

### C4 · Settings › Share skills (conditional on spec Q9)

- **Frames:** 18.13 (3088:36456)
- **Files:** `packages/platform/src/team/skill-shares.ts`, `team/skill-scan.ts`, `packages/ui/src/team/ShareSkillsSettings.tsx`; `shell/src/components/settings/sections/SkillsSection.tsx` (+1 entry)
- **Failing tests first:**
  - `tests/platform/team/skill-scan.test.ts`: a token, a private key or `/home/<user>/` blocks the share with a reason; a clean skill passes.
  - `tests/e2e/sharing/share-skills.spec.ts`: E2E-13.
- **Acceptance:** run counts show only after at least one run; otherwise "Not used yet".

---

## Stack D: FDE customer fleets (`ws11-fde`), Wave 3 (or post-launch, spec Q11)

### D1 · FDE engagement, invite and join, label, switcher Customers group

- **Frames:** 23.1 (3123:69671), 23.2 (3123:69809), L8.4 FDE scope
- **Files:**
  - `packages/contracts/src/fleet.ts` (`FdeEngagementSchema`)
  - `packages/platform/src/fde-fleet/database.ts`, `fde-fleet/engagements.ts`, `fde-fleet/permissions.ts` (pure `fleetPermissionsFor(membership, engagement)`), `fde-fleet/wiring.ts`
  - `packages/platform/src/team/invite-routes.ts` (the `fde` kind; create-customer-org requires a customer-admin invite)
  - `packages/ui/src/team/OrgSwitcher.tsx` (Customers group, "Invited as FDE"), `packages/ui/src/fleet/FdeJoinCard.tsx`
  - `packages/client/src/fleet/index.ts`
- **Failing tests first:**
  - `tests/platform/fde-fleet/permissions.test.ts`: a table over role × engagement state: an FDE never gets chat, file or brain reads, and never a payer decision; a customer `org:admin` gets fleet access; an ended engagement gets nothing.
  - `tests/platform/fde-fleet/engagements-postgres.test.ts`: accepting an FDE invite creates an `org:member` membership plus an engagement, and a replay is idempotent.
  - `tests/ui/fleet/fde-label.test.tsx`: the label reads "Name (FDE, home org)".
- **Acceptance:** E2E-10 steps 1–2.
- **Dependencies:** A2 (invite kinds), A4 (switcher).

### D2 · Fleet templates

- **Frames:** 23.3 (3123:70486)
- **Files:** `packages/platform/src/fde-fleet/templates.ts`, `fde-fleet/template-routes.ts`, `packages/ui/src/fleet/TemplateStep.tsx`, `packages/contracts/src/fleet.ts` (`FleetTemplateSchema`)
- **Failing tests first:**
  - `tests/platform/fde-fleet/templates-postgres.test.ts`: a body over 64 KiB is refused at `bodyLimit`; saves are revision-checked; only the owner org can read its templates.
- **Acceptance:** the template step lists apps, agents, skills, integrations and policies.
- **Dependencies:** WS-8 `classifyStoreRisk` and `store.install.plan`.

### D3 · Quote, provisioning batch and wizard; delete the `@deferred` org-billing schemas

- **Frames:** 23.4 (3123:71039)
- **Files:**
  - `packages/platform/src/fde-fleet/quotes.ts`, `fde-fleet/batches.ts`, `fde-fleet/batch-worker.ts`, `fde-fleet/batch-routes.ts`
  - `packages/ui/src/fleet/ProvisionWizard.tsx`, `CostPreview.tsx`
  - `packages/contracts/src/fleet.ts`
  - Delete `packages/contracts/src/organization-billing.ts` and its import-map and index lines
- **Failing tests first:**
  - `tests/platform/fde-fleet/batches-postgres.test.ts`:
    - The same idempotency key produces one batch.
    - A stale or changed quote digest is refused.
    - In-flight items are capped at 10 per batch and 20 overall.
    - An item stuck for more than 15 min is marked failed, and the batch ends `partial`, never `completed`.
    - A worker restart resumes without creating a duplicate machine.
  - `tests/ui/fleet/cost-preview.test.tsx`: a count of 0 cannot be quoted; the payer and ETA are shown before Provision.
- **Acceptance:** E2E-10 steps 3–4, with the provider stubbed at the Hetzner boundary only.
- **Dependencies:** WS-15 `billing.quoteComputers` (spec Q7).

### D4 · Customer fleet view and scoped rollout; delete `/admin/dashboard`

- **Frames:** 23.5 (3123:71635)
- **Files:**
  - `packages/platform/src/fde-fleet/fleet-read.ts`, `fde-fleet/rollout.ts`
  - `packages/ui/src/fleet/FleetView.tsx`, `fleet-view-model.ts`
  - `packages/platform/src/legacy-container-routes.ts` (remove the route) and `tests/platform/api.test.ts` (remove the case)
- **Failing tests first:**
  - `tests/platform/fde-fleet/fleet-read-postgres.test.ts`: only the org's computers are returned; paging works; `observedAt` is present on every row.
  - `tests/ui/fleet/fleet-view.test.tsx`: 0 computers renders the empty state, not "healthy"; "No failures" appears only with at least one updated computer; Reconnecting shows after 800 ms and Offline after 5 s; CPU shows "—" without samples.
  - `tests/platform/fde-fleet/rollout.test.ts`: the rollout calls the scoped per-handle deploy, never the fleet-wide one.
- **Acceptance:** E2E-10 step 5.
- **Dependencies:** host metrics from ENG-623 #3901 (optional; spec Q12).

### D5 · Per-customer payer with customer-admin approval

- **Frames:** 23.6 (3123:72169)
- **Files:** `packages/platform/src/fde-fleet/payer.ts`, `fde-fleet/payer-routes.ts`, `fde-fleet/payer-inbox-source.ts`, `packages/ui/src/fleet/PayerSettings.tsx`
- **Failing tests first:**
  - `tests/platform/fde-fleet/payer-postgres.test.ts`: an FDE request stays pending until a customer admin approves; an admin who is also an FDE cannot decide; a concurrent decide has one winner; the pending request expires after 7 days; a request in an org with no customer admin is refused.
- **Acceptance:** E2E-10 step 6.
- **Dependencies:** WS-15 `billing.setOrganizationPayer` and the per-customer invoice line (spec Q7).

### D6 · Handover and leave

- **Frames:** 23.7 (3123:72440)
- **Files:** `packages/platform/src/fde-fleet/handover.ts`, `fde-fleet/handover-routes.ts`, `packages/ui/src/fleet/HandoverDialog.tsx`, `tests/e2e/fde/fde-journey.spec.ts`
- **Failing tests first:**
  - `tests/platform/fde-fleet/handover-postgres.test.ts`: each step is idempotent; a crash after step 2 resumes at step 3; the read-only engagement ends at 30 days; the new owner must be a customer admin; step-up is required.
- **Acceptance:** E2E-10 complete on Web Desktop and Electron.

---

## Stack E: Credentials vault and task sources (`ws11-task-sources`), Wave 3

### E1 · Credentials vault list and per-agent access audit

- **Frames:** 29.1 (3135:77928), 29.3 (3135:78837)
- **Files:**
  - `packages/platform/src/team/vault.ts` (lists integration-account metadata and org-host connector metadata), `team/credential-use-audit.ts`, `team/vault-routes.ts`
  - `packages/platform/src/internal-integration-route-registration.ts` (+1 `recordCredentialUse` hook)
  - `packages/contracts/src/org-apps.ts` (`VaultCredentialSchema`, `VaultAuditEntrySchema`)
  - `packages/ui/src/org-apps/VaultSettings.tsx`, `VaultAudit.tsx`
- **Failing tests first:**
  - `tests/platform/team/vault-postgres.test.ts`: no route response contains a secret value; every proxied use and every denied attempt writes exactly one audit row; retention deletes rows older than 400 days; a member cannot read org credentials.
  - `tests/e2e/sharing/vault.spec.ts`: E2E-15.
- **Acceptance:** the vault view merges platform and connector audits in one paged list.
- **Dependencies:** C2 for connector rows (hidden until it lands).

### E2 · Task sources: Linear and GitHub, Tickets tab, board mirror

- **Frames:** 14.3 (3080:30313), 15.1 "Tickets from" header and Tickets tab, 5.7 "synced with Linear"
- **Files:**
  - `packages/gateway/src/task-sources/{registry,sync,routes,migrations}.ts`, `task-sources/providers/{linear,github}.ts`
  - `packages/gateway/src/project-tasks/database.ts` and `service.ts` (nullable `source`/`source_ref`, partial unique index, mirror-upsert port; `linearConnected` derives from the source)
  - `packages/gateway/src/org-apps/mount.ts` (adds the task-sources mount; `server.ts` unchanged)
  - `packages/ui/src/team/TaskSourcesSettings.tsx`, `TicketsTab.tsx`
- **Failing tests first:**
  - `tests/gateway/task-sources/sync-postgres.test.ts`: a resync with the same cursor creates no duplicates (`ON CONFLICT (project_id, source, source_ref)`); the 5,000-item cap holds; a provider 5xx keeps the last mirror marked stale; an older host bundle without the columns is untouched.
  - `tests/gateway/task-sources/routes.test.ts`: provider errors map to a generic message; every provider fetch has a 10 s timeout; hiding the last visible provider is refused.
  - `tests/e2e/team/task-sources.spec.ts`: E2E-14, with the provider stubbed at the HTTP boundary.
- **Acceptance:** Linear and GitHub issues appear on the Team board and assignment writes back.
- **Dependencies:** the existing integrations proxy (credentials stay with the platform broker).

### E3 · Task sources: GitLab and Jira (Cloud and self-hosted)

- **Frames:** 14.3 (GitLab and Jira rows)
- **Files:** `packages/gateway/src/task-sources/providers/{gitlab,jira}.ts`, `task-sources/base-url.ts` (SSRF checks with a pinned address for self-hosted URLs)
- **Failing tests first:**
  - `tests/gateway/task-sources/self-hosted-ssrf.test.ts`: a private or loopback base URL is refused; a redirect errors.
  - `tests/gateway/task-sources/gitlab-jira.test.ts`: real provider-shaped fixtures parse into mirror rows; assignment is read-only (no write-back call).
- **Acceptance:** all four providers show readiness and steps as in 14.3.

---

## Stack F: App roles and in-app approvals (`ws11-app-roles`), Wave 3, GATED on the Principle VII amendment (spec Q1)

### F1 · Access levels, groups, guests, app roles, who-can-see-what

- **Frames:** 40.1 (3139:85047), L9.1 per-person "Can edit / Can use", L9.3 "asks to edit", A.2 "Who has access · 2 guests"
- **Files:**
  - `packages/platform/src/org-apps/grants.ts`, `org-apps/grant-routes.ts`, `org-apps/access-map.ts`
  - `packages/gateway/src/org-apps/role-policy.ts`, `org-apps/policy-query.ts` (wraps `app-db-query.ts:105` `createQueryEngine`)
  - `packages/contracts/src/org-apps.ts` (`OrgAppGrantSchema`, `AppRolesManifestSchema`, `AccessMapSchema`)
  - `packages/ui/src/org-apps/AccessSettings.tsx`, `AccessMatrix.tsx`
- **Failing tests first:**
  - `tests/gateway/org-apps/role-policy-postgres.test.ts`: a Submitter reads only own rows; a denied field is absent from find, findOne and count results; an update outside the row scope affects 0 rows; an expired guest is refused.
  - `tests/gateway/org-apps/policy.bench.ts`: overhead under 2 ms p95.
  - `tests/platform/org-apps/grants-postgres.test.ts`: revision-checked set; the org admin can always manage; approving an org-owned app access request writes the grant and the decision in one transaction; remove deletes the grant and fences open sessions within 60 s (L9.4).
  - `tests/e2e/sharing/request-remove-org-app.spec.ts`: E2E-06 on an org-owned app with per-person "asks to edit".
- **Acceptance:** the access matrix is computed from the same policy object that enforcement uses. "No rules" renders as such.

### F2 · In-app approval steps and app audit view

- **Frames:** 40.2 lower half (approval steps), 40.4 audit list (app writes)
- **Files:** `packages/gateway/src/org-apps/workflow.ts`, `org-apps/audit.ts`, `packages/ui/src/org-apps/WorkflowStepsEditor.tsx`, `AuditLog.tsx`
- **Failing tests first:**
  - `tests/gateway/org-apps/workflow-postgres.test.ts`: `workflow.advance` succeeds only for the step's role from the previous step; a concurrent advance has one winner; every advance writes one audit row in the same transaction.

### F3 · Internal-tools journey qualification

- **Frames:** 40.0 (3139:84925), 40.5 (3139:87190)
- **Files:** `tests/e2e/sharing/internal-tools-journey.spec.ts`, `tests/e2e/fixtures/expense-approvals-app/` (a fixture app with a `roles` manifest)
- **Failing tests first:** E2E-09 end to end. The gated lane runs only with `org-app-roles` on, and it asserts that at least one test executed.
- **Acceptance:** the 40.0 "Now" column is fully covered, and "Later" items show no UI.

---

## Cross-stack order and waves

- **Wave 2 (proposed, coordinator decides; program default is Wave 3):** A1 → A2 → A3, and B1 → B2.
- **Wave 3:** A4–A5, B3–B5, C1–C4, D1–D6, E1–E3.
- **Gated (Principle VII amendment):** Stack F.
- **Dependency edges (all point backward):**
  1. A1 is first, because the flag keys, `organizations/actor.ts` and `team-org.ts` land there.
  2. B1, C1 and E1 import `team-org.ts`.
  3. B3 depends on A2 (groups); B4 depends on B3; C2 depends on B3 (org host runtime); F1 depends on B5.
  4. D1 depends on A2 (invite kinds) and A4 (switcher).
  5. E1 shows connector rows only after C2; E2 does not depend on E1 for credentials.
- Each stack is rebased by the coordinator daily. A cross-workstream contract change goes through a WS-2 contract PR, including the WS-15 interfaces in spec Q7 and the WS-13 interfaces in spec §10.
- The join page (A3) and Team-without-a-computer reach users only after a platform/app-shell deploy, which Hamed runs.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering teams and orgs, invites, sharing, org apps and access requests, connectors, the vault, and fleets. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-11 builder (ENG-767), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_team_org` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-767 and from that last layer's PR body.

### Factory and Triggers fixture surfaces (ENG-767)

Hamed's December 9 decision adds four UI layers to the 100/100 target. Each layer has its own commit, focused interaction regression, and Light and Dark comparison with its live Figma frame. The flagged development previews use local fixtures.

| Layer | Figma node | User check |
| --- | --- | --- |
| Factory queue | 26.1 `3134:74458` | Open Factory, filter the queue by source, and dispatch a fixture ticket to its worker. |
| Factory run | 26.2 `3134:75045` | Open a run and inspect build, cross-review, verification and evidence. |
| Triggers | 27.1 `3134:76762` | Open Triggers and toggle a fixture rule independently of the other rules. |
| Triggered run | 27.2 `3134:77251` | Open a triggered run and follow its originating ticket and progress entries. |

Claude UI review precedes integration. Service connections, real dispatch and ticket writes belong to a later backend layer.
