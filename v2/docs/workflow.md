# How we build 2.0

## Gates

Hamed approves three things; agents verify everything else.

1. **Design**: the Figma frame for a screen (page "Matrix 2.0").
2. **Contract**: the `@mos/contracts` types and `MatrixClient` methods a screen needs, before any engine work.
3. **Merge**: every PR to `main`. Agents never merge.

## The loop for one screen

1. Figma frame approved.
2. A worker builds it in `apps/web` on the simulated world: every click, key, empty, loading and error
   state. Fine details (timing, easing, radius, density) are tuned with the dev token tuner, then the
   chosen values go back into `DESIGN.md`.
3. An evaluator agent with clean context (brief + diff only) runs the app in web and Electron on the
   fixtures, compares with the Figma screenshot and reports pass/fail per acceptance check.
4. Hamed reviews in the browser and Electron. Fixes loop back to step 2.
5. The contract is written and frozen; the engine work starts.

## Briefs

Every task brief has the same parts. A worker that cannot meet one says so instead of guessing.

- **Goal**: one sentence, user-visible.
- **Owned files**: a list or globs. The worker touches nothing else; one writer per file.
- **Non-goals**: what not to build.
- **Inputs**: Figma node, contract types, fixture data.
- **Done when**: the exact commands to run and the screenshots to attach (web light/dark, Electron).
- **Size**: one PR, about 400 changed lines at most, finished in one session.
- **Report**: a result file with changes, checks and their output, screenshots, and what is not done.

## Trunk

- Every task is a PR off `main` and merges within about a day. No integration branches.
- Unfinished screens stay unreachable (no route, no menu entry), never half-wired.
- Stubs, `TODO`s and fake success are refused by review and by the checks.

## Feedback into the harness

Every repeated agent mistake becomes, in this order of preference: a lint rule or validator check with a
message that names the fix, a test, or one line in the nearest `AGENTS.md`. Keep `AGENTS.md` files short;
delete lines a newer model no longer needs.
