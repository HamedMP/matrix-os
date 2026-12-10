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
  platform/        feature contract, registry, client, stores, theme, launch params, <WebView> (shared)
  styles/          index.css (Tailwind + fonts + the design system)
  features/<id>/   one folder per feature (yours)
  gallery-main.tsx the design-system gallery page (/gallery.html)

packages/studio-ui/        THE DESIGN SYSTEM (@matrix-os/studio-ui): Figma tokens + every component
  design/figma-tokens.json   Figma variables, Light and Dark (source of truth)
  src/styles/tokens.css      generated; never hand-edit
  src/components/            Button, Select, Menu, Dialog, Toast, SessionRow, Tab, Composer, ModelMenu ...
  README.md                  the catalogue with Figma node ids
```

## Use the design system, don't re-draw it

Every Figma component on the Component library page (`3030:3`) exists in `@matrix-os/studio-ui`: buttons, inputs, select, switch, segmented, page tabs, menus, dialogs, toasts, empty state, error banner, info tip, agent and computer marks, machine chip, sidebar rows (section header, project, session, sidebar item, settings nav), tab, rail button, status bar item, pane header, terminal/template/settings cards, chat (messages, work log, tool call, diff, approval, composer, model trigger and menu) and store chips. See `packages/studio-ui/README.md` for the list with Figma nodes, and open `/gallery.html` to try each one in Light and Dark.

```ts
import { Button, SessionRow, SettingsCard, SettingsRow, Switch } from "@matrix-os/studio-ui";
```

Build your screens from these. Don't make a local copy of a component, and don't style a native control to look like one. If you need a variant the library lacks, add it in `packages/studio-ui` with its Figma node and a gallery example, then commit that change separately from your feature. Edit only the parts you need, and keep existing props working.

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

The shell finds every `features/*/index.ts` with `import.meta.glob`. Never edit `shell/`, `platform/` or another feature's folder. If you need a shared change, ask the scaffold owner. Duplicate ids, surface kinds or key bindings are skipped and logged (`[studio] feature registration: ...`).

Keep the ids `terminal` / `terminal.new` and `chat` / `chat.new`: the empty state, sidebar and ⌘T / ⌘N call them.

Commands by id from anywhere: `useRunCommand()("chat.new")`. Every id a control names must be registered, or the control must check `hasCommand(id)` first and hide itself: `src/main/command-ids.test.ts` fails on a dead id (no "Not built yet" buttons). Native menu items name command ids too (`src/main/menu.ts`); the shell runs them through `studioHost.onCommand`. Notifications: `ctx.notify({ tone, title, body })` (one stack, top right). Confirms: give your surface `confirmClose(tab)` and ⌘W asks in-app.

## Styling

- Tokens only, no hex in components. Figma `surface/base` is the CSS variable `--surface-base` and the Tailwind color `surface-base` (`bg-surface-base`, `text-text-muted`, `border-border-default`, `bg-tint-needs-you`, `bg-diff-add-bg`, `bg-chat-user-bubble`, `--computer-violet` ...).
- Type styles (Figma `Studio/*`): `type-display`, `type-title`, `type-heading`, `type-chat`, `type-body`, `type-body-medium`, `type-body-strong`, `type-small`, `type-small-medium`, `type-caption`, `type-caption-medium`, `type-overline`, `type-metric`, `type-mono`, `type-mono-medium`, `type-mono-13`.
- Radius: `rounded-sm` 6, `rounded-md` 8, `rounded-lg` 10, `rounded-xl` 14. Shadows: `shadow-[var(--shadow-card|float|dialog)]`. Motion: `animate-fade-in`, `animate-rise-in`. Icons: `<Icon icon={LucideIcon} size={14} />` (1.33px stroke like Figma).
- New Figma variables: add them to `packages/studio-ui/design/figma-tokens.json`, run `node packages/studio-ui/scripts/gen-tokens.mjs`. Never hand-edit `tokens.css`.
- Calm: thin ring on `:focus-visible` only, selected rows get `bg-sidebar-selected`, hover `bg-sidebar-hover`. Short copy; details behind `<InfoTip>`.

## Data

`useClient()` is the one `MatrixClient` (bearer from Electron main, or a dev-only sign-in at the dev door for the web page). `useComputers()` gives the platform inventory as `StudioComputer`s with identity (emoji + color, section 89). The renderer always calls its own origin; the dev server forwards `/api /vm /ws /files /apps /icons` to the dev door `:4781` (app files and icons keep the browser's Origin, see `src/shared/dev-proxy.ts`).

Pages and apps in the desktop app: render `<WebView partition src>` from `@/platform/web-view`. Browser-like surfaces get their partition from `useBrowserPartition(computer)` (every request goes through that computer); gateway apps get `useAppFrame(app, computer, query)` (their `window.MatrixOS` bridge is answered by Electron main). Both return null on the web page, so keep an iframe fallback there.

Right panel tabs: `rightPanels: [{ id, title, component, icon, order, width?, useCount? }]`. With an icon and order the panel sits in the 3b.14 strip (Files 10, Changes 20, Search 30, Preview 40, Agent browser 45, Tests & CI 300); without, it opens alone with its title. `useWorkspace.getState().showRightPanel(id)` selects a tab; ⌘J returns to the last one, Files first.

Where the backend is missing, build the UI on a fixture in your folder, mark it `DESIGN FIXTURE` or `FIXTURE`, and list the missing route in your report. `?fixture=figma` (dev builds only) renders the Figma sample data; check `fixtureActive("figma")`.

## Run

Install and typecheck through the swarm gate only:

```bash
/home/hamed/projects/studio-v2-swarm/heavy.sh --owned studio-next-<you> pnpm install
/home/hamed/projects/studio-v2-swarm/heavy.sh --owned studio-next-<you>-tc pnpm --filter @matrix-os/studio-next typecheck
/home/hamed/projects/studio-v2-swarm/heavy.sh --owned studio-next-<you>-ui pnpm --filter @matrix-os/studio-ui typecheck
```

Design-system tests (tokens in step, no hex in components): `cd packages/studio-ui && pnpm exec vitest run --config vitest.config.ts src/tokens.test.ts`.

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
node scripts/capture.mjs "/gallery.html?section=composites" dark /tmp/<you>/ds-dark.png --full   # design-system gallery
```

Options: `--click <selector>` and `--press <keys>` run in order, `--wait <ms>`, `--full` (whole scrolling page), `--ready <selector>` (what "loaded" means; default the status bar, or the boards on `/gallery.html`). It starts a temporary Vite server on the first free port in 5300-5399 (or reuses `STUDIO_WEB_URL`), screenshots 1440x900 at 1x with reduced motion in headless Chromium, and stops both. Compare with the saved Figma renders in `/home/hamed/projects/studio-v2-swarm/visual-qa/figma-live/<node with - for :>.png`, or `get_screenshot` from the Figma MCP. One headless Chromium at a time per agent.
