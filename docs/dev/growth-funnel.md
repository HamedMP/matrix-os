# Growth funnel (Studio v2 WS-16)

The launch funnel and the WS-16 SLO dashboard in PostHog, and what each number means (spec `specs/2793-launch-growth`, J15).

## Provisioning

```bash
POSTHOG_PERSONAL_API_KEY=phx_... POSTHOG_PROJECT_ID=12345 bun run observability:posthog-funnel
```

Idempotent: dashboards and insights are found by exact name first, so a second run creates nothing. Every request has a 10 s timeout, and failures report the HTTP status only. Hamed runs it; agents do not hold the personal key.

## Dashboards

**Matrix launch funnel**
- *Launch funnel by source* and *by plan*: seven steps within 30 days.
  1. `matrix_marketing_landing_viewed`
  2. `lifecycle_signup_attributed` (WS-15)
  3. `free_runtime_ready` (computer ready)
  4. `matrix_agent_started`
  5. `matrix_agent_task_completed`
  6. `matrix_week2_return`
  7. `matrix_billing_checkout_completed` (paid)
  Source is the person's first-touch `$initial_utm_source`; plan is the `plan` person property (Free, Starter $20, Builder $100; there is no Max plan, and 64 GB is a waitlist, not a plan).
- *Activation rate*: sign-up → `matrix_activated` within 14 days.
- *Time to first task*: median and p90 of `duration_seconds` on `matrix_activated`.
- *Week-2 return*: people with an active day 8 to 14 days after sign-up.

**WS-16 growth** (SLOs, spec 2793 §16): milestone reports by kind, waitlist joins/invites/claims/expiries, run shares published and viewed, daily-limit reached and the action taken, growth errors.

## Definitions

- **Task completed**: a terminal or Chat turn with a user prompt, at least 15 s of observed work (or a completed tool call), ending done or idle, not interrupted. Errors, blocks, zero-length and unobserved turns never count.
- **Activated**: the owner's first completed task, decided once by the platform (`growth_owner_milestones`).
- **Internal people** (`matrix_internal = true`) are excluded from every insight.
- Event properties are ids, enums and counts only: never prompts, file names, emails, names or repository names.
