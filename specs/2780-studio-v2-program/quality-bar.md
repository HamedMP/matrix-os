# Studio v2 program: quality bar (Hamed, 2026-12-07: "Linear-level quality, fast and reliable")

Principles, applied to every workstream spec, plan and PR.

## 1. Ship thin vertical slices, fast
- Each PR is a working slice: contract → gateway → SDK → UI → tests. Never a layer that does nothing on its own.
- Everything lands on main behind `studio_v2` plus a per-workstream flag. The dev build is main with the flags on.
- There is no long-lived integration branch.
- Native stacks of at most 6 layers. Each PR stays within 50 files and 3,000 additions.
- Contracts first: Zod contracts plus generated OpenAPI. Renderers talk only to `@matrix-os/client`, enforced by a lint rule.

## 2. Performance budgets, measured in CI
- Input-to-paint under 50 ms.
- Terminal keystroke echo no slower than network RTT + 5 ms.
- View, tab and computer switch under 100 ms (warm).
- Electron cold start to an interactive Studio under 1.5 s.
- 60 fps scrolling with 10k-row sidebars, which means virtualised lists.
- No layout shift on transient UI.
- Every list and stream is bounded and paginated. No unbounded Maps or Sets (repo rule).
- A perf test per budget runs in CI; a regression fails the PR.

## 3. Reliability
- Optimistic UI with server reconciliation. Never drop a user edit, and clear local state only after the server confirms.
- Reconnect and offline are designed states, not errors. Every realtime stream resumes from a cursor.
- Every screen implements the loading, empty, error and offline states from Figma.
- Migrations follow expand → migrate → contract and stay backward compatible with the previous host bundle.
- Every feature has a kill switch, and rollback is a flag flip.

## 4. Zero-bug policy for the program
- A bug found in the dev build is fixed within 2 days (high) or 7 days (low), or marked won't-fix with a reason.
- A workstream with an open high bug takes no new feature layers until it's fixed.
- A "quality week" after each wave: polish, perf, bugs only.

## 5. Craft and design fidelity
- Each UI PR names the Figma frames it implements (node ids) and includes a side-by-side screenshot comparison, checked by an agent and then by a human.
- Use only `packages/ui` components and `@matrix-os/brand` tokens, with no one-off styles. A component missing from code gets built in `packages/ui` first.
- Keyboard-first: every action is in ⌘K and has a shortcut, and focus order and focus rings follow the design.
- Accessibility: contrast, reduced motion, and screen-reader labels.
- Motion follows the Figma motion notes. Animations are interruptible and never block input.

## 6. Verification
- TDD per repo rules, following `docs/dev/testing-effectiveness.md`. Tests exercise real boundaries.
- Journey e2e tests: one per lifecycle step (section 77) and per core journey, run on Web Desktop and Electron (Playwright).
- Dogfood: Hamed and the team run the dev build daily. Each wave ends with a recorded walkthrough of every journey on Electron and Web.
- Observability: PostHog events and error tracking per feature, plus an SLO dashboard per workstream.

## 7. Review gates (repo rules)
- Greptile 5/5 on the current head.
- check:patterns clean.
- react-doctor for React changes.
- Production shell build passes.
- Live evidence per surface.
- No agent self-approval; human approval for High/Critical risk.
- Public docs (constitution, documentation-driven development): every workstream plan names its own separate `FinnaAI/matrix-os-site` PR under `content/docs/`, with an owner and a completion check. It merges before that workstream's flag passes internal rollout. ENG-702 (website) does not replace it.

## 8. Feel and correctness: named principles, each with a concrete rule
- **Perceived latency:** respond within 1 frame, always. Show skeletons only after 150 ms, never flash them. Prefetch on hover/focus (the next tab, the session under the pointer). Warm-attach the terminal of the most likely next session.
- **Optimistic UI:** rename, pin, archive, approve, send and move all apply instantly and reconcile with the server's revision. On conflict, keep the user's version visible and offer a resolution. Never silently revert.
- **Coyote time (grace windows):**
  - Wait about 800 ms of lost heartbeat before showing "reconnecting", and about 5 s before "offline", so a blip never flashes red.
  - Closing a tab, archiving or deleting gets a 5 s undo.
  - Hover-intent menus tolerate a brief overshoot.
  - Drag targets accept a drop slightly outside their edge.
- **Hitstop and impact frames (used sparingly, only on moments that matter):**
  - A short 60–80 ms settle before the transition on: approving an agent action, hatching a rabbit, picking a race winner, merging or shipping.
  - One accent frame (a pulse or glow) on the item that changed.
  - Never on routine actions. Always skipped under reduced motion.
- **Graceful degradation, as designed states:**
  - An app missing an integration runs in limited mode.
  - An offline computer shows dimmed sessions with Reconnect.
  - Web streams the browser where Electron routes it.
  - herdr-core falls back to Zellij.
  - No AI credit means the user's own key, or a clear prompt.
  - A partial failure never blanks the whole screen.
