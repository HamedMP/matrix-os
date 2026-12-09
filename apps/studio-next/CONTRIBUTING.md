# Matrix Studio (studio-next): how to add to it

A fresh Electron front end built from the Studio Figma page (`USFVlYYFZ3WKJBAzFZSceC`, page `3026:2`).
It reuses the backend through `@matrix-os/client` and `@matrix-os/contracts`. It does not use `shell/`, `desktop/` or `packages/ui`.

## Layout

```
src/main/          Electron main: window, dev-door bearer, studio:// origin for packaged builds
src/preload/       window.studioHost (bearer, window controls)
src/shared/        code both sides use (dev sign-in)
src/renderer/src/
  shell/           the frame: titlebar, rail, tab bar, status bar, palette, notifications (shared, scaffold-owned)
  platform/        feature contract, registry, client, stores, theme, launch params (shared)
  ui/              small primitives: IconButton, Button, Kbd, InfoTip, Popover/Menu, StatusGlyph, ComputerMark
  styles/          tokens.css (generated) and index.css
  features/<id>/   one folder per feature (yours)
design/figma-tokens.json   Figma variables, Light and Dark
```

## The one rule: stay in your feature folder

Each feature lives in `src/renderer/src/features/<id>/` and default-exports a registration from `index.ts`:

```ts
import { defineFeature } from "@/platform/feature";
export default defineFeature({
  id: "terminals",                     // must equal the folder name
  rail: { label, icon, order },        // optional rail destination (Figma order: Studio 10, Agents 20, Team 30, Rabbits 40, Brain 50, Schedules 60, Apps 70, More 80; Settings bottom)
  sidebar: MySidebar,                  // sidebar body while your rail item is active
  home: MyHome,                        // main area while your rail item is active and no tab is open
  surfaces: { terminal: { icon, component, confirmClose? } },  // tab kinds you render
  commands: [{ id: "terminal.new", title, keys: "mod+t", run(ctx) {} }],
  sessions: { id, useRows },           // rows for the Studio "All computers" tree (computer -> project -> row)
  statusItems: [{ id, side, order, useItem }],
  rightPanels: [{ id, title, component }],
  newTab: [{ id, label, icon, order, hint, run(ctx, computer) {} }],   // entries in the "+" picker
});
```

The shell finds every `features/*/index.ts` with `import.meta.glob`. Never edit `shell/`, `platform/`, `ui/` or another feature's folder. If you need a shared change, ask the scaffold owner. Duplicate ids, surface kinds or key bindings are skipped and logged (`[studio] feature registration: ...`).

The folders `agents`, `team`, `rabbits`, `brain`, `schedules`, `apps`, `more`, `settings`, `terminals` and `chat` hold **scaffold placeholders** (marked in the UI). Replace your folder's `index.ts`. Keep the ids `terminal` / `terminal.new` and `chat` / `chat.new`: the empty state, sidebar and ⌘T / ⌘N call them.

Commands by id from anywhere: `useRunCommand()("chat.new")`. A missing id shows a calm "Not built yet" notification, so every button stays clickable. Notifications: `ctx.notify({ tone, title, body })` (one stack, top right). Confirms: give your surface `confirmClose(tab)` and ⌘W asks in-app.

## Styling

- Tokens only, no hex in components. Figma `surface/base` is the CSS variable `--surface-base` and the Tailwind color `surface-base` (`bg-surface-base`, `text-text-muted`, `border-border-default`, `bg-tint-needs-you`, `--computer-violet` ...).
- Type styles: `type-body`, `type-body-medium`, `type-body-strong`, `type-small`, `type-small-medium`, `type-caption`, `type-caption-medium`, `type-mono`, `type-mono-medium`, `type-mono-13` (Figma `Studio/*`).
- Radius: `rounded-sm` 6, `rounded-md` 8, `rounded-lg` 10. Icons: `<Icon icon={LucideIcon} size={14} />` (1.33px stroke like Figma).
- New Figma variables: add them to `design/figma-tokens.json`, run `node scripts/gen-tokens.mjs`. Never hand-edit `styles/tokens.css`.
- Calm: thin ring on `:focus-visible` only, selected rows get `bg-sidebar-selected`, hover `bg-sidebar-hover`. Short copy; details behind `<InfoTip>`.

## Data

`useClient()` is the one `MatrixClient` (bearer from Electron main, or a dev-only sign-in at the dev door for the web page). `useComputers()` gives the platform inventory as `StudioComputer`s with identity (emoji + color, section 89). The renderer always calls its own origin; the dev server forwards `/api /vm /ws /files /apps` to the dev door `:4781`.

Where the backend is missing, build the UI on a fixture in your folder, mark it `DESIGN FIXTURE` or `FIXTURE`, and list the missing route in your report. `?fixture=figma` (dev builds only) renders the Figma sample data; check `fixtureActive("figma")`.

## Run

Install and typecheck through the swarm gate only:

```bash
/home/hamed/projects/studio-v2-swarm/heavy.sh --owned studio-next-<you> pnpm install
/home/hamed/projects/studio-v2-swarm/heavy.sh --owned studio-next-<you>-tc pnpm --filter @matrix-os/studio-next typecheck
```

- Web page: `STUDIO_WEB_PORT=53xx pnpm --filter @matrix-os/studio-next dev:web`, then open `http://127.0.0.1:53xx/?fixture=figma`. Stop it by PID when done.
- Electron: `STUDIO_WEB_PORT=53xx STUDIO_CDP_PORT=9230 OPERATOR_USER_DATA_DIR=~/pr-evidence/studio-app/userdata pnpm --filter @matrix-os/studio-next dev`.
- Tests (focused, explicit files): `cd apps/studio-next && pnpm exec vitest run --config vitest.config.ts src/renderer/src/platform/keys.test.ts`.

URL parameters: `?theme=light|dark` (forces the theme), `?rail=<featureId>`, `?panel=<panelId>`, `?fixture=figma`.

## Capture and compare

```bash
cd apps/studio-next
node scripts/capture.mjs "/?fixture=figma" light /tmp/<you>/3b13-light.png
node scripts/capture.mjs "/?fixture=figma" dark  /tmp/<you>/3b13-dark.png
node scripts/capture.mjs "/?fixture=figma&rail=agents" light out.png --click "[aria-label='New tab']" --wait 300
```

It starts a temporary Vite server on the first free port in 5300-5399 (or reuses `STUDIO_WEB_URL`), screenshots 1440x900 at 1x with reduced motion in headless Chromium, and stops both. Compare with the saved Figma renders in `/home/hamed/projects/studio-v2-swarm/visual-qa/figma-live/<node with - for :>.png`, or `get_screenshot` from the Figma MCP. One headless Chromium at a time per agent.
