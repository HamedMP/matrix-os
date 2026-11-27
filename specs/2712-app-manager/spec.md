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
   - Opens by you: count and last opened.
   - Opens by others: a per-person table with name, count and last opened, newest first. It is shown only for shared apps, only to the owner, and capped at 100 people per app.
   - Actions: Share… (the existing share panel), Stop sharing, Hide/Show, Archive/Restore, Uninstall desktop app (Electron, when installed on this device), and Delete… (confirm by typing the app name).
3. Archive explains what it does: "Stops sharing with N people and removes desktop copies on this device. Your files and data are kept." Restore brings the app back to Active, but does not re-share it.
4. Empty states follow the UX guide: an icon, a headline, a description and a call to action.

## Data and Privacy

- **Owner opens** live in a new table in the owner's gateway Postgres, `app_open_stats(app_slug, actor_kind = 'owner', open_count, first_opened_at, last_opened_at)`. Each open is one `INSERT … ON CONFLICT DO UPDATE SET open_count = open_count + 1`. An open is recorded when the app is launched: the gateway session or session-token route and the web AppViewer path.
- **Member opens** live in a new platform table, `collaboration_app_open_stats(scope_id, actor_id, open_count, first_opened_at, last_opened_at)`. It is updated in the same transaction as the existing shared-app launch insert. Unlike `collaboration_app_launches`, it is kept after a launch expires. It is removed when the share is removed (see Retention).
- **Visibility**: only the app owner can read per-member stats, through the gateway, which proxies to the platform with the existing platform-internal credentials. Members never see each other's stats.
- **Disclosure**: the shared-app view tells members "The owner can see when you open this app."
- **Retention**: when sharing stops or a member leaves, that scope's member stats are deleted. Restore never brings them back. Owner stats are deleted with the app.
- Counts are not analytics. PostHog events stay as they are.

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

1. Gateway: `app_catalog_state`, `app_open_stats`, open recording, and the list/hide/archive/restore/delete routes.
2. Platform: `collaboration_app_open_stats`, recorded in the launch transaction; retention; owner read route.
3. Shared client and `packages/ui` Apps settings feature, with tests.
4. Wire into Web Desktop, Web Canvas and Electron Desktop Settings, plus the Electron "Uninstall desktop app" action (needs ENG-603).
5. Member disclosure copy and docs.

## Acceptance Checks

1. Opening an app 3 times shows "3 opens" for the owner on all three surfaces.
2. A member opening a shared app twice appears in the owner's per-person table with count 2. The member can't read the table.
3. Hide removes the app from the launcher and dock but keeps it under Hidden; Show restores it.
4. Archive stops all shares (the members' directory no longer lists the app) and uninstalls the desktop copy on this device. Restore returns it to Active, unshared.
5. Delete is refused for an app that isn't archived. After delete, its files, schema and stats are gone.

## Open Questions

1. Should a member's opens count before they accept an org invitation (via preview launches)? Proposed: no, only launches by accepted members.
2. Should Matrix.page viewers (public or link access) count as "others"? Proposed: no, they appear as a separate anonymous view count, if added later.