- **Progressive disclosure:** clean defaults, with details one click away. Rabbits show traits, and the model and prompt live behind "Advanced". Settings pages show the common options first.
- **Information scent:**
  - Every link, row and button shows where it leads and what's inside: counts, status, computer, last activity, breadcrumbs.
  - Search results show snippets and their source.
  - A label never hides that the target is empty.
- **Liveness, in two senses:**
  - UI: status dots are always true and fresh. Each one carries a timestamp, and stale data is marked as stale.
  - System: every run, approval and spawn eventually makes progress or surfaces "Needs you" / "failed". A watchdog turns a silent stall into a visible state. Nothing waits forever, and every wait has a timeout and an owner.
- **Deadlock freedom:**
  - Agents waiting on agents (parent ↔ child spawns, approvals, shared locks) are tracked as a wait graph. A cycle is detected and shown to the user, never left hanging.
  - Gateway locks use a fixed order, and no network call happens inside a transaction or lock (repo rule).
- **Linearizability:**
  - Session, run and approval state machines have a single writer with revision-checked writes (`WHERE revision = :base`).
  - All views (sidebar, tab, inbox, mobile) read one ordered event stream, so two surfaces can never show contradictory states. An approval is applied exactly once.
- **Vacuously true, the banned success:**
  - Never show success over an empty set: "All checks passed" with zero checks, "Tests green" when no tests ran, a race "winner" when no run finished, "Synced" with nothing to sync.
  - Empty means empty and gets its own state.
  - Required test lanes must assert at least one executed test (repo rule).

## 9. Formal verification (Hamed, 2026-12-08: "use formal verification wherever you can")
Model and check every protocol where concurrency or money can break correctness. Each model lives next to the code in `specs/<ws>/models/` and has a CI job that model-checks it. Implementations are tested against the model with model-based and property-based tests.

| Protocol | Owner | Method | Properties checked |
|---|---|---|---|
| Session/run/approval state machine | WS-4 | TLA+ (TLC) or Quint | approvals applied exactly once; linearizable state per run (single writer + revision); no lost update; liveness: every run reaches done/failed/needs-you |
| Spawn tree and wait graph | WS-4 | TLA+ | deadlock freedom (a wait cycle is detected within bound N); dies-with-parent lease safety; no orphan without an owner |
| herdr-core attach, DATA/CREDIT flow control, reconnect-from-cursor | WS-1 | TLA+ | no byte loss or duplication across reconnect; bounded buffers; credit never negative; resume converges |
| Event stream fan-out to every surface | WS-2/WS-3 | TLA+ | every surface observes the same order (linearizability of the per-computer stream); a cursor gap is detected, never silently skipped |
| Optimistic UI reconciliation | WS-3/WS-5 | Quint, plus fast-check model tests | a user edit is never dropped; a conflict always surfaces; convergence after reconnect |
| Billing lifecycle (free → asleep → wake → paid → cancel), credit ledger, referral | WS-15/WS-16 | TLA+ | no double charge; credit never negative beyond the hold; one referral grant per friend; sleep never deletes data |
| Matrix Store publish scrub pipeline | WS-8 | TLA+, plus property tests | no listing is published while any finding is unresolved; review gates cannot be skipped |
| Auth/scope matrix (tokens, apps, views, org roles) | WS-2/WS-11 | Alloy | no scope escalation; app/view never gets memory.write; admin tokens cannot mint tokens; org guest bounds |
| Messaging storage rule (Slack/WhatsApp/Telegram) | WS-13 | Alloy, plus a property test over the ingest path | only messages addressed to Matrix are persisted (the "zero non-mention rows" invariant) |

Also, everywhere:
- fast-check property tests for every reducer, parser and Zod schema round-trip.
- Exhaustive discriminated unions with a `never` check.
- Type-level state machines (no impossible states).
- An invariant check behind the debug flag in the dev build. This is the runtime counterpart of the models: it asserts the model's invariants on live state and reports violations to PostHog.

## 10. Copy: less text (Hamed, 2026-12-08)
Keep every screen minimal and scannable; put explanations on demand instead of on the canvas.

- **Titles:** 1–4 words. **Buttons:** 1–2 words, a verb. **Labels:** a noun, no sentence.
- **Supporting text:** at most one short line per section or card (≤ 8 words). Cut everything else, or move it behind an `(i)` icon tooltip, a hover card, "Learn more", or progressive disclosure (expand on click).
- **Empty states:** icon + headline + one line + one button.
- **Cut:** explanations of how the product works on the screen itself, repeated text, and marketing tone inside the app. Prefer numbers and status over sentences.
- **Keep (shortened, meaning intact):** legally or security-required copy (consent, what is stored, destructive confirmations) and error messages that say how to fix the problem.

