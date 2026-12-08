# 2789: Team, org, invites, app sharing, org-owned apps, FDE fleets

Status: Draft · Owner: Hamed · Ticket: ENG-767 (parent ENG-756) · Workstream: WS-11 · Flags: `studio-v2` AND `studio-v2-team-org`
Design: Figma `USFVlYYFZ3WKJBAzFZSceC`, sections J8 Collaborate (3102:57385), J10 FDE (3128:74564, header says "post-launch", see Q11), 60 Internal tools (3142:108003), 77 L6.2/L8/L9 (3177:121479), A.1–A.2 (in J2, 3102:57160), A.3 (in 50, 3102:57457), Settings frames 14.3, 3g.17, 18.13, 18.14, 29.1, 29.3 (in 53, 3102:57488), components Studio/Sidebar `Variant=team` (3189:150918) and `Variant=apps` (3145:90339), Studio/Rail `Active=Team` (3088:39250). Mobile M11 "Team, Discover & sharing" (3210:190633) has a section header and no frames yet (§14).
Builds on: 2689 (`specs/2689-organization-project-access`, `specs/2689-collaborative-app-sharing`), 2694 (`specs/2694-public-visitor-editing`), 2691 (`specs/2691-email-app-invitations`, Matrix.page email allowlist), 2693 (`specs/2693-share-popover-redesign`), 2731 (fleet admin; the spec lives in the ENG-623 stack #3900–#3903 and #3936, all open, and is not on `main`)
Fold-in tickets: ENG-29, ENG-635 (internal tools part), ENG-623 (fleet → FDE), 564, 490, 337/338/339, 644, 645/646, 592, 500, 319

## 1. Goal and users

Matrix works for a team, not only for one person. Four users:

- **Org admin** (Rosa, Ava): invites people by email or link, puts them in teams (groups), sees who has access to what.
- **Member** (Leo, Maya): joins in one click, finds org apps, shares apps they build, asks for access.
- **App builder**: turns a chat-built app into an org tool with releases, roles and an audit log (the internal-tools journey 40.5).
- **FDE** (Hamed at finna.ai): serves several customer orgs from one account. Joins with a limited role, provisions 3–100 computers from a template, watches the fleet, sets who pays, then hands over.

Out of scope: the Rabbits life-sim and hatch flow (WS-6), the Store listing and review (WS-8), secret detection in agent output and commits (29.2, WS-4), the Discover group content (WS-12), org ROI numbers (WS-15), Slack routes (WS-13), the staff-only fleet admin app (2731, ENG-623; see Q12 for who lands that stack), and the software factory frames 26.1–26.3, 27.1–27.2 and 6.10 (ownership unresolved, Q13).

## 2. What exists today (re-verified against `origin/main` 1b7603845b)

| Area | Code | Gap |
|---|---|---|
| Org projection | `packages/platform/src/organizations/database.ts:121-238` (organizations, memberships, webhook inbox, revocation outbox, collaboration denials) | No groups, invite links or FDE engagement |
| Member cap | `organizations/clerk-resolver.ts:17` `MAX_MEMBERS = 2_000`; larger orgs fail verification | Invites must respect the cap (R-11) |
| Roles | `organizations/roles.ts:12-20`: `org:admin`, `org:member`; unknown roles stored, grant nothing | No guest model, no FDE |
| Org routes | `organizations/routes.ts:75-320`: list, members, invitations CRUD, role, remove, delete; `bodyLimit` on all mutations (`:70-73`); last-admin guard `:276-277`; actor from the injected `resolveActor` through a private `resolveValidatedActor` (`:412`, copied in `collaboration/routes.ts:675` and `collaboration/direct-routes.ts:144`) | Invites go to Clerk `invitations/bulk` with no `redirect_url` (`clerk-resolver.ts:145-153`), so there is no Matrix join page |
| Join page | none (`shell/src/app` has no `join`). `shell/src/app/shared/invitations/[invitationId]/page.tsx` is the 2689 collaboration invitation, not an org invite | L8.3–L8.5 are new |
| Shared-app routes | `shell/src/app/shared/app/[scopeId]/page.tsx` (launch, `ShellChatCollaboration`), `shell/src/app/open/shared-app/[scopeId]/page.tsx` (2693 org-link desktop handoff) | No viewer card, no `/a/<appRef>` (L9.2) |
| Org UI | duplicated: `shell/src/components/organization/OrganizationSwitcher.tsx` (139 LOC) vs `desktop/src/renderer/src/features/organization/OrganizationSwitcher.tsx` (195); `OrganizationSection.tsx` 188 vs 270; only `packages/ui/src/organization-management/actions.ts` is shared | Business logic duplicated across Web and Electron (repo rule violation) |
| App sharing | `packages/gateway/src/collaboration/collaborative-app-share-service.ts`, `collaborative-app-access.ts:7-19` (`ready` → full, `blocked` → read-only), share bound to an exact build (`CollaborativeAppBuildRefSchema`, `contracts/src/collaborative-app-sharing.ts:24`) | No access requests, no releases, no org-owned apps |
| Launch tickets | `packages/platform/src/collaboration/ticket-issuer.ts` (platform, not gateway) | Carries no app role |
| Share UI | `packages/ui/src/share/SharePanel.tsx` with `OrganizationTab`, `PrivateTab` (2691 allowlist), `PublicTab` | Figma L9.1 is one audience list, not tabs |
| Org billing | `contracts/src/organization-billing.ts` `@deferred` schemas, re-exported by `index.ts:86` and the `#organization-billing` import map (`package.json:114`) | No symbol has an importer outside the file (grep of all 8 exports): dead |
| Rate limiting | `packages/platform/src/request-admission.ts:14` `createBoundedRateLimiter` (fixed 60 s window, 10 000 keys, LRU) | No hourly window; hourly caps need Postgres counts (§9) |
| Fleet | `customer-vps-routes.ts` `/vps/fleet` (shared secret); `legacy-container-routes.ts:345` `/admin/dashboard` (Docker only) | No customer-org fleet, no batch provisioning |
| Tasks board | `packages/gateway/src/project-tasks/service.ts` (assignee, notifications), `packages/ui/src/project-board/*`; `linearConnected: false` (`service.ts:574`); `project-tasks/database.ts` has no source columns | No AI-employee assignees, no external tickets |
| Feature flags | `packages/platform/src/feature-flags/server-flags.ts:21` `PLATFORM_FEATURE_FLAGS` | No team/org keys |

The gap reports say org-owned apps need an org runtime that "does not exist". That is correct: no machine is owned by an org today (`user_machines.clerk_user_id` is always a person, `packages/platform/src/db.ts:67-69`). This spec adds the org host computer (R-30).

## 3. Constitution scope (Principle VII)

Principle VII (`.specify/memory/constitution.md:111-120`) already allows RBAC "for organization-owned resources". It makes creator-hosted live sharing an explicit exception: any current member may share an app they own with the org, and **every current member receives the app's full declared functionality** while the share is active, with no per-app roles, grants, invitations or acceptance records. This spec keeps that line:

- **Creator-hosted apps** (personal, shared with the org): the org row is on or off. Its level is derived from readiness, never chosen (Can use when `ready`, View only when `blocked`, per 2689/ENG-579). The 2691 email allowlist applies to the Matrix.page published site, not to the live share. The public link is a read-only copy. No per-person roles.
- **Org-owned apps** (hosted on the org computer, owned by a group): access levels `view | use | edit | own` for groups, members and guests, plus app-declared roles with row and field rules.

The L9.1 frame shows "Can edit / Can use" per person on an org app. That is covered by the second bullet. Layers F1 and F2 (per-person grants, app roles, guests) still wait for a written amendment that names "app-declared roles, row and field rules, and guests on org-owned apps", because they add a permission system beyond org roles. The program spec lists this sign-off as a gate (Q1).

## 4. Scope by Figma frame

| Frame (node) | Requirement |
|---|---|
| 15.1 Team · people and AI employees (3081:30306) | R-01, R-02 |
| 15.2 AI employee · Nova (3081:30765) | R-06 |
| 15.3 Teleport · Nova's computer (3081:31110) | R-07 |
| 15.4 Assign a ticket (3081:31430) | R-08 |
| 5.7 Team board · people and agents (3065:20582) | R-08, R-08a, R-09 |
| 33.1 Org analytics and ROI (3138:85252) | R-10 |
| 34.8 Rabbits · share a template (3148:92974) | not WS-11: WS-6 owns; WS-11 lists the link in R-27 |
| Studio/Sidebar `Variant=team` (3189:150918) | R-05 |
| Studio/Rail `Active=Team` (3088:39250) | R-05 |
| Studio/Sidebar `Variant=apps` (3145:90339), "Org apps" by group and "Shared with me" sections | R-32a |
| L6.2 Team · just you (3185:127144) | R-03 |
| L8.1 Invite people · email, link and role (3186:132999) | R-11, R-12 |
| L8.2 Invites · pending, expired and link (3186:133711) | R-13 |
| L8.3 Accept invite · new user (3186:134386) | R-14 |
| L8.4 Accept invite · existing user (3186:134455) | R-15, R-41 |
| L8.5 Invite expired or revoked (3186:134500) | R-16 |
| L9.1 Share an app · people, org, link and public (3186:134649) | R-20, R-21, R-34 |
| L9.2 Shared app · viewer's first open (3186:135519) | R-22 |
| L9.3 Approve a request and remove access (3186:135671) | R-23, R-24 |
| L9.4 Access removed (3186:136510) | R-25 |
| A.1 Apps · org apps by team (3145:91937) | R-31, R-32a |
| A.2 App detail and request access (3145:92450) | R-23, R-31 |
| A.3 Desktop launcher · Org apps tab (3145:92895) | R-32 |
| 18.13 Settings · Share skills (3088:36456) | R-26 (2792 assigns it to WS-8, but 2786 does not claim it; WS-11 builds it unless the coordinator reassigns, Q9) |
| 18.14 Settings · Shared links (3088:36915) | R-27 |
| 14.3 Settings · Task sources (3080:30313), assigned to WS-11 by the 2792 mount table | R-09, R-50 |
| 3g.17 Settings · Organization (3050:15940), assigned by 2792 | R-04, R-13, R-18 |
| 29.1 Settings · Credentials vault (3135:77928), assigned by 2792 | R-51 |
| 29.3 Credentials vault · per-agent access audit (3135:78837), assigned by 2792 | R-52 |
| 40.0 Internal tools · decision table (3139:84925) | R-30..R-39 (the "Later" column, attribute rules, staged rollouts, cross-org sharing, per-table write-back approvals, has no UI) |
| 40.1 Roles, groups and field-level access (3139:85047) | R-35, R-36 (gated) |
| 40.2 Releases, rollback and approval steps (3139:85579) | R-33, R-34, R-37 (gated) |
| 40.3 Org-owned apps and catalog (3139:86134) | R-30, R-31, R-31a |
| 40.4 Data connectors and audit log (3139:86673) | R-38, R-39 |
| 40.5 Journey from build to audit (3139:87190) | E2E-09 |
| 23.1 Org switcher · customer orgs (3123:69671) | R-04, R-40 |
| 23.2 Join a customer org as FDE (3123:69809) | R-41 |
| 23.3 Bulk provisioning · template (3123:70486) | R-42 |
| 23.4 Count, region, plan and cost (3123:71039) | R-43, R-44 |
| 23.5 Customer fleet view (3123:71635) | R-45 |
| 23.6 Billing · who pays per customer (3123:72169) | R-46 |
| 23.7 Handover (3123:72440) | R-47 |

Frames owned elsewhere that consume WS-11 interfaces: 78.3 Interview invite (3181:124441) and 78.29 Bridge · build an internal app (3188:146551), WS-12, use `team.members.list` and `sharing.*`/`orgApps.promote`; L13.3 Delete account (3187:147102), WS-15, uses `orgOwnership.blockingOrgs`.

Frames other specs attribute to WS-11 that this spec does not claim (Q13): 26.1 Factory queue (3134:74458), 26.2 Factory run (3134:75045), 26.3 Merge cards (3134:75604, 2782 table row 84), 6.10 Personal computers vs team worker pools (3072:24590, 2782 row 72), 27.1/27.2 Triggers (3134:76762, 3134:77251; 2784 says WS-4/WS-11, 2782 says WS-6).

Every note frame (`Note / …`) beside these frames was read and is reflected in the requirement text.

## 5. Requirements

Team and org

- **R-01** Team rail page lists people and AI employees in two columns, with tabs Everyone, People, AI employees, Tickets (each with a count). Each person shows role, groups, capability chips and a live status line ("Working on ENG-732 · 2 agents running"), with Message. The header shows the org name, counts and "Tickets from" the connected sources with open and AI-assigned counts ("23 open, 9 on AI employees"). With no source connected the header shows Connect (R-09). The AI employees column is hidden while WS-6 is off, never shown as "0 AI employees".
- **R-02** People come from the platform membership projection (max 2 000 members, `clerk-resolver.ts:17`), paged (100 per page) and virtualized. A row never shows a member whose membership is not positively verified in the last 60 s (existing projection rule).
- **R-03** With one member, Team shows the L6.2 empty state: headline, one line, Invite people (opens L8.1). It never shows "0 AI employees" as success copy. When a second member joins, the page becomes 15.1 without a reload (`org.membership.changed`).
- **R-04** One shared `OrgSwitcher` (in `packages/ui`) groups Personal, Your organization, and Customers · as FDE (each row with role and counts, as in 23.1). Switching never signs out and is under 100 ms warm.
- **R-05** The Team sidebar (`Variant=team`, 3189:150918) has, in order: Search; Overview, Board, Analytics (admins only); WS-12's Discovery section through `TeamSidebarGroupSlot` (hidden while WS-12 is off); one section per group named "<GROUP> · <count>" listing its people and AI employees (members in no group under "Everyone else"); "Handoffs · <count>", the board tickets where the signed-in user is the next actor (assigned to them, or handed back by an AI employee with "needs you"); "Customer orgs · FDE" with the user's engagements (hidden when there are none). Invites live under Settings › Organization (L8.2) and org apps under the Apps sidebar (R-32a). The rail item uses `Active=Team` (3088:39250).
- **R-06** AI employee profile reads WS-6's org rabbits: computer (plan, region, open apps), inbox identity, integrations, current tasks, activity. WS-11 renders it; WS-6 owns the data.
- **R-07** Teleport opens the AI employee's computer through WS-3 `clientFor(computerId)` in a view-only Desktop surface (WS-9 D-19), with WS-11's banner: "You are in Nova's computer · <computer> · View only · Nova keeps working", Take control, Leave. Take control pausing the agent needs WS-4 support (Q6); until then Take control is hidden, not disabled with no reason.
- **R-08** Team board: filters Everyone, People, Agents; one assignee picker for people, AI employees, coding agents on the user's computers and team pool workers (as WS-4 spawn targets), each with current open load or capacity ("2 of 8 busy"). Assigning to an AI employee or agent starts its run through WS-4's `agents.spawn` with the task as the first message; the card links to the run and shows its branch, computer and PR state.
- **R-08a** The board's "Who is on what" side panel lists each person and agent with their current ticket and where it runs. The eye (Watch) opens Teleport for AI employees and agent sessions. For a person it opens only a watch-only share that person created (R-27); without one the eye is absent. A person's "away · back 14:00" shows only when they set it.
- **R-09** Board columns read project tasks (existing `project-tasks`) plus tickets mirrored from task sources (R-50). With no source connected the header says "Connect Linear, GitHub, GitLab or Jira", never "Synced". With a source connected and nothing open it says "Connected · no open tickets".
- **R-10** Org analytics tab renders WS-15's `usage.orgRoi` for admins only. Absent data shows "Not enough activity yet". The tab is hidden while the WS-15 interface is absent.

Invites

- **R-11** Admins invite up to 10 emails per batch, with one role (`org:admin` or `org:member`) and up to 5 groups ("Team" in the UI) applied to the whole batch. A batch that would take active members plus pending invites past 2 000 is refused with "Northwind is at its 2,000-member limit".
- **R-12** Admins create an invite link with expiry (1, 7 or 30 days, default 7), a use cap (1–500), and optional approval. The link is `app.matrix-os.com/join/<code>` with a 128-bit base62 code (22 characters; the Figma `nw-7Hq2` is a placeholder). Only its SHA-256 is stored. L8.2 labels it "Link <org prefix>-<first 4 characters>".
- **R-13** Invites appear under Members with plain states: Pending, Expired, Revoked, Waiting for approval, Joined (counts for links). Revoking an unused Matrix invite link offers a 5 s Undo that flips the same link back to Pending with a revision check. Resend issues a fresh invitation and retires the old one. Email invitation changes go through Clerk.
- **R-14** Email invitees sign up through Clerk with the invited email verified. For a Matrix shareable link, the Matrix join page shows the org, inviter and role, explains that personal computers stay private, and resumes the same join after sign-in. Accepted users reach Team with the welcome tour without provisioning a computer or entering billing.
- **R-15** Existing user: one card, one decision, and the account it applies to ("signed in as …"). "What changes" lists that the org appears in the switcher, that they see org apps, rabbits and the team board, and that personal computers, chats and brain stay private.
- **R-16** An expired, revoked or used-up invite never shows an error page. It explains ("This invite has expired" / "This invite is no longer valid"), and Request a new invite notifies the org admins with the requester's email. Limits: 3 per hour per email and per code, counted in Postgres.
- **R-17** Create and revoke email invitations through Clerk’s invitation API. Clerk’s hosted flow currently handles acceptance. Matrix shareable links use the Matrix join page and create membership through the Clerk Backend API on acceptance. Clerk is the membership source of truth. Project signed events idempotently by Clerk ID and timestamp. Apply groups or FDE assignments only with positive provenance tying the accepted invitation to this actor, organization and current Clerk membership. An email match alone cannot establish that relationship. Mark the invitation Joined and apply its assignments in one transaction. If a revoke races with a successful Clerk join, preserve membership and show admins “Joined after their invite was revoked” with a Remove action that calls Clerk.
- **R-18** Groups: admins create, rename and delete groups (max 200 per org, 80-char names) and add members. Groups are platform data; Clerk has no groups. The UI calls them teams ("Finance team"); the API and data model call them groups.

Sharing (all apps)

- **R-20** One share dialog for every app: an "Add people, teams or emails" field, the audience list, the org row ("Anyone in the org can find and open it"), the public-link toggle (off by default; "Anyone with the link could open a read-only copy"), Copy link and Done. For a creator-hosted app, people means the 2691 Matrix.page allowlist, and the org row is on or off with a derived level (§3).
- **R-21** For an org app the dialog also shows draft changes since the published release ("Draft changes since v1.3") with a Publish button (R-34).
- **R-22** Viewer first open at `app.matrix-os.com/a/<appRef>`: a card with who shared it, the org, the release, the role, and what the app can touch (its declared capabilities in plain words). Open runs it in Apps; members without access see Request access. `appRef` is an org-app slug resolved in the viewer's orgs (a picker if two orgs match) or a creator-hosted scope id, and the page hands off to the existing `/shared/app/<scopeId>` launch. A viewer who is not a member of the owning org sees one generic "You don't have access to this app" card that reveals neither the org nor whether the app exists.
- **R-23** Request access sends `{level, message ≤280}`. Creator-hosted app requests reach the app owner. Org-owned app requests reach the owning group's `own` holders, with org admins as the fallback. Requests appear in the Activity inbox (WS-4), at the top of the share dialog, and in Slack through WS-13 when that route is on (A.2). Requests expire after 14 days.
- **R-24** Approve or deny applies once (revision-checked). Remove access takes effect on the next open and within 60 s for open sessions. What approve and remove change depends on the app type:
  - **Creator-hosted apps (B2, Wave 2, before F1):** only the app owner can list and decide requests. Other actors, including org admins, receive 403. Approval requires `confirmOrgWide: true`. If the audience is closed, approval records `approving` under a revision check, then the owner's share dialog enables the org audience in that owner's session. Once the share is active, the request settles to `approved` with its audit row in one transaction. No `organization_app_grants` row is written. Remove access turns the org audience or the public link off and fences every viewer who lost access (L9.4). Requested levels above Can use are shown but not offered.
  - **Org-owned apps (F1, behind the Principle VII amendment gate):** per-person and per-group approve, levels ("asks to edit") and remove write `organization_app_grants` in the same transaction as the request decision.
- **R-25** A removed viewer sees who removed access, which app and when, "Anything you exported stays yours", plus Request access again. The app icon leaves their Desktop and Apps sidebar.
- **R-26** Settings › Share skills: share a skill with the org ("Team · <org>"), Private, or by link; see run counts; import. The publish path scans for secrets and absolute home paths and blocks on a hit ("Review before sharing" is on and cannot be turned off for link shares). "Team members can update shared skills" is an org setting (default off).
- **R-27** Settings › Shared links: one paged list of every link the user created (previews, chats, watch-only terminals, artifacts, rabbit templates, app public links) with access, expiry and views, and a header count ("4 links · 2 expire today"). Revoke is one click. Defaults for new links: 24 h expiry and sign-in required. Each kind is supplied by its owning workstream through a `ShareLinkSource` (§8). A source that fails marks only its rows "Unavailable".

Org-owned apps and internal tools

- **R-30** An org can have one org host computer (`organization_computers.role = 'org_host'`), provisioned and paid like any computer, with the org as payer, or an org-owned connected machine (6.10 shows "dedicated org host · BYOC"; Q2). Org apps and their data live there and survive any member leaving.
- **R-31** Promote to org app copies a creator-hosted app (files and its Postgres schema) to the org host, with explicit creator confirmation, and assigns an owning group. While the copy runs, the source share is read-only; after it completes, the source's org share redirects to the org app and the creator's copy stays private to them. The catalog (A.1, 40.3) lists org apps by group, with cover, owner, who has access, your access level, and the current release.
- **R-31a** When a member leaves, org apps whose only `own` holder they were move to the owning group's admins, or to org admins when the group is empty. The catalog shows the 40.3 banner ("When Theo left, his 2 apps moved to the Ops group automatically") once to admins.
- **R-32** The Desktop launcher gets an Org apps tab next to All apps and Mine. Locked apps show dimmed and open Request access.
- **R-32a** The Apps sidebar (`Variant=apps`) gets an "Org apps" section grouped by owning group and a "Shared with me" section of creator-hosted apps shared with the user. WS-11 supplies both through `OrgAppsSidebarGroup`; the Apps pane belongs to WS-8/WS-9.
- **R-33** Org apps have releases. Members always run the published release; edits stay in a draft that members cannot see ("not visible to members").
- **R-34** Publish creates an immutable release (build digests from `CollaborativeAppBuildRefSchema`). When the org setting `releaseApproval` is on, an `own` holder other than the author must approve; if no other `own` holder exists, any org admin may approve, and turning the setting on with no possible approver is refused. Rollback moves the published pointer to an earlier release in one revision-checked write.
- **R-35** *(gated)* Access levels `view | use | edit | own` per group, member, or guest. Guests are emails with a required expiry (max 90 days), view only.
- **R-36** *(gated)* App roles declared in `matrix.json` (`roles`, max 20) with per-table row scope (`all` or `ownerColumn`) and field deny lists. The org host gateway enforces them in the query engine (`packages/gateway/src/app-db-query.ts:105` `createQueryEngine`) for every bridge read and write. The admin "Who can see what" matrix is computed from the same policy object.
- **R-37** *(gated)* In-app approval steps: the manifest declares ordered steps with a role each. The bridge verb `workflow.advance(table, rowId, step)` moves a row only when the caller holds that step's role and the row is at the previous step.
- **R-38** Data connectors on the org host: Postgres and REST in v1, with MySQL, Salesforce, NetSuite and SAP (OData) as presets (§16, Q4). Each shows mode (read-only or read/write) and status. Credentials are sealed on the org host and never reach the app frame. Apps call connectors only through the bridge, by connector id.
- **R-39** Every connector call and every org-app write is audited: time, actor (person, app or agent, with the app role), verb, target, row ref, and the approval that allowed it when there is one ("approved by Rosa"). Admins read the log paged and filtered.

FDE and customer fleets

- **R-40** The switcher lists customer orgs the user serves as FDE, with computer counts, pending ones as "Invited as FDE", plus Create a customer org and Provision computers from a template. An FDE who creates a customer org must invite at least one customer admin in the same flow; until a customer admin joins, the FDE org pays (R-46) and handover is unavailable.
- **R-41** An FDE joins through an invite marked `fde`. The card lists what an FDE can do (provision and manage computers; install apps, agents, skills, integrations; see fleet health, rollouts and usage) and cannot (read members' private chats or files, change billing without a customer admin, stay after handover unless kept), and how they appear. The member list shows "Hamed (FDE, finna.ai)". "You stay signed in to your main account."
- **R-42** Fleet templates bundle apps, agents, skills, integrations and policies (ask before commands, no external sharing, AI budget per person). Templates belong to the FDE's own org and are versioned.
- **R-43** The provisioning wizard (Template, Computers, Region and plan, Review) takes 3–100 computers, assignments to people (existing members or invite emails), region and plan. It shows a cost preview (compute, AI estimate, setup, total), the payer and an ETA ("About 6 minutes to create 24 computers") before anything is created.
- **R-44** Provision uses a server quote (digest plus 10-minute expiry) and an idempotency key. A changed price or payer invalidates the quote.
- **R-45** Fleet view per customer org: computer count and health, version spread, AI usage against budget, Needs you, rollout progress, and a paged table (computer, person or "Shared · <purpose>", status, version, CPU, AI this month, last seen). Rollout uses the scoped platform deploy, never a fleet-wide one. CPU shows "—" until host metrics exist (§10).
- **R-46** Billing per customer: "Customer pays" (customer's card) or "FDE org pays and re-bills" (a line per customer on the FDE invoice), plus this month's lines (computers, AI usage, add-on credit, total so far) and Invoices from WS-15. Changing the payer needs approval from a customer admin who is not an FDE on that org.
- **R-47** Handover transfers the FDE-held computers, templates and integrations to a named customer admin, keeps read-only access for 30 days (optional), then ends the engagement. Billing stays with the customer. The user confirms by typing the org name.

Task sources and credentials (assigned by 2792)

- **R-50** Settings › Task sources: GitHub, GitLab, Linear and Jira (Cloud or self-hosted), each with logo, readiness, step count ("1/3"), inline steps (connect under Connect apps, install the Linear agent skill, Show in tasks), and Hide. At least one provider stays visible; hiding the last one is refused. A connected source mirrors open issues (max 5 000 per project, read-only mirror, 5-minute cursor sync on the computer that owns the project) into project tasks with `source` and `sourceRef`. Assignment writes back only to Linear and GitHub in v1. Credentials come from the existing Connect apps integrations through the integration proxy; Matrix never stores a second copy.
- **R-51** Settings › Credentials vault: integration, connector and task-source credentials are listed by name, scope and last use (metadata only), sealed where they are used (connectors on the org host, integrations on the platform broker), and never returned to an app frame or agent. Agents reach them only through the existing integration proxy.
- **R-52** Per-agent access audit: which agent or app used which credential, for what action, and when, including denied attempts. The audit is paged and kept 400 days.

## 6. UX rules from the quality bar, applied

- **Perceived latency:** Team, switcher and share dialog paint from the cached roster and audiences in one frame. Skeletons appear only after 150 ms. Hovering a member row prefetches their profile, hovering an org in the switcher prefetches its roster, and hovering a catalog card prefetches its detail (A.2).
- **Optimistic UI:** inviting, adding to a group, approving a request, setting an access level, publishing and rollback apply at once and reconcile with the server revision. On a 409 the user's choice stays visible with "Changed elsewhere · Review". Nothing reverts silently. Local state clears only after the server confirms.
- **Coyote time:** revoke an invite, remove access and remove from group send immediately. Unused Matrix invite links, grants and group membership rows offer a revision-checked 5 s Undo. The fleet view and org host status wait 800 ms before showing Reconnecting and 5 s before Offline. The org switcher popover tolerates a brief pointer overshoot.
- **Hitstop:** a 60–80 ms settle and one accent pulse on four moments only: Publish release, Approve access, Provision N computers, Hand over. Never on routine edits. Skipped under reduced motion.
- **Graceful degradation:** org host offline means catalog rows show "Org computer offline · Reconnect" and stay listed. Clerk unavailable means Team shows the last projection marked stale with a timestamp, and invites are disabled with a reason. A failed connector marks only its apps as limited. A failed task source keeps its last mirror marked "Last synced <time> · Retry". A missing cross-workstream interface (WS-4 inbox, WS-6 rabbits, WS-12 Discovery, WS-13 Slack, WS-15 ROI) hides its section, never blanks the page.
- **Progressive disclosure:** the share dialog shows people, org and public link. Roles, guests and field rules sit behind "Access settings". The fleet table shows CPU and version; per-computer details open on click.
- **Information scent:** catalog rows show owner group, access count, current release and your level. Invite rows show role, groups and age. Fleet rows show person, version and last seen. Tabs and sidebar sections carry counts. A locked app says "No access" before it is opened.
- **Liveness:** every status dot (member activity, computer health, task-source sync) carries `observedAt`. Data older than 2 minutes renders as stale. Every pending thing has a timeout and an owner: link approvals 7 days (org admins), access requests 14 days (app owners, then org admins), payer change 7 days (customer admins), fleet items 15 minutes per step (batch watchdog), promote jobs 30 minutes (watchdog, then "Promotion failed · Retry"), Clerk `awaiting_upstream` 5 retries (sweeper, then the user), handover read-only 30 days (system).
- **Deadlock freedom:** handover, promotion and provisioning take no lock across a network call (§11). The platform lock order is organization row, then app row, then grant rows. Every approval has a reachable approver: release approval and access requests fall back to org admins, and the last-admin guard keeps at least one admin. A payer change in an org with no customer admin is refused with "Invite a customer admin first", never left pending.
- **Linearizability:** membership has one writer (Clerk webhook projection, `membership_epoch`). Grants, invites, requests and the published-release pointer each have one writer with `WHERE revision = :base`. All surfaces read the same `org.*`, `team.*` and `apps.*` events, emitted after commit.
- **Vacuously true:** fleet "healthy" needs at least one computer. "No failures" in a rollout needs at least one updated computer. "Has access" counts exclude the owner. A role matrix with no rules says "No rules: everyone with access sees all fields". A quote for 0 computers cannot be created. A task source with no open issues says "Connected · no open tickets", never "Synced". Run counts read "Not used yet" at zero. Shared links with none says "No shared links yet".

States per screen (each implements the Figma loading, empty, error and offline states; frames without one use the shared `packages/ui` empty and error states):

| Screen | Empty | Error | Offline/stale |
|---|---|---|---|
| Team (15.1) | L6.2 | "Couldn't load your team · Retry" | last projection, stale timestamp |
| Invites (L8.2) | "No pending invites" | generic, Retry | invites disabled with reason |
| Share dialog (L9.1) | only the owner row | "Couldn't save · Retry", choice kept | read-only with banner |
| Catalog (A.1, 40.3) | "No org apps yet" + Promote an app | generic | "Org computer offline · Reconnect" |
| Fleet (23.5) | "No computers yet" + Provision | generic | Reconnecting (800 ms), Offline (5 s) |
| Task sources (14.3) | all providers with Connect | per-provider "Couldn't reach <provider>" | last mirror, stale |
| Vault, audits (29.1, 29.3, 40.4) | "No credentials yet" / "No activity yet" | generic | stale timestamp |

Keyboard and accessibility: every action registers a ⌘K command through WS-3 `registerStudioCommand` (Invite people, Create invite link, Share app, Request access, Publish release, Roll back, Switch organization, Provision computers, Open fleet, Hand over), with shortcuts from the WS-3 registry. Status dots have text equivalents for screen readers. Focus returns to the trigger when a dialog closes. Typed confirmation (handover) is the only destructive confirmation that cannot use Undo.

## 7. Data model

Platform tables (new migration scope `team-org`, `TEAM_ORG_SCHEMA_REVISION`, run through `runPlatformMigration` like `organizations/database.ts:122`). All are expand-only. Every soft-deleted table is filtered on `deleted_at IS NULL` in normal reads and in delete paths.

- `organization_groups(group_id uuid pk, organization_id fk, name, revision, created_by, created_at, deleted_at)`, unique `(organization_id, lower(name)) WHERE deleted_at IS NULL`.
- `organization_group_members(group_id, actor_id, added_by, added_at, pk(group_id, actor_id))`.
- `organization_invites(invite_id uuid pk, organization_id, kind email|link|fde, email_lower, code_hash bytea unique, code_preview char(4), role, group_ids uuid[≤5], require_approval, max_uses, use_count, clerk_invitation_id, state pending|revoked|expired|exhausted, created_by, created_at, expires_at, revision)`, partial unique `(organization_id, email_lower) WHERE state='pending'`.
- `organization_invite_redemptions(invite_id, actor_id, state joined|awaiting_approval|awaiting_upstream|denied|failed, attempts, decided_by, created_at, pk(invite_id, actor_id))`. A `failed` redemption returns its seat (`use_count - 1`) in the same transaction.
- `organization_access_requests(request_id, organization_id, kind app_access|new_invite, subject_ref, requester_actor_id, requester_email, requested_level, message, state pending|approving|approved|denied|expired, expires_at, decided_by, created_at, revision)`, partial unique on pending `(kind, subject_ref, coalesce(requester_actor_id, requester_email))`, index `(requester_email, created_at)` for the hourly cap.
- `organization_settings(organization_id pk, release_approval bool, members_update_skills bool, revision)`.
- `organization_computers(machine_id pk → user_machines, organization_id, role member|shared|org_host, assigned_actor_id, batch_id, revision)`, partial unique `(organization_id) WHERE role='org_host'`.
- `organization_apps(org_app_id uuid pk, organization_id, host_machine_id, app_slug, owner_group_id, source_creator_actor_id, published_release_id, published_version, lifecycle active|archived, revision)`, unique `(organization_id, app_slug)`.
- `organization_app_promotions(promotion_id, organization_id, source_scope_id, org_app_id, state prepared|copying|importing|completed|failed, steps jsonb, idempotency_key unique, created_by, updated_at)`.
- `organization_app_grants(org_app_id, principal_kind group|member|org|guest, principal_id, level, app_role, expires_at, revision, pk(org_app_id, principal_kind, principal_id))`, used only by gated layers.
- `organization_audit(entry_id bigserial, organization_id, actor_kind person|app|agent|system, actor_id, action, subject_ref, detail jsonb ≤4 KiB, created_at)`, append-only, kept 400 days.
- `credential_use_audit(entry_id bigserial, owner_kind person|org, owner_id, credential_ref, agent_ref, app_ref, action ≤128, outcome allowed|denied, created_at)`, written by the platform integrations proxy (`internal-integration-route-registration.ts`, one additive hook) and kept 400 days. Connector use is audited on the org host (`connector_audit`); the 29.3 view merges both, paged by time.
- `organization_fde_engagements(organization_id, fde_actor_id, home_organization_id, state invited|active|readonly|ended, readonly_until, revision, pk)`.
- `fleet_templates(template_id, owner_organization_id, name, body jsonb ≤64 KiB, revision, deleted_at)`.
- `fleet_quotes(quote_id, organization_id, digest, body jsonb, expires_at)`, swept hourly.
- `fleet_batches(batch_id, organization_id, template_id, template_revision, quote_digest, payer jsonb, state, total, created_count, failed_count, idempotency_key, created_by, created_at)`, unique `(organization_id, idempotency_key)`.
- `fleet_batch_items(batch_id, ordinal, assigned_actor_id, assigned_email, machine_id, provisioning_job_id, state, attempts, error_code, updated_at, pk)`.
- `organization_payers(organization_id pk, payer_kind customer|fde_org, payer_organization_id, pending_kind, pending_requested_by, pending_expires_at, revision)`.
- `organization_handovers(handover_id, organization_id, from_actor_id, to_actor_id, state prepared|executing|completed|failed, steps jsonb, idempotency_key unique, readonly_until)`.

Org host gateway tables (gateway Postgres, additive migration in `packages/gateway/src/org-apps/migrations.ts`): `org_app_releases(release_id, app_slug, version, build jsonb, policy jsonb, snapshot_path, state draft|pending_approval|published|superseded, author, approved_by, created_at)`, `org_app_pointer(app_slug pk, published_release_id, revision)`, `connector_configs(connector_id, kind, name, mode, sealed_credentials bytea, key_id, revision, deleted_at)`, and `connector_audit(entry_id bigserial, connector_id, app_slug, actor_kind, actor_id, app_role, verb, target ≤512, row_ref, approved_by, created_at)`, kept 400 days.

Gateway task sources (every computer, additive migration in `packages/gateway/src/task-sources/migrations.ts`): `task_sources(source_id, project_id, kind github|gitlab|linear|jira, integration_account_ref, base_url, hidden, cursor, last_synced_at, last_error_code, revision)`, plus nullable `source` and `source_ref` columns on the project-tasks table with partial unique `(project_id, source, source_ref) WHERE source IS NOT NULL` (one additive migration in `project-tasks/database.ts`).

Expand, migrate, contract: B3 adds `organization_apps` and leaves creator-hosted shares untouched (no migrate step). D3 replaces the `@deferred` schemas in `organization-billing.ts` with live ones in `fleet.ts`. That file has no symbol importers and no rows, so the contract step (delete) ships in the same layer. Older host bundles ignore the new gateway tables, and the platform never requires them from a bundle older than the version that advertises `orgHost: 1` and `taskSources: 1` in `/api/system/info`.

## 8. Contracts, SDK and events

Contracts (Zod 4, `zod/v4`), new modules with subpath imports: `packages/contracts/src/team-org.ts` (`TeamRosterPageSchema`, `OrganizationGroupSchema`, `OrganizationInviteSchema` (discriminated on `kind`), `CreateInviteLinkInputSchema`, `InviteLandingSchema`, `AcceptInviteResultSchema`, `AccessRequestSchema`, `AccessDecisionInputSchema` (discriminated on `decision: approve|deny`), `ShareLinkSchema`, `PersonRefSchema`, `TaskSourceSchema`); `org-apps.ts` (`AppShareStateSchema`, `OrgAppSchema`, `OrgAppReleaseSchema`, `OrgAppGrantSchema`, `AppRolesManifestSchema`, `AccessMapSchema`, `ConnectorSchema` (discriminated on `kind`), `ConnectorAuditEntrySchema`, `VaultCredentialSchema`, `VaultAuditEntrySchema`); `fleet.ts` (`FdeEngagementSchema`, `FleetTemplateSchema`, `FleetQuoteInputSchema`, `FleetQuoteSchema`, `FleetBatchSchema`, `FleetComputerRowSchema`, `OrganizationPayerSchema`, `PayerDecisionInputSchema`, `HandoverInputSchema`). `organization-management.ts` gains nothing breaking; new fields are optional.

OpenAPI paths (platform, app domain): `GET /api/organizations/{orgId}/team`, `GET|POST /api/organizations/{orgId}/groups`, `PATCH|DELETE /api/organizations/{orgId}/groups/{groupId}`, `PUT|DELETE /api/organizations/{orgId}/groups/{groupId}/members/{actorId}`, `POST /api/organizations/{orgId}/invite-links`, `POST /api/organizations/{orgId}/invites/{inviteId}/decide`, `POST /api/organizations/{orgId}/invites/{inviteId}/undo-revoke`, `POST /api/join/landing`, `POST /api/join/accept`, `POST /api/join/request` (the code travels in the body, never in an API path), `GET|POST /api/apps/{appRef}/access-requests`, `POST /api/access-requests/{requestId}/decide`, `GET /api/share-links`, `DELETE /api/share-links/{kind}/{id}`, `GET /api/organizations/{orgId}/apps`, `POST /api/organizations/{orgId}/apps/promote`, `GET /api/organizations/{orgId}/apps/promotions/{promotionId}`, `PUT /api/organizations/{orgId}/apps/{orgAppId}/grants`, `GET /api/organizations/{orgId}/apps/{orgAppId}/access-map`, `GET|POST /api/organizations/{orgId}/fleet/templates`, `POST /api/organizations/{orgId}/fleet/quotes`, `POST /api/organizations/{orgId}/fleet/batches`, `GET /api/organizations/{orgId}/fleet`, `POST /api/organizations/{orgId}/fleet/rollouts`, `GET|POST /api/organizations/{orgId}/payer`, `POST /api/organizations/{orgId}/payer/decide`, `POST /api/organizations/{orgId}/handover`, `GET /api/vault/credentials`, `GET /api/vault/audit`. Org host gateway: `GET|POST /api/org-apps/{slug}/releases`, `POST /api/org-apps/{slug}/releases/{id}/approve|publish`, `POST /api/org-apps/{slug}/rollback`, `GET|POST /api/connectors`, `POST /api/connectors/{id}/test`, `GET /api/connectors/audit`. Every gateway: `GET /api/task-sources`, `POST /api/task-sources/{kind}/connect`, `PATCH /api/task-sources/{sourceId}` (hide, show in tasks), `POST /api/task-sources/{sourceId}/sync`.

`@matrix-os/client` namespaces (files owned by WS-11 inside the WS-2 package): `team.members.list` (the roster; name expected by WS-12), `team.groups.{list,create,rename,remove,addMember,removeMember}`, `team.invites.{list,create,createLink,revoke,undoRevoke,resend,decide}`, `team.sso.status`, `join.{landing,accept,requestNew}`, `sharing.{get,update,links.list,links.revoke,skills.*}`, `apps.accessRequests.{create,list,decide}`, `orgApps.{catalog,promote,promotion,releases.{list,publish,approve,rollback},grants.set,accessMap}`, `connectors.{list,create,test,query,audit}`, `taskSources.{list,connect,update,sync}`, `vault.{list,audit}`, `fleet.{templates.*,quote,provision,batch,status,computers,rollout}`, `fleet.payer.{get,requestChange,decide}`, `fleet.handover`. 2773 also lists `factory.*` as WS-11's; this spec does not define it (Q13).

Events on the WS-2 ordered stream, each with `revision` and `occurredAt`, emitted only after the write commits: `org.membership.changed {organizationId, membershipEpoch}`, `team.invite.changed`, `team.group.changed`, `apps.share.changed {appRef, shareRevision}`, `apps.accessRequest.changed`, `orgApps.release.changed {orgAppId, publishedReleaseId, revision}`, `orgApps.promotion.changed`, `taskSources.changed`, `fleet.batch.progress {batchId, created, failed}`, `fleet.computer.changed`, `fleet.handover.changed`. Payloads carry ids and revisions only, never emails or names.

## 9. Security architecture

| Route group | Auth | Authorization |
|---|---|---|
| Team, groups, invites (read) | Clerk session or WS-2 scoped token `team:read` | Active member, membership verified within 60 s |
| Groups and invites (write), invite decide, undo-revoke | Session or `team:admin` | `org:admin`; last-admin guard kept (`routes.ts:276`) |
| `POST /api/join/landing` | Public | Rate limit 30/min per IP and 10/min per code hash (`createBoundedRateLimiter`); returns only org name, logo, inviter name, role, masked email |
| `POST /api/join/accept` | Session | Matrix shareable link acceptance. Clerk handles email invitations. Any restricted link also checks its verified-email constraint. Group and FDE assignments require the invitation and current membership provenance in R-17. |
| `POST /api/join/request` | Public | 3/hour per email and per code (Postgres count); generic 202 either way, so it does not reveal membership |
| Access requests and decisions | Session | Requester: has the link or can see the catalog row. List and decide: app owner for creator-hosted apps, owning group's `own` holder or org-admin fallback for org-owned apps (F1). |
| Share links | Session or `sharing:manage` | Creator of the link only |
| Org apps catalog, promote | Session | Member (catalog). Promote: creator of the source app AND `org:admin` or a member of the target group |
| Grants, access map *(gated)* | Session | `own` level or `org:admin` |
| Vault list and audit | Session or `team:admin` | `org:admin` for org credentials; owner for personal ones |
| Task sources (gateway) | `requireRequestPrincipal` (`packages/gateway/src/request-principal.ts`) | Computer owner, or project member with board edit rights for hide/show |
| Org host release and connector routes | Platform-signed launch ticket (`packages/platform/src/collaboration/ticket-issuer.ts`, extended with level and app role) | Level `edit` for drafts, `own` to publish or approve (org admin as fallback, R-34), `org:admin` for connectors |
| Fleet, templates, quotes, batches, rollouts | Session or `fleet:write` | Customer `org:admin` or an active FDE engagement; never guests |
| Payer request / decide | Session | Request: FDE or customer admin. Decide: customer `org:admin` who has no FDE engagement on that org |
| Handover | Session plus step-up (recent sign-in within 10 min) | FDE with an active engagement; the new owner must be a customer `org:admin` |

Rules:

- **Principal:** platform routes get the actor from the injected `resolveActor` through one shared helper, `resolveValidatedActor`, extracted from `organizations/routes.ts:412` into `organizations/actor.ts` (the two copies in `collaboration/` move to it in A1). Gateway routes use `requireRequestPrincipal`. Never `getUserIdFromContext` (check-patterns §8).
- **Input:** every mutating route, DELETE included, has `bodyLimit` (16 KiB JSON; 1 B for bodyless; 64 KiB for templates). Path and query params are parsed with Zod at the route boundary (`ClerkOrganizationIdSchema`, uuid, `SAFE_SLUG`, bounded cursor and limit). Decide endpoints take a discriminated union keyed by `decision`; no generic payload is cast in a service.
- **Errors:** generic ("Invite unavailable", "Organizations unavailable"). Clerk, Stripe, Hetzner, Postgres, task-source and connector errors are logged server-side and never echoed; client stores show only allowlisted messages and fall back to a generic one. Connector and task-source tests return coarse booleans. A missing dependency (Clerk client, org host, flag service) returns 503, never 404. Services throw typed errors mapped in one place; no raw `Response` is thrown.
- **Invite codes.** Matrix shareable links carry a 128-bit base62 code and store only its SHA-256 hash. Compare in constant time, redact the code in logs and telemetry, and send `Referrer-Policy: no-referrer`. Clerk email invitations use Clerk’s hosted acceptance flow. D51 reserves `/join/clerk` for a future custom redirect carrying a Clerk-issued ticket. Enable it only after the tracking-free host is qualified and the production Cloudflare and GCP operators confirm query omission at ingress and in all retained log sinks.
- **SSRF:** REST connectors and self-hosted Jira or GitLab URLs run through the existing SSRF helpers: DNS resolve, private, link-local, loopback, multicast and documentation ranges refused, `redirect: "error"`, 10 s timeout, and the fetch pinned to the resolved address through an undici dispatcher so DNS rebinding cannot swap the target. Postgres and MySQL connectors may target private addresses on purpose. That exception is admin-only, needs explicit host entry, and is recorded with a dated `pattern-allow` line that Hamed approves.
- **Credentials:** connector credentials are sealed with AES-256-GCM using a per-host key in the host env (`/opt/matrix/env`, outside `$MATRIX_HOME`, so exports never contain it), with `key_id` stored per value for rotation. Task-source and integration tokens stay with the platform integrations broker (Pipedream stays platform-owned); computers reach them only through `/api/integrations*`. No secret appears in URLs, logs, events or error messages.
- **FDE limits** are enforced on the server: an engagement grants `fleet:*` and app install, never chat, file or brain reads on member computers, and never payer changes without a customer admin.
- **App frames** never see connector credentials, grants or other users' rows. Row and field rules apply on the org host before results leave the gateway.

Third-party data flow: Clerk receives invite emails, roles and the join URL (it sends the invitation email); Stripe receives payer and line items through WS-15; Hetzner receives machine requests through the existing provisioning jobs; Linear, GitHub, GitLab and Jira receive the assignee on write-back (Linear and GitHub only); connector targets receive the queries apps run; Slack receives access-request notifications through WS-13 (counts, app name and requester name only); PostHog receives feature events with ids, never emails, codes, app data or message text.

## 10. Integration wiring

- **Startup (platform `main.ts`, additive):** `createTeamOrg({ db, organizations, clerk, flags, resolveActor })` runs `bootstrapTeamOrgDatabase`, then starts the invite and request expiry sweeper (every 10 min), the Clerk `awaiting_upstream` retry (same sweeper), the promotion watchdog (every 60 s) and the fleet batch worker (every 15 s). It mounts one router: one added line in `main.ts`, plus start and stop lines in `platform-startup.ts` and `shutdown-platform-app.ts`. Shutdown stops the timers, waits for in-flight worker ticks (5 s cap), then the pool owner closes the pool.
- **Startup (gateway `server.ts`, one added line, since the file is 1,970 lines and the `large-file` rule fails at 2,000):** `mountWs11Runtimes()` in `packages/gateway/src/org-apps/mount.ts` wires both runtimes. `createOrgAppsRuntime({ appDb, ticketVerifier, vaultKey })` mounts only when `MATRIX_ORG_HOST=1`, which provisioning sets for org-host machines. `createTaskSources({ db, projectTasks, integrations })` mounts on every gateway behind the flag and starts the 5-minute sync (max 2 sources syncing at once). Shutdown aborts in-flight connector queries and syncs, then destroys connector pools.
- **Config:** `MATRIX_ORG_HOST` and the vault key path come from host env; `PLATFORM_INTERNAL_URL` and the existing `UPGRADE_TOKEN`/`MATRIX_HANDLE` reach the integrations proxy. No new secret on customer VPSes.
- **Flags:** platform `PLATFORM_FEATURE_FLAGS` gains `studioV2TeamOrg: 'studio-v2-team-org'` plus kill switches `team-invite-links`, `org-apps`, `org-app-roles` (gated), `org-connectors`, `task-sources` and `fde-fleets`. Clients gate on `studio-v2` AND the workstream flag via `useFeatureFlag`. With a flag off, routes return 404 and existing org routes behave as today.
- **Release path:** the join page, sign-up with invite and Team-without-a-computer are served by the platform app shell at `app.matrix-os.com`; they reach users only after a platform/app-shell deploy (Hamed), not a host-bundle publish. Org host and task-source code ships in host bundles.
- **Consumes:**
  - WS-2: `@matrix-os/client` core, `APP_OS_OPERATIONS` + `PUBLIC_API_BINDINGS` entries with `target: "platform"` and `defineApiRoute`, dot-form scopes, and the S5 cursor convention on the platform stream `client.subscribe(name, { after })` (added to WS-2 by 2780 reconciliation).
  - WS-3 (2781): `registerRailItem({ id: "team" })`, `registerSidebarPane("team")`, `registerStudioCommand`, `registerSidebarRowMenu`, `clientFor(computerId)`.
  - WS-4 (2782): the `InboxSource` interface `{ source, list(cursor), subscribe(onChange) }`, implemented by WS-11 for access requests, link approvals and payer approvals; `agents.spawn` and spawn targets with load for assignment.
  - WS-6 (2784): the org rabbit list and profile read, keyed by the employee ↔ rabbit link `rabbitId`.
  - WS-8 (2786): `classifyStoreRisk` (template apps) and the store install plan (`store.install.plan`) for template provisioning.
  - WS-9 (2787): D-19 view-only Desktop surface and D-17 launcher tab mount.
  - WS-13 (2795): Slack notification for access requests (A.2), optional.
  - WS-15 (2792): LC-1 sign-up with `?invite=<token>`, LC-11 Settings mount table, LC-22 delete-account check. Not yet in 2792 and requested through a WS-2 contract PR: `billing.quoteComputers`, `billing.organizationAccount`, `billing.setOrganizationPayer`, `usage.orgRoi` (Q7). D3, D5 and A4's analytics tab stay hidden until they exist.
- **Produces:**
  - For WS-12 (2790): `OrgComputerRef` (the org host), `resolveOrgPrincipal(actorId, orgId)`, `client.team.members.list`, `team.sso.status` (read-only Clerk enterprise-connection state; v1 returns `not_configured`), read-only `connectors.query`, `orgApps.promote` for 78.29, and `TeamSidebarGroupSlot` inside the Team pane that WS-11 registers with WS-3 (2790 expects a WS-3 "Team sidebar group registry"; the slot is that registry, Q14).
  - For WS-8: `resolveOrgRole(clerkUserId, orgId)` and `sharing.shareAppWithOrg(slug, orgId)`.
  - For WS-6: `PersonRef` (`{ kind: "person", actorId } | { kind: "ai_employee", rabbitId }`) and org roles for org-computer rabbit writes.
  - For WS-13 (2795 table row 386): `resolveOrgAgentComputer(orgId)` (the org host, else null), the `org_service` principal, and `resolveGroupMembership(orgId, actorId)`.
  - For WS-15: `orgOwnership.blockingOrgs(actorId)` for the delete-account check (LC-22).
  - For WS-10 (Q31, accepted 2026-12-08), in B1: `sharing.sharedWithMe({ kinds?, cursor?, limit ≤ 100 })`, a paged read-only list of items shared with the caller (apps and `ShareLinkSource` items such as documents), and `sharing.openDialog({ ref })`, which opens the one share dialog (R-20) for a file or app ref. `org.drive.list` and `team.freeBusy` are not produced in v1; Office hides Org drive and the team free-busy row.
  - For WS-9: `OrgAppsLauncherTab`, the teleport banner; for WS-8/WS-9's Apps pane: `OrgAppsSidebarGroup`.
  - `ShareLinkSource`, registered by WS-5 (chats), WS-1 (terminals), WS-16 (run pages), WS-6 (templates) and WS-9 (previews, artifacts).
  - The client namespaces and events in §8, which WS-2 turns into the CLI (`matrix team ls|assign`, `matrix fleet provision|status`) and MCP.
  - The shared `OrgSwitcher` component.
- **2731 overlap:** the staff fleet admin stays separate (internal org, staff grants). WS-11 reuses its host metrics sampler (#3901) for 23.5 when it lands. Until then the fleet view reads `last_seen_at` and the version from `user_machines` and CPU shows "—". 2793 (WS-16) expects `fleetPermissions(role)`, the fleet audit and VM metric samples from WS-11; those are 2731 deliverables (Q12).

## 11. Failure modes

- **Timeouts:** Clerk 10 s, Stripe 10 s, Hetzner via the existing provisioning jobs, org host calls 10 s, task-source providers 10 s, connectors 10 s (query statement timeout 10 s, 5 000 rows max), promotion copy 10 min per step.
- **Transactions (two or more related writes):** invite create plus group ids; link accept (`use_count` increment plus redemption row); webhook projection plus invite Joined plus group rows; request decide plus grant plus audit row; group delete plus member rows; release publish (release state plus pointer plus audit); payer decide plus pending clear plus audit; each handover step plus its `steps` entry. Network calls (Clerk, Stripe, org host, providers) happen outside every transaction.
- **Concurrency:**
  - Accepting a link invite increments `use_count` with `UPDATE … WHERE use_count < max_uses AND state='pending' RETURNING`, so one winner takes the last seat.
  - Approve, deny, undo-revoke, grant set and payer decide use revision-checked UPDATEs.
  - Group names are unique by index; create uses `ON CONFLICT DO NOTHING` and then selects the existing row.
  - The published pointer is updated with `WHERE revision = :base`.
  - Task-source mirror upserts use `ON CONFLICT (project_id, source, source_ref)`.
- **Partial failure:**
  - Link accept writes the redemption row, then calls Clerk (outside the transaction). If Clerk fails, the redemption stays `awaiting_upstream` and the sweeper retries 5 times; then it becomes `failed`, returns the seat, and the page shows "Couldn't add you, try again" with a retry button.
  - A Clerk webhook that arrives before the redemption row exists is idempotent: the projection records the membership, and the later accept finds it and marks the redemption joined.
  - Promotion is a durable job: freeze the source share (read-only), export on the creator's gateway, transfer, import on the org host, then insert the catalog row and redirect the share in one transaction. A failure at any step unfreezes the source and leaves no catalog row; a restart resumes at the first incomplete step.
  - Bulk provisioning is a durable batch. Each item reuses `customer-vps-provisioning-jobs`, with at most 10 items in flight per batch and 20 across all batches. An item stuck more than 15 min is marked failed. A batch ends `partial` and shows Retry failed, never "complete".
  - Handover follows the 2731 pattern: prepare, confirm, execute. Each step (machine owner transfer, template transfer, integration transfer, engagement end) is idempotent and recorded in `steps`. A restart resumes at the first incomplete step.
  - A task-source sync failure keeps the last mirror and records `last_error_code`; it never deletes mirrored rows.
- **Crash recovery:** release snapshots are written to a temp directory and renamed. A draft never overwrites a published snapshot.
- **Offline and reconnect:** clients resume `org.*`, `team.*`, `apps.*` and `fleet.*` events from the stored cursor. A missed revision triggers one refetch, not a full reload.
- **Membership end:** removal fences app grants and org-app launch tickets through the existing revocation outbox (`organization_revocation_outbox`). Within 60 s open sessions see L9.4. A removed member's assigned computer becomes Unassigned and sleeps; reassigning or deleting it is an admin action. Their sole-owned org apps move per R-31a.

## 12. Resource management

| Resource | Cap | Eviction or cleanup |
|---|---|---|
| Members per org | 2 000 (`MAX_MEMBERS`) | Invites refused at the cap |
| Groups per org / members per group | 200 / 2 000 | Soft delete; purged after 30 days |
| Pending invites per org | 500 (email plus link) | Expiry sweeper every 10 min |
| Access requests pending per app | 200 | Expire after 14 days |
| Grants per org app *(gated)* | 500 | Expired guest grants deleted by the sweeper |
| Org apps per org | 200 | Archive |
| Promotion jobs | 1 active per source app, 3 per org | Failed jobs kept 30 days |
| Releases per org app | 50 kept; snapshots 2 GiB per app | Oldest superseded release snapshots deleted, never the published one or the previous one |
| Connectors per org | 50; pool of 2 connections per connector, 60 s idle timeout; audit 400 days | Pools destroyed on shutdown and on connector delete; daily retention job |
| Task-source mirror | 5 000 open items per project, 4 sources per project, 2 concurrent syncs per computer | Closed items dropped after 30 days; sync cursor per source |
| Vault audit, org audit | 400 days | Daily retention job |
| Fleet batch size | 100 items; 3 active batches per org | Quotes swept hourly |
| Client caches | roster 2 000 rows, fleet 500 rows, LRU over 5 orgs | Evicted on org switch beyond 5 |
| Rate limiter maps | 10 000 keys, LRU, 60 s window | Existing `createBoundedRateLimiter`; hourly caps use Postgres counts |

No new WebSocket registries: events ride WS-2's stream. Every timer is cleared on shutdown.

## 13. Performance budgets, measured in CI

| Budget | Measured by |
|---|---|
| Org switch warm < 100 ms; Team tab switch < 100 ms | `tests/e2e/team/perf.spec.ts`: Playwright `performance.measure` between click and the first row paint, median of 20 runs, Web Desktop and Electron |
| Share dialog and Invite dialog open, input-to-paint < 50 ms | same file, Event Timing API |
| Team sidebar and roster scroll at 60 fps with 10 000 rows (2 000 people plus 8 000 tickets in a fixture) | Playwright CDP frame stats over a scripted scroll; at most 2 % dropped frames |
| Role-policy query overhead < 2 ms p95 against an unfiltered query on 10 k rows | `tests/gateway/org-apps/policy.bench.ts` (Vitest bench with an asserted threshold) |
| `GET /team` p95 < 150 ms with 2 000 members | `tests/platform/team/team-roster-postgres.test.ts`, timing assertion on real Postgres |
| No layout shift on toasts, request banners or Undo | CLS = 0 asserted in the e2e specs |

A regression fails the PR. The perf spec runs in the required e2e lane and asserts that it executed.

## 14. Surface matrix

| Surface | Team, invites, join | Share, request, removed | Org apps, releases, roles | Connectors, vault, task sources | FDE fleet |
|---|---|---|---|---|---|
| Web Canvas | pass | pass | pass | pass | pass |
| Web Desktop | pass | pass | pass | pass | pass |
| Electron Desktop | pass (reference) | pass | pass | pass | pass |
| Web Mobile | roster read, join, accept | org share on/off, copy link, viewer card, request, removed | catalog plus open published release | N/A* | read-only fleet view |
| Native Mobile (WS-17 builds on these SDK calls) | roster read, join deep link, accept | org share on/off, copy link, viewer card, request, removed | catalog plus open | N/A* | read-only fleet view |

Mobile has no designs yet: the Figma section M11 "Team, Discover & sharing" (3210:190633) holds only its header. Mobile screens follow WS-17's patterns over the same `packages/ui` models, and a design pass on M11 is a prerequisite for mobile live evidence (Q10b).

\*Recorded parity exception, which needs reviewer approval: connector setup, the role editor, the provisioning wizard, payer changes, task-source connect and handover are admin desktop tasks. Figma has no mobile frames for them, and they involve secrets or typed confirmation. Mobile shows "Open on a computer to finish this" with a handoff link.

## 15. Acceptance: journey e2e (Playwright, Web Desktop and Electron)

| Test | Frames | Failure/recovery exercised | Authority boundary | Lane |
|---|---|---|---|---|
| E2E-01 New org: Team just you → invite 2 emails with role and group → Pending rows | L6.2, L8.1, L8.2 | Clerk revoke for email and 5 s Undo for an unused Matrix invite link | non-admin gets 403 | required e2e |
| E2E-02 New user accepts a hosted Clerk email invite and reaches Team with the tour | L8.3, 15.1 | Wrong account refused, matching email alone grants no groups | Accepted invitation and current Clerk membership | Required E2E on the Clerk test instance |
| E2E-03 Existing user accepts a link invite that needs approval → admin approves → joined | L8.4, L8.2 | Clerk outage → `awaiting_upstream` → retried | last seat, one winner | required e2e |
| E2E-04 Revoked and expired links → explanation → Request a new invite reaches the admins | L8.5 | 4th request in an hour gets the same 202 and no notification | public route reveals nothing | required e2e |
| E2E-05 Share a creator-hosted app with the org and the public link → viewer card → open | L9.1, L9.2 | org level follows readiness | non-member sees the generic card | required e2e (collaboration config) |
| E2E-06 Request access → owner approves from the dialog → requester opens; Remove → L9.4 within 60 s | A.2, L9.3, L9.4 | open session fenced | non-owner decider 403 | required e2e |
| E2E-07 Promote an app to an org app → catalog by group → launcher Org apps tab → locked app shows Request; creator leaves → app still opens, moved to group | 40.3, A.1, A.3 | promotion interrupted → resumes | creator confirmation required | required e2e |
| E2E-08 Draft edit invisible to members → Publish with approval → members on the new release → Rollback | 40.2, L9.1 | concurrent publish, one winner | author cannot self-approve | required e2e |
| E2E-09 (gated) Build to audit: roles Admin, Approver, Submitter, Guest; a submitter sees only own rows and no bank field; audit lists each action | 40.1, 40.4, 40.5 | guest after expiry refused | row and field rules on the org host | gated e2e |
| E2E-10 FDE: invited → appears as "(FDE, home org)" → template → quote for 3 computers (stubbed provider) → batch completes → fleet view → payer change approved → handover | 23.1–23.7 | worker restart mid-batch, no duplicate machine | FDE cannot decide payer | required e2e (Hetzner stub) |
| E2E-11 Team board assign to an AI employee → run linked; Teleport view-only | 5.7, 15.4, 15.3 | WS-6 off hides the column | view-only blocks input | required e2e |
| E2E-12 Shared links lists 4 kinds → revoke one → link dead | 18.14 | one failing source marks only its rows | creator only | required e2e |
| E2E-13 Share a skill containing a secret → blocked with reason; clean skill shared → run count | 18.13 | — | org vs link audience | required e2e |
| E2E-14 Connect Linear (stub at the HTTP boundary) → issues appear on the board → assign → state written back; Hide removes the source rows | 14.3, 5.7 | provider 5xx keeps a stale mirror | last visible provider cannot be hidden | required e2e |
| E2E-15 Vault lists a connector credential; an app query is audited with the app and actor; a denied attempt is listed | 29.1, 29.3, 40.4 | — | sealed value never returned | required e2e |

Each required lane asserts that at least one test executed. Native Mobile and Web Mobile journeys are owned by WS-17's lanes against the same SDK calls.

## 16. Dead code removed

- `packages/contracts/src/organization-billing.ts` (all `@deferred` schemas; no symbol importers) plus the `#organization-billing` import map entry (`package.json:114`) and `index.ts:86`: deleted in D3.
- Duplicated org UI: `shell/src/components/organization/OrganizationSwitcher.tsx`, `desktop/src/renderer/src/features/organization/OrganizationSwitcher.tsx`, `shell/src/components/settings/sections/OrganizationSection.tsx`, `desktop/src/renderer/src/features/organization/OrganizationSection.tsx`: replaced by `packages/ui/src/team/*` in A4.
- Copies of `resolveValidatedActor` in `packages/platform/src/collaboration/routes.ts:675` and `collaboration/direct-routes.ts:144`: replaced by `organizations/actor.ts` in A1.
- `GET /admin/dashboard` in `packages/platform/src/legacy-container-routes.ts:343-~400` and its test `tests/platform/api.test.ts:300`: a Docker-only view that does not apply to VPS or metal (spec 2731 §1, in PR #3900). Deleted in D4, after checking that the ENG-623 stack does not touch it.
- Candidates, deleted only with evidence: `packages/ui/src/collaboration/LegacyLiveAccessButton.tsx`, `LegacyResourceAccessButton.tsx` and `LegacyTerminalAccessButton.tsx` manage pre-2689 standalone shares. They are mounted in `shell/src/components/file-browser/FileResourceSharing.tsx`, `shell/src/components/terminal/TerminalSharing.tsx`, `desktop/src/renderer/src/features/files/DesktopResourceSharing.tsx`, `desktop/src/renderer/src/features/terminal/DesktopTerminalSharing.tsx` and `packages/ui/src/chat/ChatSharingButton.tsx` (WS-5's file). They are deleted in C1 once a read-only production query shows zero active standalone scopes and WS-5 agrees to the `ChatSharingButton` edit. Otherwise C1 keeps them and Shared links becomes their management surface.

## 17. Quality operations

- **Zero-bug policy:** bugs found in the dev build are triaged by the coordinator to WS-11 and fixed within 2 days (high) or 7 days (low), or marked won't-fix with a reason. While WS-11 has an open high bug, no new feature layer starts. Each wave ends with a quality week and a recorded walkthrough of E2E-01..E2E-15 on Electron and Web.
- **Observability:** PostHog events `team_invite_sent`, `team_invite_accepted`, `app_share_changed`, `app_access_requested`, `app_access_decided`, `org_app_promoted`, `org_app_published`, `fleet_batch_finished`, `fde_handover_completed`, `task_source_synced` (ids and counts only), error tracking per feature, and one SLO dashboard: join success rate, access-request time to decision, promotion success rate, batch item success rate, task-source sync freshness.
- **Design fidelity:** each UI layer names its frames (node ids in the plan), includes a side-by-side comparison checked by an agent and then a human, and uses only `packages/ui` components and `@matrix-os/brand` tokens.

## 18. Risks and open questions for Hamed

1. **Constitution VII amendment** for app roles, per-person grants and guests on org-owned apps (F1, F2). Proposed wording: "Org-owned apps MAY define app roles, row and field rules, and expiring guest access; creator-hosted shares stay role-free." Who signs off, and by when?
2. **Org host computer:** is it a normal paid plan computer charged to the org's payer, included in a team plan (WS-15), or may it be an org-owned connected machine (6.10 "dedicated org host · BYOC")?
3. **Fleet computer ownership:** FDE-provisioned per-person computers are owned by the customer org, and the assigned person signs in to them. Do org admins get read access to their chats (ENG-642/647, paused)? This spec says no.
4. **Connectors v1 scope:** Postgres and REST are native. Are MySQL, Salesforce, NetSuite and SAP OData acceptable as presets in a later layer (C3), or are they needed at launch?
5. **Wave:** the program puts WS-11 in Wave 3, but L8 and L9 are lifecycle rows in section 77. Pull A1–A3 and B1–B2 into Wave 2?
6. **Teleport take-control:** "Take control pauses the agent" needs a pause verb that most harnesses lack. Is v1 view-only Teleport with Take control hidden acceptable, or should WS-4 add the pause verb?
7. **WS-15 interfaces:** `billing.quoteComputers`, `billing.organizationAccount`, `billing.setOrganizationPayer`, `usage.orgRoi` and the per-customer Stripe invoice line for "FDE org pays and re-bills" are not in 2792. Does WS-15 take them, or does WS-11 build them inside `packages/platform/src/fde-fleet/` with WS-15 review?
8. **Feasibility risk:** the gap analysis recommended cutting FDE fleets, org-owned apps and row and field rules from v1. Hamed's decision log keeps them. Mitigation: each sits behind its own kill switch and stack, so a stack can slip without blocking the others.
9. **18.13 Share skills owner:** the 2792 mount table assigns it to WS-8, but 2786 does not claim it. This spec builds it (C4) unless the coordinator reassigns it.
10. **Credentials vault breadth:** 29.1 shows GitHub app, Stripe key, Postgres and Slack app credentials. This spec lists integration, connector and task-source credentials (metadata) and audits their use; it does not add agent-side proxy injection beyond the existing integration proxy. Confirm.
10b. **Mobile design:** M11 (3210:190633) is empty. Who designs it, and is mobile evidence for WS-11 blocked until then?
11. **FDE timing:** the Figma J10 header says "post-launch", but the decision log (2026-12-07, line 298) keeps FDE fleets in v1. Which wins? If post-launch, Stack D moves after the launch and E2E-10 leaves the launch gate.
12. **ENG-623 stack (#3900–#3903, #3936):** WS-16 (2793) expects WS-11 to deliver `fleetPermissions(role)`, the fleet audit and VM metric samples, and D4 reuses #3901. Should WS-11 shepherd that existing stack to merge unchanged, or does it stay with its author?
13. **Software factory frames** 26.1–26.3, 27.1–27.2 and 6.10, and the `factory.*` client namespace (2773), are pointed at WS-11 by 2782, 2784 and 2773 but claimed by no spec. Assign them to WS-4, to WS-11 as a new stack, or defer?
14. **Team sidebar registry:** 2790 expects WS-3 to own a "Team sidebar group registry"; this spec puts the slot inside WS-11's Team pane. Confirm one owner.
15. **Creator-hosted "people":** for a creator-hosted app, "Add people" adds to the Matrix.page allowlist (2691), not to the live share, because Principle VII forbids per-person live-share invitations. Is that acceptable in one dialog, or should the people field be hidden for creator-hosted apps?


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Renamed (consumed):** `defineRoute` → `defineApiRoute`; `client.events.subscribe({ cursor })` → the S5 platform stream `client.subscribe(name, { after })` (added to WS-2 A4); clients read flags through `client.flags.get`; a disabled gate answers 503 (WS-2 F1), not 404.
- **Path:** SDK namespaces move to `packages/client/src/{team,org-apps,fleet}/**`; WS-2 owns top-level `packages/client/src/*.ts`.
- **Coordinator answers:** Q5 A1–A3 and B1–B2 move to Wave 2; Q7 WS-11 builds `billing.quoteComputers`, `billing.organizationAccount`, `billing.setOrganizationPayer` and `usage.orgRoi` with WS-15 review; Q9 WS-11 builds Settings › Share skills (C4); Q10 vault scope (list and audit only) is recorded, final approval in open question 54; Q12 WS-11 shepherds the ENG-623 stack unchanged; Q14 `TeamSidebarGroupSlot` is the Team sidebar registry. `matrix secrets` is generated from the vault operations.
- **Added:** `orgOwnership.blockingOrgs(actorId)` lands in A1 (WS-15 C4 uses an interim check until then). `sharing.sharedWithMe` and `sharing.openDialog` land in B1 for WS-10 (open question 31, accepted).
- **Moved to Hamed:** Q1 Principle VII, Q2 org host billing, Q3 FDE chat access, Q4 connectors, Q6 Teleport take control, Q11 FDE timing, Q13 factory frames, Q15 Add people, Q10b mobile frames.
