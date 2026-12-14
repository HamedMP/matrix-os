# Matrix 2.0

Matrix runs agents, terminals and chats on every computer you own, and lets you reach all of
them from one desktop, web and phone app. This folder is the 2.0 rebuild. It is its own pnpm
workspace. Everything outside `v2/` is the 1.x product: do not read it for conventions, do not
import from it, and do not copy code from it without a review note in the PR.

**Start here:** read `docs/status.md` (what is built, what is in progress, what is next) and
`docs/decisions/0003-engine-chat-and-positioning.md` before changing terminals, chat or computers.

## How we build

Outside-in, one screen at a time:

1. **Design**: the screen exists in the Figma file "Desktop app". Never reinvent a screen, icon or component
   that is already designed there: search the "Matrix 2.0" page, the Studio page (its "03 · Components"
   section is the base library) and the Studio info hierarchy page first, and build exactly that, with its
   icons and assets. No Figma, no screen.
2. **Prototype**: build it in `apps/web` on the simulated world (`@mos/client/simulated`). Every click,
   key, empty state and error state works on fake data. Hamed reviews it in the browser and in Electron.
3. **Contract**: once the screen is approved, its data needs become types in `@mos/contracts` and
   methods on `MatrixClient`. That contract is frozen for the screen.
4. **Engine**: only then does matrix-core (and later the gateway) implement the contract.

Never build backend for a screen that is not approved. Never leave a stub, `TODO` or fake success
in product code: if something is not built, the UI does not offer it.

## Layout

| Path                 | What it is                                                                        |
| -------------------- | --------------------------------------------------------------------------------- |
| `apps/web`           | The renderer: shell, screens, routing. Browser-safe; no Node or Electron imports. |
| `apps/desktop`       | Electron main + preload. Loads `apps/web`. Exposes `window.matrixDesktop` only.   |
| `packages/ui`        | Design-system components. Each has a `<name>.meta.ts`.                            |
| `packages/client`    | `MatrixClient` port, the simulated world, host detection.                         |
| `packages/contracts` | Zod schemas for every noun and id. The only shared vocabulary.                    |
| `scripts`            | Dev runner, design-system theme and validator, per-file check.                    |
| `docs`               | `architecture.md`, `workflow.md`, `decisions/`. Read the one for your area.       |

## Commands

```bash
pnpm install              # first, in a fresh worktree
pnpm dev                  # web on http://127.0.0.1:5310
pnpm dev:desktop          # web + Electron (blue dev icon)
pnpm check:file <paths>   # format, lint and design-system check for files you changed
pnpm typecheck            # all packages (TypeScript 7)
pnpm ds:theme             # regenerate the theme after editing DESIGN.md
```

Run checks on the files you changed. Leave the full `pnpm check` to CI unless asked.

## Design system

`DESIGN.md` is the source of truth for colour, type, spacing, radius and motion. Before UI work,
read it and the `.meta.ts` of every component you use.

- Use role tokens (`bg-chrome`, `text-muted-foreground`, `h-row`). No hex, no palette classes,
  no arbitrary values. Missing a token? Add it to `DESIGN.md`, run `pnpm ds:theme`, say why in the PR.
- Compose components from `@mos/ui`; do not restyle them. If a component cannot do what the design
  needs, change the component in `packages/ui` (and its meta), not the call site.
- Chat UI uses AI Elements, added to `packages/ui` when the chat screen is built.
- Motion follows `DESIGN.md`: keyboard actions are instant; animate only transform and opacity.
- Every list has an empty state; every async action has loading, error and retry states.
- Every agent shows its own harness icon (Claude Code, Codex, OpenCode, Pi, …) from the Figma components board,
  wherever it appears: sidebar tree, tabs, pane headers, chat headers, settings.
- One sidebar only. A place with its own navigation (Settings, Files, …) switches the left sidebar into its mode:
  the computer picker on top when the place differs per computer, its own sections below. Never add a second
  sidebar inside the workspace. Desktop-mode windows, which have no left sidebar, may keep an inner one.
- Every keyboard shortcut is listed in `apps/web/src/keyboard/catalog.ts`; `catalog.test.ts` fails on two shortcuts with the
  same keys. A shortcut that only works inside one surface (a terminal) sets `scope`, and `shadows` when it
  deliberately takes over a global one (⌘W closes a pane inside a terminal).
- The UX reference for the shell, sidebar, tabs, chips, pane headers and keyboard model is Hamed's prototype app
  (source in the private planning repo, `prototype/`). Port its behaviour and look; do not redesign them.
- Every option shows its keyboard shortcut: menu items, context-menu items, dialog buttons (Cancel `Esc`, a
  destructive confirm `⌘↵`, never plain `↵`), toolbar tooltips. An option without a shortcut gets one or is
  questioned. Popovers, menus and confirmations grow from the control that opened them (origin-aware).
- Destructive actions (delete a project, Space, file, computer, chat, terminal) always ask for confirmation in an
  AlertDialog that names the item and the consequence; the destructive button is the danger variant and never
  the default focus. Undo, where possible, comes in addition to confirmation, not instead of it.

## Code

- TypeScript strict. No `any`, no non-null assertions, no casts to silence the checker.
- No bare `catch {}`: catch, check the error type, handle the expected case and rethrow the rest.
- Everything is customizable (see `docs/decisions/0002-everything-customizable.md`): contract first, read
  through `MatrixClient`, undoable.
- No comments, except a short one for a constraint the code cannot show.
- React: derive in render, act in handlers; effects only to sync with something outside React.
- Renderer code never touches Node, Electron or the filesystem. Desktop features go through a typed
  method on the preload bridge, validated in main.
- Files stay under 300 lines. Split by responsibility before adding to a long file.
- Tests: write one only when a silent regression would be costly (contracts, parsers, security
  boundaries, the design-system checks). Prove UI work with screenshots of web and Electron.

## Working as one agent of many

- Your brief lists the files you own. Touch nothing else. Need a change elsewhere? Write it in your
  report.
- Never commit, push or merge unless your brief says so. Hamed merges.
- Report: what changed, checks run with results, screenshots, what is not done. No claims without proof.
- Kill only processes you started, by PID.
