# 2797 Task sources: Studio Tasks from Linear, GitHub and project boards

Ticket: ENG-768 (Studio v2 WS-12). Figma 3e.5 "Tasks · assigned to you". Request: studio-next gaps item 8.

## Goal

Studio's Tasks page lists, in one place, what is assigned to the owner: open project-board tasks (spec 2699)
plus open issues assigned to them in their connected Linear and GitHub accounts, with one chip per source.

## Surfaces

Web Canvas, Web Desktop and Electron Desktop render the shared `TasksPage` from `@matrix-os/ui`; all three use
the same `createLiveTaskClient` over `createStudioTaskGateway(request)`. Mobile has no Tasks page.

## Behaviour

- Two typed read actions in the integrations registry:
  - `linear.list_assigned_issues { first?: 1..50 = 50, after?: cursor }`: `viewer.assignedIssues` whose state type
    is not `completed` or `canceled`, newest update first, with `pageInfo`.
  - `github.list_assigned_issues { page?: 1..100 = 1, per_page?: 1..50 = 50 }`: `GET /issues?filter=assigned&state=open&sort=updated`.
    The feed includes pull requests; readers drop items with `pull_request`.
- Two gateway App OS operations (public API domain `tasks`, scope `tasks.read`):
  - `tasks.sources.list {}` -> `{ items: TaskSource[] }` (max 20): `linear-<TEAMKEY>` "Linear · KEY",
    `github-<owner>-<repo>` "GitHub · repo", `board-<slug>` "Board · project", in list order.
  - `tasks.assigned.list { source?, cursor? }` -> `{ items: Task[] (max 50), nextCursor }`: board tasks first,
    then Linear, then GitHub; at most 200 rows in all. `cursor` is the next row offset.
- Rows: Linear `id linear:<KEY-n>`, key the identifier, project the Linear project (else team name), state the
  workflow state name, `url`. GitHub `id github:<owner>:<repo>#<n>`, key `#n`, project the repo, state "Open",
  `url`. External rows have `agent: null`. Board rows keep the board's agent status and carry `projectSlug`;
  a board task linked to a Linear issue keeps the Linear key and chip, and the Linear row for it is dropped.
- Start agent works on board tasks only (it needs a board task and its project). Rows with `url` show
  "View issue" (new tab, `noopener noreferrer`) instead. Starting work on a bare Linear/GitHub issue is deferred.

## Auth

- Owner only: the principal must be this computer's runtime owner, the caller the owner (not an app or view),
  and not an access token (`grantableTo: []`). Gated on `studio_v2_api`.
- Integrations are the owner's own connected accounts. On customer machines the gateway calls the platform's
  internal `/read-call` route with the machine token and a signed owner delegation (same transport as bots and
  data imports); Pipedream credentials stay on the platform. Only typed actions run; raw Linear GraphQL stays refused.

## Input validation

- Action params: Zod strict schemas plus registry param bounds; no caller URL, filter, query text or extra keys.
- Operation input: `AssignedTasksQuerySchema` (strict; `source` id regex, `cursor` 1..999 digits).
- Provider replies are parsed with bounded Zod schemas; rows that do not fit the Task contract are skipped.

## Failure modes

- One source failing (provider error, revoked account, timeout, unreadable board) is logged with an allowlisted
  code (`[tasks] source unavailable {source, code}`) and the other sources are returned.
- Every attempted source failing answers `unavailable`; nothing connected and no boards answers an empty list.
- Provider or filesystem text never reaches a reply or a log line.
- All reads share a 15 s deadline; the client waits 20 s.

## Limits and resources

- One page (50) per connected account, at most 3 accounts per service, at most 20 boards.
- Linear and GitHub rows are cached per owner for 30 s (max 8 owners, oldest evicted), so paging and the chip
  list reuse one provider read; a read where a source failed is not cached. Board rows are read fresh.
- A cursor is an offset into a list that may change between pages (rows can shift); acceptable for a 200-row cap.

## Rollout

Gateway host bundle (operations, board reader) and the platform (it executes integration actions from the
gateway registry it bundles) both need a deploy before the actions work on customer machines.
