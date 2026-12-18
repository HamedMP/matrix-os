# Live Control (ENG-799): handoff

Written 2026-12-18. You are continuing a feature that is fully pushed. Nothing you need is on a laptop: every branch below is on GitHub at the head shown.

## What it is

Live Control lets the owner talk to (or type to) one realtime model that operates their Matrix computer: the Matrix Browser, Matrix app windows, and one app on their Mac from Electron Desktop. The model acts only through four tools (`act`, `look`, `draw`, `say`). Every command is parsed, matched against a fresh reading of the screen, checked by safety rules, and risky ones wait for the owner's approval.

- Ticket: https://linear.app/matrix-os/issue/ENG-799
- Spec (the source of truth, read it first): `specs/2798-live-control/spec.md`
- Repo rules: `CLAUDE.md` at the repo root. Re-read it; it overrides defaults.

## The stack

GitHub native stack #4349 (https://github.com/HamedMP/matrix-os/pull/4349), base `main`, 7 layers, bottom to top. Use `gh stack` only; never `gh pr merge` on a layer.

| PR | Branch | Head | What | State |
| --- | --- | --- | --- | --- |
| #4345 | `claude/determined-shamir-07ad1b` | `d7321be` | Spec | Ready, needs human approval |
| #4346 | `feat/live-control-hands` | `566d335` | Contracts, command grammar, safety rules | Ready, needs human approval |
| #4347 | `feat/live-control-browser` | `8666d20` | Browser: keyboard input, capture, control state | Ready, needs human approval |
| #4348 | `feat/live-control-session` | `91f9abf` | Live session, Browser screen, gateway routes | Ready, needs human approval |
| #4358 | `feat/live-control-client` | `18480f5` | Bar and settings in web shell and Electron Desktop | Draft |
| #4359 | `feat/live-control-mac` | `fa9a46b` | Drive a Mac app from Electron Desktop; own Gemini key option | Draft, label `preview-bundle` |
| #4387 | `feat/live-control-desktop` | `a66fc08` | Matrix apps, Browser tabs, failed-load and owner-handoff recovery | Draft, label `preview-bundle` |

All seven are mergeable with no failing checks as of writing. Whole stack against `main`: 94 files, about 7,200 additions; each layer is under the 50-file / 3,000-line limit.

## Where the code lives

