# Feature Specification: Manage Matrix Apps in Settings

**Created**: 2026-11-27
**Status**: Draft, awaiting owner review
**Tracking**: [ENG-607](https://linear.app/matrix-os/issue/ENG-607/featapps-manage-matrix-apps-in-settings-opens-share-hide-archive) (related: ENG-603, install as a desktop app)
**Input**: "Settings to show all apps, when created, how many times they are opened (by the creator, and by others if shared), and options to share/unshare, uninstall, archive and hide."

## Goal

A **Settings > Apps** section lists every app the owner has. For each app it shows:

- when it was created;
- how often the owner opened it;
- for a shared app, who else opened it and how often;
- actions: share or unshare, hide or show, archive or restore, uninstall its desktop copy, and delete.

## Owner Decisions (2026-11-27)

1. Separate ticket and stack from ENG-603. ENG-603 ships first.
2. Opens by others are shown **per person**: each member's name, open count and last-opened time.
3. **Hide** removes the app from the launcher and dock only; it stays in Settings and can be shown again. **Archive** also stops every share, uninstalls desktop copies (ENG-603) and moves the app to an Archived list it can be restored from. **Delete** is a separate, confirmed action that also cleans up the app's data.
4. **Only the owner** sees an app's activity. Members and viewers never see each other's activity.
5. Activity works **like a small built-in PostHog for each app**. The owner sees how many times the app was opened or viewed over time, wherever it was shared:
   - by themselves;
   - by organization members;
   - by email-invited Matrix.page viewers;
   - by anonymous Matrix.page visitors (public or private-link).
6. Only people who can open the app are counted: accepted organization members and authorized viewers. Uninvited people can't reach a shared app, so they never appear.

## What Exists Today (main @ a6361c2)

| Capability | State | Where |
| --- | --- | --- |
| Share with one organization; stop sharing | Exists | `packages/gateway/src/collaboration/collaborative-app-share-service.ts`; UI `packages/ui/src/share/OrganizationTab.tsx` |
| Matrix.page links and email invitations | Exists, email gated off | `packages/platform/src/sites/management-routes.ts`; `packages/ui/src/share/PrivateTab.tsx` |
| Durable open counts | Missing | Only PostHog `matrix_shell_app_opened` (web shell); `collaboration_app_launches` rows are deleted at expiry |
| Created time in the app list | Missing | `GET /api/apps` (`packages/gateway/src/apps.ts`) has none |
| Hide | Manifest flag only | `hidden` in `manifest-schema.ts`, with no API or UI |
| Archive | Missing | n/a |
| Delete | API only, incomplete | `DELETE /api/apps/:slug` removes files but leaves the Postgres schema and `_apps` row; no UI calls it |
| Settings section listing apps | Missing | Web `shell/src/components/Settings.tsx`; Electron `features/settings/SettingsView.tsx` |

## Surfaces

| Surface | Scope |
| --- | --- |
| Web Desktop, Web Canvas, Electron Desktop | Full, using one shared `packages/ui` feature component and one shared client. Electron Desktop is the visual reference. |
| Electron Desktop only | "Uninstall desktop app" per device (ENG-603 install records) |
| Web Mobile, Native Mobile | N/A in v1. Read-only list later. |

## User Journey

1. Settings > Apps shows tabs **Active**, **Hidden** and **Archived**. Each row shows the icon, name, created date, the owner's opens and last-opened time, and a "Shared" badge with the member count.
2. Opening a row shows a detail panel:
   - **Activity**: a chart of opens and views per day (7, 30 or 90 days), split by source (You, Organization, Invited viewers, Public visitors), with totals and unique people or visitors for the range.
   - **People**: a table of named viewers (organization members and email-invited viewers) with name, source, count and last opened, newest first. Capped at 100 rows per page.
   - **Public visitors**: views, unique visitors and the top 10 referring sites, with no identities.
   - The panel is shown only to the owner.
   - Actions: Share… (the existing share panel), Stop sharing, Hide/Show, Archive/Restore, Uninstall desktop app (Electron, when installed on this device), and Delete… (confirm by typing the app name).
3. Archive explains what it does: "Stops sharing with N people and removes desktop copies on this device. Your files and data are kept." Restore brings the app back to Active, but does not re-share it.
4. Empty states follow the UX guide: an icon, a headline, a description and a call to action.

## Data and Privacy

The data stays in owner-controlled Postgres as daily aggregates, never raw event logs, and is not sent to PostHog. Our product PostHog events stay as they are.

- **Owner opens** go in the owner's gateway Postgres, in `app_activity_daily(app_slug, day, source = 'owner', opens)`. The gateway session and session-token routes record them with one upsert per open: `ON CONFLICT … DO UPDATE SET opens = opens + 1`.
- **Shared activity** is recorded in the platform Postgres, where those requests already arrive:
  - **Organization member opens** go in `app_share_activity_daily(owner_id, app_ref, day, source = 'org', opens)` and `app_share_viewer_stats(owner_id, app_ref, source, viewer_id, opens, first_at, last_at)`. Both are upserted in the same transaction as the existing shared-app launch insert (`collaboration_app_launches`). They are kept after the launch row expires.
  - **Matrix.page views** are recorded at the existing `MATRIX_PAGE_VIEWED` points in `packages/platform/src/sites/public-routes.ts`, only for successful page renders (not sign-in gates):
    - email-invited viewers are recorded with `source = 'invited'` and their grant identity in `app_share_viewer_stats`;
    - public and private-link visitors are recorded with `source = 'public'` in the daily table only.
  - **Unique public visitors** come from a hash of the visitor: SHA-256 of a per-day random salt, the site id, the client IP and the user agent. Only the hash is kept, in `app_share_unique_daily(owner_id, app_ref, day, source, visitor_hash)`, with a cap of 10,000 rows per app per day; above that the unique count is shown as "10,000+". Salts are deleted after the day ends, so the hashes can't be linked across days or reversed.
- **Referrers** (public and private-link Matrix.page views only): the `Referer` header is reduced to its lower-cased host. Paths, queries, fragments and non-http(s) schemes are dropped, the host is capped at 253 characters, and missing or same-site referrers count as "Direct". Hosts are stored in `app_share_referrer_daily(owner_id, app_ref, day, referrer_host, views)`, capped at 200 hosts per app per day, with the rest counted under "Other". The activity panel shows the top 10 for the selected range.
- **Visibility**: only the app owner can read activity, through gateway routes that proxy to the platform with the existing platform-internal credentials, scoped to that owner's apps.
- **Disclosure**: the shared-app view and the Matrix.page footer say "The owner can see views of this app."
- **Retention**:
  - Daily aggregates are kept for 400 days.
  - Per-person rows are deleted when that person's access ends (they leave the org scope, the share stops, or their invitation is revoked). Restore never brings them back.
  - Everything is deleted with the app.
- **Bot filtering**: public views from requests whose user agent matches a known-bot list are not counted.

## Created Time

The first time the gateway sees an app, it records `first_seen_at` in a new owner table `app_catalog_state(app_slug, first_seen_at, hidden, archived_at)`, using `ON CONFLICT DO NOTHING`. Apps that already exist are backfilled with the earliest of the manifest file's birthtime and `_apps.created_at`. The UI labels the date "Added".

## Hide, Archive, Delete

- **State**: hide and archive state live in `app_catalog_state`, not in the manifest. `GET /api/apps` skips hidden and archived apps by default; `?include=hidden,archived` is for Settings only. A manifest `hidden: true` still hides an app.
- **Archive** runs in this order:
  1. Mark the app archived (one transaction).
  2. Stop each active share through the existing share service.
  3. Notify Electron clients to uninstall their desktop copies.

  If step 2 or 3 fails for some share or device, the app stays archived, the leftover items show as "Still shared with …", and a Retry action is offered. Shares are never silently left active.
- **Delete** requires the app to be archived first. It then removes the files as `deleteApp` does today, and also drops the app's Postgres schema, its `_apps` row and its stats.

## Security Architecture

- Owner-only routes under `/api/apps/manage/*` with request-principal helpers, `bodyLimit` on every mutating route (DELETE included), and Zod validation of every slug and param (`SAFE_SLUG`).
- Action endpoints use a discriminated union on `type`. Errors are typed and mapped to generic messages, with no provider, path or database details.

## Resource Management and Failure Modes

- Stats writes are single statements; a failure is logged and never blocks the app launch.
- Stats reads have a 10 s timeout through the platform proxy. If they fail, the panel shows "Member activity is unavailable" and the owner's own counts still show.
- Member lists are paginated and capped at 100.

## Layers (one native stack, about 5 PRs)

1. Gateway: `app_catalog_state`, `app_activity_daily`, owner open recording, and the list/hide/archive/restore/delete routes.
2. Platform: the activity tables; recording in the shared-launch transaction and at the Matrix.page view points; unique-visitor hashing; retention and bot filtering; the owner read route (proxied through the gateway).
3. Shared client and `packages/ui` Apps settings feature, with tests.
4. Wire into Web Desktop, Web Canvas and Electron Desktop Settings, plus the Electron "Uninstall desktop app" action (needs ENG-603).
5. Member disclosure copy and docs.

## Acceptance Checks

1. Opening an app 3 times shows "3 opens" for the owner on all three surfaces.
2. A member opening a shared app twice appears in the owner's People table with source Organization and count 2. The member can't read any activity.
3. Viewing a public Matrix.page 3 times from one browser in a day adds 3 views and 1 unique visitor under Public visitors. A known bot user agent adds nothing. A sign-in gate render adds nothing.
4. An email-invited viewer's views appear by name under source Invited. After their invitation is revoked, their row is gone.
5. Hide removes the app from the launcher and dock but keeps it under Hidden; Show restores it.
6. Archive stops all shares (the members' directory no longer lists the app) and uninstalls the desktop copy on this device. Restore returns it to Active, unshared.
7. Delete is refused for an app that isn't archived. After delete, its files, schema and stats are gone.

## Resolved Questions (2026-11-27)

1. Uninvited people can't open a shared app, so only accepted members and authorized viewers are ever counted.
2. Matrix.page views count. They appear as named Invited viewers or anonymous Public visitors (decision 5).

3. Matrix.page referrers are included in v1, as host only and aggregated daily (see Data and Privacy).
