# 2796: Schedules backend (cron runs, run history, App OS `schedules.*`)

Ticket: ENG-768 (WS-12, Studio v2). Requested by the Studio next app (`studio-next-gaps.md` items 6 and 7).

## Goal

A schedule made in Studio's New schedule dialog actually does something, and Studio can show what each run did.
Today a gateway cron job without a channel target fires and nothing happens.

## Behaviour

- **Agent runs.** When a cron job fires and has no channel target, the gateway runs its `message` as a prompt
  through the kernel dispatcher (the Matrix agent), as background work (`fundedRequestClass: "background"`).
  Jobs with a channel target (`target: {channel, chatId}`, set by the kernel's `manage_cron` tool) keep sending
  the text to that channel, unchanged.
- **Only jobs marked to run.** `POST /api/cron` and `schedules.create` save every job without a channel target with
  `runAs` (default `{agent, "Matrix", null}`); only such jobs start agent runs. Jobs stored before this change
  with neither a channel nor `runAs` (old Settings jobs, kernel `manage_cron` jobs without a channel) keep doing
  nothing when they fire, so a stored reminder text never turns into a paid agent prompt on its own (a one-second
  interval job would otherwise run the agent continuously). Studio shows such a job's last run as
  "Fired, no run details". Conservative choice; flip `isAgentCronJob` to change it.
- **One conversation per job.** A run resumes the kernel session of the job's previous run, so its runs read as
  one conversation. After 25 runs in one session the next run starts a fresh session, which bounds context growth.
- **Run history** lives in owner Postgres (`cron_job_runs`). Each run records `runId`, `jobId`, `startedAt`,
  `durationMs` (null while running), `status` (running, succeeded, failed, skipped), a one-line `summary`, and
  the kernel session it used. `exitCode` is always null; `chatId` is null (kernel sessions are not canonical chats).
- **Summary.** Success: the first line of the agent's reply, at most 200 characters, else "Done". Failure: a fixed
  phrase per code (`timeout`, `interrupted`, `refused`, `busy`, `failed`); no provider or error text.
- **Overlap.** A job has at most one running run. A scheduled fire while one runs is recorded as `skipped`;
  `POST /api/cron/:id/run` answers 409.
- **Notify.** Jobs carry `notify` (default true for new jobs; absent on stored jobs reads as true). When an agent
  run fails and `notify` is on, the gateway sends a short notice through the push channel (the computer owner's
  phones), the same path scheduled push messages use.
- **Display target.** New jobs may carry `runAs: {kind: agent|rabbit|shell, label, project|null}` for Studio's
  Project/Agent fields. It is display metadata: every run uses the Matrix agent today. `target` stays the
  channel target.

## Interfaces

- `GET /api/cron` (unchanged array). Each job may now also carry `notify`, `runAs` and `lastRun` (latest run).
- `GET /api/cron/:id/runs` -> `{ runs: CronRun[] }`, newest first, at most 100.
- `POST /api/cron/:id/run` -> 202 `{ run: CronRun }`; 404 unknown job; 409 already running; 503 no history store.
- `PATCH /api/cron/:id` accepts `{ paused?, notify? }` (at least one).
- `CronRun` = contract `ScheduleRunSchema` without `scheduleName` and `computer`.
- App OS domain `schedules` (part B), served by the computer's gateway, gated by `studio_v2_agents`:
  - `schedules.list {}` -> `{ items: Schedule[] }` (routines, archived hidden, then cron jobs; at most 100).
  - `schedules.runs { scheduleId?, cursor? }` -> `{ items: ScheduleRun[], nextCursor }`, newest first, 50 a page;
    `cursor` is the previous page's last `startedAt` (runs that started before it).
  - `schedules.create CreateSchedule` -> `Schedule` (cron job on this computer; event triggers and other
    computers answer `invalid_request`).
  - `schedules.pause|resume { scheduleId, baseRevision }` -> `Schedule`. Routines check the revision
    (stale -> `conflict`); cron jobs have revision 1 and a passed one-time job -> `conflict`.
  - `schedules.delete { scheduleId }` -> `{ deleted: true }`; routines -> `invalid_request` (archived via review).
  - `schedules.run { scheduleId }` -> `ScheduleRun`; running -> `conflict`; too many -> `busy`; routines and
    reminders -> `invalid_request`.
  - Scopes: `schedules.read` (ordinary; apps, views, tokens) and `schedules.write` (risky; tokens and the owner).

## Security

- Every route sits behind the gateway's auth middleware and resolves a request principal first
  (`requireRequestPrincipal`); principal errors map through `mapRequestPrincipalError`.
- Cron jobs live in the computer's `cron.json`, so they belong to the computer owner. Run rows carry
  `owner_id` = the runtime owner (`MATRIX_USER_ID`, else `MATRIX_CLERK_USER_ID`); every query filters on it.
- Ids are validated with `CronJobIdSchema` at the route; bodies with strict Zod 4 schemas; `bodyLimit` on every
  mutating route. Error bodies are generic `{ error }` strings; no Zod issues, SQL or provider text.
- The prompt is the owner's own text, so it is not wrapped as external channel content.

## Failure modes

- Dispatch rejects (queue full, admission fence) -> run `failed` (`busy`/`failed`).
- Run exceeds 20 minutes -> aborted, `failed` (`timeout`).
- Kernel refuses -> `failed` (`refused`).
- Gateway stops mid-run -> on the next start every `running` row of this owner becomes `failed` (`interrupted`).
- No owner database -> scheduled runs still execute; history routes answer 503; overlap is still guarded in memory.
- Run-history write fails -> logged; the run itself is not retried.

## Resource limits

- At most 100 runs kept per job and 2000 per owner; both pruned in the same transaction as each insert.
- At most 4 agent runs at once; further fires are recorded `skipped`.
- Deleting a job through the route deletes its run history. Jobs removed elsewhere keep their (bounded) history.
- In-memory state: one entry per running run (cap 4), cleared when the run settles.

## Deferred

- Linking a run to a canonical chat (`chat_…`) so "Open" opens it; runs record the kernel session meanwhile.
- Running a job as a chosen harness, Rabbit or shell command (`runAs` is display-only).
- "Run once now" for an unsaved draft (`runOnce`).