- `packages/contracts/src/live-control.ts`: wire schemas and error codes.
- `packages/gateway/src/live-control/`: `session.ts` (the loop), `prompt.ts`, `command-lines.ts` (grammar), `browser-screen.ts`, `combined-screen.ts`, `client-screen.ts`, `model-connection.ts`, `screen.ts`.
- `packages/gateway/src/shared-browser/`: the Matrix Browser broker and driver (`tab_close` and control state were added here).
- `packages/ui/src/live-control/`: shared bar, state, `dom-screen.ts` (reads the client's own page).
- `shell/src/components/live-control/`, `desktop/src/main/live-control/`, `desktop/native/live-control-helper/main.swift`.
- Tests: `tests/gateway/live-control/`, plus Live Control files under `tests/ui`, `tests/desktop`, `tests/shell`.

## Verified

- Unit and integration suites: 487 files, 5,300 tests pass across Live Control, Matrix Browser, UI, shell and contracts (run at `bd130f0`; the 192 gateway Live Control tests rerun at `a66fc08`).
- `bun run typecheck` and `bun run check:patterns` clean; react-doctor clean on changed React files.
- A typed session on a Private Preview (build `bd130f0`): lists its capabilities; opens the Chat app; types a draft into Chat and holds Send for approval; a page that fails to load does not end the session; closes the tabs it opened; a page the Browser hands to the owner is announced once and the next address opens in a new tab.
- The same flows against a real Chrome locally.

## Not verified

- Voice (only typed input was tested).
- Electron Desktop, end to end. The Mac helper lists apps and reports missing permission; reading and acting on a real app needs a person to grant Accessibility.
- Approving a Send in Chat (the preview had no harness connected).
- The cookie-prompt rule (`a66fc08`) on a preview. The preview runs that build and a session works there, but no page showed a prompt the model could reach (Google's was already accepted; YouTube's page was handed to the owner). It held in one local run; it is model behaviour, not a unit test.
- One "connection lost" seen right after a preview update; not reproduced, cause not confirmed.

## What is left, in order

1. **Live evidence (blocks ready-for-review of #4358, #4359, #4387).** Screenshots and a short recording per affected surface: Web Canvas and Web Desktop for #4358/#4387, Electron Desktop for #4358/#4359. Attach with `scripts/pr-evidence upload <pr> <files...>`, then post once in Slack `#tech` and link it in each PR. Needs a signed-in browser and a Mac; if you cannot capture, say so and ask Nima.
2. **Human approval.** No layer may merge without an `APPROVED` review from a repository writer on the current head. Never self-approve. Greptile is advisory and currently out of credits; request it with `@greptileai please review` for a new head, note "no Greptile review" after 15 minutes, and move on.
3. **Mark the three drafts ready** only after evidence and after Nima's own test.
4. **Merge** with `gh stack merge 4349 --yes --squash`, never a loop, never `--delete-branch`.
5. **Follow-ups worth a ticket each** (not in this stack):
   - Pages that start a web worker (bot checks, many large web apps) are handed to the owner by the Browser, so Live Control can only leave them. Lifting that is a Browser decision.
   - No "Resume agent" button in the Live Control bar; the bar can cover the Browser's own button in a small window.
   - "Close all tabs" only closes tabs the Browser opened since the gateway started.
   - The desktop (app window) surface does not work on Electron Desktop: its apps are native views outside the renderer page.
   - The Mac helper is not compiled, signed or bundled in release builds; that needs a security review.
   - The platform's Gemini Live relay returns 401 for preview machines.
   - Review words ("yes", "go ahead") are English only.

## Reviewer attention

- `tab_close` is the first Browser action that closes a tab. It is refused for every harness except `live_control` and for any tab the Browser did not open.
- `LIVE_CONTROL_GEMINI_API_KEY` lets one computer call Gemini Live directly instead of through the platform relay.

## How it is switched on

All four must hold: gateway env `MATRIX_LIVE_CONTROL_ENABLED=true`; Chrome installed for the Matrix Browser; a Gemini Live connection (platform relay, or `LIVE_CONTROL_GEMINI_API_KEY` on the computer); PostHog client flag `live_control` (project 127225, flag id 419564, on for Nima's accounts only).

## Testing

- Node 24 is required for Vitest. `pnpm` installs, `bun` runs scripts, never `npm`.
- `pnpm exec vitest run tests/gateway/live-control` for the core; `bun run typecheck`; `bun run check:patterns`; `npx react-doctor@latest shell` when React files change.
- TDD: write the failing test first.
- A running Private Preview exists for #4387: `pv-4387-c550be48`, running build `a66fc08`, expires 2026-12-20. It is owner-only (Nima's sign-in), so you cannot open it. It was set up by hand (env flag, Chrome, the Gemini key entered by Nima). Ask Nima to destroy it with `matrix preview destroy 4387` when testing is done. Each push to #4359 or #4387 builds a new bundle through the `preview-bundle` label; installing it needs Nima's CLI (`matrix preview update 4387`) and about 12.6 GB free on the machine (each update leaves a rollback copy, so space has to be freed before every update).
- Do not add the paid `preview-vps` label without asking; the shared `pr-N` preview is not openable by Nima's account anyway.

## Rules that are easy to break

- Never type an API key, token or password anywhere. Nima enters keys.
- Never promote a preview bundle to a channel or point a preview at production secrets.
- Do not build on or reference the unmerged specs 2791 / 2717 or tickets ENG-770 / ENG-495; this feature was started from scratch on purpose.
- PRs carry only our implementation and its spec. Keep any study of other products out of commits, PR bodies and the spec.
- Commit and PR titles are Conventional Commits. PR bodies follow Summary / Tests / Process with collapsed Invariants and a surface matrix.
- Commit after each phase; push with `gh stack submit --auto`. Fixes to a lower layer need `gh stack rebase` for the layers above; never force-push a branch with an open review without saying so.
- Keep messages to Nima short: one clear closing message, a few lines or a small table.

## Notes branch (never merge it)

Branch `notes/live-control-research` sits on top of `feat/live-control-desktop` and holds one extra commit under `.local/`:

- `.local/HANDOFF-live-control.md`: this file.
- `.local/research/skydive-reverse-engineering.md`: the study this design started from. Background only.
- `.local/research/live-control-playground.mts` + `playground-client.tsx`: a small server that runs the real bar against a headed Chrome (needs a Mac or a desktop with Chrome, and `GEMINI_API_KEY`). `live-control-demo.mts` is the terminal version. `MORNING-TEST.md` says how to use them.

It is not part of stack #4349 and has no PR. Do not merge it, rebase the stack onto it, or copy its files into a stack branch: PRs carry only the implementation and its spec.
