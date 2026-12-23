# 2797 · Blackboard: user-defined OS views

- **Status:** draft, being rewritten with Nima Naderi. Not yet approved for implementation.
- **Linear:** [ENG-796](https://linear.app/matrix-os/issue/ENG-796/blackboard-let-owners-build-their-own-os-view-by-talking-spec-2797).
- **Independent of Studio v2.** This spec does not depend on specs 2773 (open view registry) or 2791 (voice overlay) and builds on current `main`. Its code, routes, tables and tests live under a `blackboard` name (`packages/gateway/src/blackboard/`, `/api/blackboard/*`, `blackboard_*` tables, `tests/blackboard/`), because 2773's plan already claims `packages/gateway/src/views/**` and `tests/views/**`.
- **Affected surfaces:** Web Desktop and Web Canvas first, behind a PostHog flag, because the web is the easiest to preview and test. Electron Desktop follows in stage 6 from the same shared blocks and is then kept in sync with Web. Web Mobile and Native Mobile are out of scope for this spec (see Rollout and surfaces).
- **Design source:** `design/` in the handoff package (System page and Simple page of the Blackboard canvas), plus the Matrix 2.0 page of the Desktop app Figma file.

## Purpose and principles

The owner can change everything in Matrix by talking to it: any screen, any app, the chats, the bots, the theme, the composer's look, Settings, even the blocks themselves. Every screen becomes something the owner owns and can reshape. Matrix starts them from prebuilt blocks bound to live data, because that is fast and looks designed, but the blocks are a starting point, not a ceiling.

This spec is for the agent that builds the backend and runtime. The component designs are in `design/system/` (rendered PNGs in `design/renders/`); every component name in this doc matches a label there.

Principles, in order of priority:

1. **The owner can change everything.** No screen, block, theme, menu or behaviour is off-limits to the owner. If a request cannot be met at one level, Matrix goes one level deeper (see The change ladder) instead of saying no. The only exceptions are the protected core below, and each of those exists for safety or recovery, not taste.
2. **A small protected core.** Five things always work and cannot be removed or imitated: a way to talk to Matrix, the system button (Settings and switching views), the trust prompts (approvals and permissions), recovery (undo, versions, safe mode), and the Settings screens that hold credentials or money. The owner can still restyle, move and resize them. See Protected core.
3. **Views are data first.** Most changes are JSON patches to a view that trusted host blocks render. Data is fast to generate, safe to share and always undoable. Code is the next rung of the ladder, not a failure.
4. **Every number comes from a binding.** What Matrix generates shows figures only from declared sources; the kernel cannot invent data. Numbers the owner types themselves are theirs to keep.
5. **Extend what exists.** Sources are App OS operations (`packages/contracts/src/app-os`). Storage follows the revisioned pattern of `os-view-state` and `canvas`. App data stays in owner Postgres through the existing app-db.
6. **Every change is a revision.** Each patch is stored with its inverse, so undo and restore always work, at every rung of the ladder.
7. **Beautiful by default, not by force.** Blocks read theme tokens, layouts snap to a spacing scale and charts follow the data shape. These are defaults Matrix follows when it generates. When the owner explicitly asks for something that breaks a taste rule, Matrix does it and says which rule it set aside.

**Done means:** a new owner starts on an empty board, says what they want, and within 30 seconds sees a working view built from real data. They can change any part, including Matrix's own screens and blocks, by selecting it and talking. The Web Desktop and Web Canvas presentations, the Chats app, bots and the default apps can all be expressed as views the owner can reshape. Settings stays the classic Settings window.

## The change ladder

Every request lands on the lowest rung that can satisfy it. Matrix climbs on its own when a rung is not enough and tells the owner in the summary which rung it used. Every rung is versioned and undoable the same way.

| Rung | What changes | How | Example |
| --- | --- | --- | --- |
| 1 · Tune | Copy, props, theme tokens, the composer's look and position | Patch `props` or the space's `theme` and `composer` | "Make it warmer", "Move the composer to the left" |
| 2 · Compose | Which blocks, their layout, sources, bindings and actions | JSON patch on the view | "Group agents by project and put PRs on the right" |
| 3 · Make a block | A new block that does not exist yet | The kernel writes a sandboxed block with its own manifest; it joins the owner's catalog and is used like any other block from then on | "A radial clock that shows my meetings as arcs" |
| 4 · Fork | Any built-in: a prebuilt block, a starter space, Chats, context menus, status labels | Copy the built-in into an owner-owned version, then change it at rung 1 to 3 | "Change how every table looks", "Add a Mute entry to the menu" |

Rules:

- A forked built-in keeps a link to its origin. When Matrix updates the original, the owner sees an offer to merge, never a silent overwrite.
- Rung 3 and 4 code runs in the existing app sandbox (see Owner-made blocks), so changing everything never means trusting generated code with the host.
- "Reset to Matrix default" exists on every forked or customised part.

## Protected core

These are the only parts the owner cannot remove. They can be restyled, moved and resized like anything else, but their function and their layer stay with the host.

| Part | Why it is protected | What the owner can change |
| --- | --- | --- |
| A way to talk to Matrix (the composer) | Without it the owner cannot change anything else, including undoing a mistake | Look, size, position, resting state, voice mode, model, collapsing it to a small orb. It cannot be hidden entirely and no view may draw a copy |
| The system button: one host control that opens the classic Settings window (all of it, including AI providers, accounts and billing) and switches between Desktop, Canvas and Blackboard | The owner must always reach Settings, for example to connect an AI subscription before the composer can work, and must always be able to leave the blackboard | Look, size and position. It cannot be hidden, and no view may draw a copy. Its menu grows with host features (Versions, safe mode) |
| Trust prompts: command approvals, decision gates, permission and install review, "Ask before commands" | A view that could draw these could trick the owner into approving something | Theme tokens apply. Layout, wording of the risk and the buttons that answer stay host-drawn |
| Recovery: undo, Versions, safe mode | The owner must always be able to get back from any change | Where Versions opens, its theme. Safe mode cannot be disabled |
| Credential and money screens in Settings: sign-in, sessions, tokens, app permissions, AI provider accounts and keys, plan and payment, delete account | They hold secrets or move money, so a reshaped or forked view must not be able to draw them | Theme tokens apply; the owner can place links to them anywhere in their views |

**Safe mode** is a fixed shortcut (and a long press on the orb on touch) that loads the owner's space with the Matrix default theme, the default composer and no owner-made blocks, so a broken custom block or an unreadable theme can always be fixed by talking.

## System overview

The owner talks to the composer; the kernel turns that into small patches on a view spec; the gateway checks and stores them; the browser draws the spec with prebuilt blocks that read live data through App OS operations.

```text
 Browser · blackboard (host)
 ┌──────────────┐   ┌─────────────────────────┐   ┌──────────────────────┐
 │ Host layer   │   │ Renderer                │   │ Owner-made blocks    │
 │ composer,    │   │ draws view specs with   │   │ sandboxed app code,  │
 │ asks, approvals│ │ trusted blocks          │   │ owner-made           │
 └──────┬───────┘   └────────▲───────┬────────┘   └──────────┬───────────┘
   talk │       view.patched │       │ data                  │ bridge
 Gateway│· packages/gateway  │       ▼                       ▼
 ┌──────▼──────┐   ┌─────────┴──┐  ┌──────────────────┐  ┌──────────────────┐
 │ compose     │   │ views      │  │ App OS operations│─▶│ Matrix services  │
 │ turns,drafts│   │ specs,     │  │ sources, actions │  │ chats, agents,   │
 │ asks        │   │ versions   │  └──────────────────┘  │ app-db           │
 └──────┬──────┘   └──▲──────┬──┘                        └──────────────────┘
   turn │     patches │      │ save
 ┌──────▼─────────────┴─┐  ┌─▼────────────────┐  ┌──────────────────┐
 │ Kernel               │  │ Owner Postgres   │─▶│ home/shell/      │
 │ blackboard skill,    │  │ blackboard_space,│  │ mirror on disk   │
 │ 8 view tools         │  │ blackboard_view  │  └──────────────────┘
 └──────────────────────┘  └──────────────────┘
```

The host layer holds the protected core; the owner can restyle it but not remove it. Most of what the kernel produces travels down the middle as data; code runs only in owner-made blocks, inside today's app sandbox.

## View spec

A **space** is one owner's OS: a theme, a home view, a list of views and the composer settings. A **view** is a tree of component nodes plus the named data sources they read. Both are JSON validated by zod schemas in `packages/contracts/src/blackboard/`.

### Space

```json
{
  "revision": 42,
  "home": "view_01JF8K2Q",
  "views": ["view_01JF8K2Q", "view_01JF9M4T"],
  "theme": { "preset": "night", "overrides": { "accent": "#E8805C", "radius": "soft", "density": "calm" } },
  "composer": { "rest": "bottom", "voice": "tap", "model": "auto", "style": { "shape": "pill", "size": "md", "anchor": "bottom-center", "orb": "ember" } }
}
```

The composer block holds how the owner wants the composer to behave and look (`rest`: `center` | `bottom` | `orb`; `voice`: `tap` | `hold` | `always`; `style`: shape, size, anchor, orb). The host draws it from these settings, so the owner can reshape it freely without a view ever drawing it. The space has no layout of its own; its home view does the layout.

### View

```json
{
  "id": "view_01JF9M4T",
  "kind": "app",
  "name": "Money",
  "state": { "month": "2026-12" },
  "sources": {
    "spend": { "op": "db.find", "input": { "app": "money", "table": "expenses", "where": { "month": "{{state.month}}" } }, "live": true },
    "byCategory": { "from": "spend", "transform": [{ "groupBy": "category", "sum": "amount" }, { "sort": "-amount" }, { "limit": 6 }] }
  },
  "root": {
    "id": "n_root", "type": "layout.grid", "props": { "columns": 12, "gap": "md" },
    "children": [
      { "id": "n_total", "type": "stat.trend", "layout": { "span": 6 },
        "props": { "label": "Spent in December", "format": "currency:EUR" },
        "bind": { "value": "spend | sum:amount", "series": "spend | bucket:day,date | sum:amount" } },
      { "id": "n_cats", "type": "chart.donut", "layout": { "span": 6 },
        "props": { "label": "category", "value": "amount", "format": "currency:EUR" },
        "bind": { "rows": "byCategory" } },
      { "id": "n_rows", "type": "table", "layout": { "span": 12 },
        "props": { "columns": [ { "field": "date", "format": "date:MMM d" }, { "field": "merchant" }, { "field": "amount", "format": "currency:EUR", "align": "end" } ] },
        "bind": { "rows": "spend" },
        "actions": { "rowSelect": { "op": "view.open", "input": { "view": "view_01JFA0EX", "params": { "id": "{{row.id}}" } } } } }
    ]
  }
}
```

### Field rules

| Field | Rule |
| --- | --- |
| `kind` | `os` (a home), `app` (a composed app), `panel` (a piece placed inside other views), `chat` (a chat surface), `bot` (a bot's own UI) |
| Node `id` | `n_` plus a stable slug. Never reused or renumbered: selection, patches, comments and versions point at it |
| `type` | A registered component name, such as `chart.line`. Unknown types fail validation |
| `props` | Static values checked against the component's props schema. All user-visible copy lives here |
| `bind` | Prop name to expression. A bound prop overrides the same prop in `props` |
| `actions` | Component event to action `{ op, input, confirm? }`. Input strings may use `{{ }}` templates |
| `layout` | Hints the parent layout reads: `span` and `rowSpan` (grid), `x` `y` `w` `h` (free), `ring` and `angle` (orbit), `size` (stack) |
| `sources` | Named reads: an `op` with `input`, or `from` another source with a `transform` list |
| `state` | View-local values, changed only by `state.set` actions. Not persisted per user unless `persist: true` |

Limits, checked on every write: 500 nodes, 40 sources, depth 12, 256 KB per view (the same caps `canvas/contracts.ts` uses), 10,000 rows into any transform.

Two optional flags: `emphasis: "hero"` on a node marks the one block a view leads with, and `public: true` on a source allows it in a published page.

### Expressions

Expressions are a path followed by pipes. There is no JavaScript and no function call syntax; the gateway and the host share one parser in `packages/contracts/src/blackboard/expr.ts`.

- Paths: `spend`, `row.title`, `state.month`, `params.id`, `item.agent.status`.
- Pipes: `count`, `sum:f`, `avg:f`, `min:f`, `max:f`, `first`, `last`, `pick:f`, `filter:f=value`, `sort:-f`, `limit:n`, `bucket:day|week|month,f`, `date:format`, `currency:CODE`, `number:digits`, `percent`, `ago`, `plural:one,many`, `default:value`.
- Templates: `"{{ row.merchant }} · {{ row.amount | currency:EUR }}"`.
- Evaluation is bounded: 64 steps per expression and the 10,000-row cap, with a 50 ms wall-clock backstop (2 ms is the target the evals measure; a 2 ms cutoff emptied blocks under ordinary load). A bad path returns `null`, which the component draws as its empty state.

## Component registry

Every block is a React component in `packages/blocks` with a manifest the kernel reads. The kernel never sees component code, only manifests. The shell renders the same components, so what the kernel plans is exactly what the user sees.

### Contract

```ts
export interface BlockManifest<P> {
  type: string;                 // "chart.line"
  version: number;              // bump on any breaking prop change; old specs migrate
  category: "layout" | "data" | "chart" | "chat" | "agent" | "app" | "nav" | "input" | "code" | "system";
  summary: string;              // one line, written for the kernel
  props: z.ZodType<P>;          // static props, all optional with defaults
  binds: Record<string, DataShape>;   // bindable props and the shape each accepts
  events: Record<string, z.ZodType>;  // what the block emits, e.g. rowSelect: { row }
  children?: { min: number; max: number; types?: string[] };
  size: { minSpan: number; idealSpan: number; minHeight: number }; // grid units at 12 columns
  use: string[];                // when to pick it, e.g. "a quantity over 8+ time periods"
  avoid: string[];              // when not to, e.g. "fewer than 4 points: use stat.trend"
  examples: Array<{ prompt: string; node: ViewNode }>; // 1 to 3, used as few-shot
  empty: string;                // what it shows with no data
  a11y: { role: string; label: string };  // label may be a template
}
```

`DataShape` is a small type language the validator checks bindings against: `number`, `string`, `date`, `rows<{date: date, value: number}>`, `rows<any>`, `series<number>`, `tree`, `stream<message>`. Every App OS operation declares its output shape, so the gateway can prove a binding fits before saving.

Rules every block follows:

- Reads only theme tokens (`--bg`, `--s1`, `--tx`, `--mu`, `--ac`, `--c1` to `--c6`, radius, density). No hex values in block code; lint fails the build.
- Draws loading (skeleton), empty, error and too-small states itself. A view never has to describe them.
- Shows user copy from `props` only. Numbers and records come from `bind` only.
- Uses real controls: `button`, `a`, `input` with a label. Touch targets are at least 44 px.
- Works at every grid span from `minSpan` up, and at phone width.

### Catalog

The first release ships these 116 blocks. Names match the labels on the System page of the design canvas; `text`, `chart.number` and `chat.thread` are not drawn there because they are plain text, one figure, and a stack of the other chat blocks.

| Category | Blocks |
| --- | --- |
| Layout (12) | `layout.stack`, `layout.grid`, `layout.split`, `layout.tabs`, `layout.free`, `layout.orbit`, `layout.page`, `layout.sheet`, `layout.window`, `layout.dock`, `layout.rail`, `layout.stage` |
| Data (19) | `stat`, `stat.trend`, `progress`, `keyvalue`, `list`, `list.rich`, `table`, `feed`, `timeline`, `calendar.week`, `calendar.month`, `board`, `gallery`, `note`, `badge`, `avatar.stack`, `empty`, `skeleton`, `text` |
| Charts (13) | `chart.line`, `chart.area`, `chart.bar`, `chart.stacked`, `chart.rank`, `chart.donut`, `chart.funnel`, `chart.spark`, `chart.heatmap`, `chart.ring`, `chart.bullet`, `chart.scatter`, `chart.number` (a single animated figure) |
| Chat (10) | `chat.thread`, `chat.message`, `chat.tool`, `chat.thinking`, `chat.suggestions`, `chat.approval`, `chat.ask`, `chat.artifact`, `chat.header`, `chat.list` |
| Agents and bots (5) | `agent.card`, `agent.board`, `agent.status`, `bot.card`, `routine.card` |
| Apps and navigation (13) | `app.tile`, `app.live`, `app.shelf`, `app.grid`, `app.folder` (a named folder that opens to show the apps inside; added 2026-12-18 from an owner request), `app.window`, `nav.rail`, `nav.tabs`, `nav.segmented`, `nav.spaces`, `command.palette`, `toast`, `notification.list` |
| Inputs (14) | `button`, `chip`, `switch`, `checkbox`, `radio`, `select`, `color`, `stepper`, `input.text`, `input.area`, `search`, `slider`, `date`, `form` |
| Code and system (8) | `terminal`, `code`, `diff`, `files.tree`, `worktree.list`, `preview`, `integration.card`, `usage.meter` |

### Added from the Matrix 2.0 design file

These come from the Matrix 2.0 page of the Desktop app Figma file (agents, computers, store) and are drawn on the **Agents at work** and **Store and permissions** sheets.

| Category | Blocks |
| --- | --- |
| Work across computers (13) | `agent.tree` (pinned and running agents with their children, provider, computer and status), `agent.children`, `pr.card`, `links.panel` (children, results, backlinks), `run.graph` (coordinator and workers across computers), `run.log`, `handoff.card`, `computer.list`, `computer.tabs`, `page.tabs` (page, terminal, files, changes), `status.bar`, plus the host-drawn `chat.command` and `decision.gate` |
| Store and access (10) | `store.hero`, `store.categories`, `app.card`, `app.permissions`, `integration.status`, `version.history`, `review.list`, `org.apps`, `role.badge`, `install.status` |

Every block that shows progress maps to the same five states: `status/working`, `status/needs-you`, `status/done`, `status/failed`, `status/idle`. The states are fixed so data means the same thing everywhere; their words and colours are theme tokens the owner can change.

`menu` is not a block: the host draws context menus so every block gets the same "Change with Matrix" entry. The owner can add, remove and reorder the other entries (rung 4); "Change with Matrix" always stays, because it is a way to talk to Matrix.

The owner's catalog is the built-in blocks plus their own (see Owner-made blocks). The kernel reads both the same way, through manifests.

### Chart choice is a rule, not a taste

The kernel picks charts from the data shape, and the validator enforces it:

| Data | Block |
| --- | --- |
| One quantity over 8 or more periods | `chart.line` (several series) or `chart.area` (one series, a total) |
| One quantity over fewer than 8 periods, or one value per category | `chart.bar` |
| Parts adding to a whole, 2 to 6 parts | `chart.donut`; more than 6 parts becomes `chart.rank` |
| Parts of a whole over time | `chart.stacked` |
| Ranked categories | `chart.rank` |
| Actual against a target | `chart.bullet` or `chart.ring` |
| Daily activity over months | `chart.heatmap` |
| Two measures per item | `chart.scatter` |
| Ordered stages with drop-off | `chart.funnel` |
| A trend beside a number | `stat.trend` or `chart.spark` |

## Data layer

Views read and write through **App OS operations**, the typed API in `packages/contracts/src/app-os` that apps already use (`kernel.submit`, `terminal.tabs.list`, `terminal.events`, `permissions.request`). The redesign extends that list instead of creating a second API. A view's `sources[].op` and `actions[].op` are App OS operation names, so one set of schemas, scopes and approval prompts covers apps and views alike.

### Operations to add

Each row is a new entry in `APP_OS_OPERATIONS` with zod `input` and `output` (or `event`) schemas, a `scope`, and a declared `DataShape` for its output.

| Operation | Kind | Scope | Output shape | Backed by |
| --- | --- | --- | --- | --- |
| `apps.list` | call | none | `rows<app>` | `apps.ts` `listApps` |
| `apps.open` | call | none | `{ ok }` | host target: opens a window or view |
| `chats.list` | call | `chats.read` | `rows<chat>` | `/api/chats`, `conversations.ts` |
| `chats.stream` | subscribe | `chats.read` | `stream<message>` | conversation run registry |
| `chats.send` | call | `chats.send` | `{ turnId }` | `/api/chats` |
| `chats.approve` | call | `chats.approve` (risky) | `{ ok }` | `approval.ts` |
| `agents.list` | call | none | `rows<agent>` with status | `agent-session-manager.ts` |
| `agents.events` | subscribe | none | `stream<agentEvent>` | terminal agent events |
| `agents.start` / `agents.stop` | call | `agents.run` (risky) | `{ ok }` | `agent-launcher.ts` |
| `projects.list` | call | none | `rows<project>` | `projects.ts` |
| `worktrees.list` | call | none | `rows<worktree>` | `worktree-manager.ts` |
| `worktrees.diff` | call | `chats.read` | `rows<fileDiff>` | `git-log.ts` |
| `files.list` / `files.read` | call | `files` | `rows<entry>` / `content` | bridge `files` |
| `routines.list` | call | none | `rows<routine>` | `cron/` |
| `integrations.query` | call | per service | `rows<any>` | `integrations/` |
| `notifications.list` / `.events` | call / subscribe | none | `rows<notice>` | `notifications/` |
| `memory.search` | call | `memory.read` (new) | `rows<memory>` | `memory-search.ts` |
| `usage.summary` | call | none | `rows<{date, amount, kind}>` | `ai-usage/` |
| `db.find` / `db.count` | call | app's own tables | `rows<any>` / `number` | `app-db-query.ts` |
| `db.insert` / `db.update` / `db.delete` | call | app's own tables | `{ id }` / `{ ok }` | `app-db.ts` |
| `blackboard.views.get` / `blackboard.views.patch` | call | `blackboard.write` (new) | `view` | new `blackboard` domain |

For the Matrix 2.0 blocks, add these too:

| Operation | Kind | Scope | Output shape | Backed by |
| --- | --- | --- | --- | --- |
| `computers.list` / `.events` | call / subscribe | none | `rows<computer>` with online state and agent count | `hostd`, desktop pairing |
| `runs.get` / `runs.events` | call / subscribe | none | `tree<runNode>` / `stream<runEvent>` | `background-agent-runtime.ts`, coordinator sessions |
| `runs.decide` | call | `chats.approve` (risky) | `{ ok }` | decision gates; always confirmed by the host |
| `runs.pause` | call | `agents.run` (risky) | `{ ok }` | `agent-session-manager.ts` |
| `prs.get` | call | `chats.read` | `pullRequest` with checks and diff stats | GitHub integration |
| `store.search` / `store.get` | call | none | `rows<listing>` / `listing` | `app-gallery/` |
| `store.install` | call | `apps.write` (risky) | `{ installId }` then `install.status` events | `app-runtime/install-flow.ts` |
| `apps.permissions` | call | none | `{ runsOn, scopes, data, integrations }` | app manifest and `app-capabilities/policy.ts` |
| `org.apps.list` | call | none | `rows<app>` with the owner's role | organization drives and sharing |

### Source rules

- **Calls** run once when the view mounts and again when an input template changes. Results cache for 30 s per view.
- **`live: true`** turns a call into a subscription when the operation has one, or polls at 15 s when it does not. A view holds at most 12 live sources.
- **Transforms** (`groupBy`, `sum`, `count`, `avg`, `sort`, `limit`, `filter`, `bucket`, `pick`, `join`) run in the gateway, not the browser, so a view never pulls 10,000 rows to draw 6 bars. The gateway returns only what the bound props need.
- **Writes** happen only through `actions`. A write op re-fetches the sources that read the same table or resource.
- **Which app tables a view may read.** A view declares `apps: ["<slug>", ...]` in its spec. `db.*` sources and actions may only name tables of those apps, and adding an app to that list is a scope change the owner approves once in a host prompt ("Let this view read Money and Tasks?"). A composed app's own view lists its own slug automatically.
- **Composed apps get real tables.** When the kernel builds an app that needs storage, it writes `storage.tables` into a `matrix.json` exactly like today's default apps (see `home/apps/todo/matrix.json`). `db.*` then works with no new storage engine.

### Actions

An action is `{ op, input, confirm? }`. Allowed ops are App OS calls plus four host ops that never leave the browser: `view.open`, `view.back`, `state.set` and `toast`. `confirm: true` makes the host ask first. Risky scopes always ask once per view, through the existing `permissions.request` flow, whatever `confirm` says.

## Gateway API

A new domain at `packages/gateway/src/blackboard/`, laid out like `canvas/` (contracts, repository, service, routes, subscriptions) with a `DOMAIN.md`. All routes are owner-authenticated like the rest of the gateway; writes use `baseRevision` and a `mutationId` exactly as `os-view-state/routes.ts` does, so retries are safe and conflicts are explicit.

### REST

| Method and path | Body | Returns | Notes |
| --- | --- | --- | --- |
| `GET /api/blackboard/space` |  | `{ space, revision }` | Creates an empty space on first call. An empty space is what makes the shell show the blackboard |
| `PATCH /api/blackboard/space` | `{ baseRevision, mutationId, patch }` | `{ space, revision }` | Theme, home view, view order, composer settings |
| `GET /api/blackboard/views?kind=` |  | `[{ id, kind, name, updatedAt, revision }]` | Summaries only |
| `POST /api/blackboard/views` | `{ kind, name, spec }` | `{ id, revision }` | Validated in full before insert |
| `GET /api/blackboard/views/:id` |  | `{ view, revision }` |  |
| `PATCH /api/blackboard/views/:id` | `{ baseRevision, mutationId, ops, summary }` | `{ revision }` | `ops` is RFC 6902 JSON Patch. 409 with the current revision on conflict |
| `DELETE /api/blackboard/views/:id` | `{ baseRevision }` | `{ ok }` | Soft delete; restorable for 30 days through versions |
| `GET /api/blackboard/views/:id/versions` |  | `[{ revision, summary, author, at }]` | Newest first, paged |
| `POST /api/blackboard/views/:id/restore` | `{ revision }` | `{ revision }` | Writes a new revision equal to the old one; history is never rewritten |
| `POST /api/blackboard/views/:id/fork` | `{ name }` | `{ id }` |  |
| `POST /api/blackboard/views/:id/publish` | `{ visibility: "link" or "gallery", includeData: false }` | `{ url }` | Publishes the spec, not the owner's data. See Persistence |
| `POST /api/blackboard/space/publish` | `{ visibility: "gallery" }` | `{ url }` | Publishes the whole space: theme, composer settings, views and the owner-made blocks they use. No data |
| `POST /api/blackboard/blocks/:type/publish` | `{ visibility: "gallery" }` | `{ url }` | Owner-made blocks only. Manifest and source, re-validated on import |
| `DELETE /api/blackboard/publications/:id` | `{}` | `{ ok }` | Takes down a matrix.page page or gallery listing. matrix.page stops serving at once; gallery copies others already imported stay theirs |
| `POST /api/blackboard/views/:id/data` | `{ sources: string[], params }` | `{ [source]: result }` | Resolves sources through App OS, applies transforms server-side |
| `GET /api/blackboard/blocks` |  | `BlockManifest[]` without examples | Cached by version hash |
| `POST /api/blackboard/compose` | `{ text, voice?, model, context }` | `{ turnId }` | `context` = `{ viewId, nodeIds[], appId? }`. Starts a kernel turn; progress arrives over WebSocket |
| `POST /api/blackboard/compose/:turnId/answer` | `{ questionId, answer }` | `{ ok }` | Reply to a `compose.ask` |
| `POST /api/blackboard/compose/:turnId/stop` |  | `{ ok }` |  |

Voice input reuses `/api/speech`; the composer sends the transcript to `/api/blackboard/compose` as `text` with `voice: true`.

### WebSocket

One channel per signed-in shell, `/ws/blackboard`, with frames validated by zod like `ws-message-schema.ts`. Caps follow `canvas/subscriptions.ts`: 100 subscribers, 32 KB per frame, 5 minute idle timeout.

| Frame | Direction | Payload |
| --- | --- | --- |
| `view.subscribe` / `view.unsubscribe` | client to server | `{ viewId }` |
| `view.patched` | server to client | `{ viewId, revision, ops, author }` |
| `source.changed` | server to client | `{ viewId, source, result }` for live sources |
| `compose.status` | server to client | `{ turnId, step: "plan" or "data" or "layout" or "check", text }` |
| `compose.op` | server to client | `{ turnId, viewId, ops }` streamed as each block is decided, applied as a draft |
| `compose.ask` | server to client | `{ turnId, questionId, text, options[] }` drawn by the composer, never by a view |
| `compose.done` | server to client | `{ turnId, viewId, revision, summary }` the draft becomes a revision |
| `compose.failed` | server to client | `{ turnId, code, message }` generic message, detail stays in logs |
| `presence` | both | cursor and selection, for shared views |

Draft ops from `compose.op` are applied to a local copy only. Nothing is saved until `compose.done`, so a stopped or failed turn leaves the view exactly as it was.

## Kernel generation pipeline

One kernel skill, `skills/matrix-blackboard/SKILL.md`, plus eight kernel tools registered next to the existing ones in `packages/kernel/src/ipc-server.ts`. The model never writes a whole view at once; it plans, then streams small patches that are checked one by one.

### Kernel tools

| Tool | What it does |
| --- | --- |
| `views_catalog(query?)` | Block manifests, compact: type, summary, binds, `use`, `avoid`. Full examples only for the blocks named in `query` |
| `views_get(viewId, nodeIds?)` | The view, or just the selected subtree plus a one-line outline of the rest |
| `views_sources()` | Every App OS operation the owner's scopes allow, with its output shape and 3 sample rows, values truncated |
| `views_ask(question, options)` | Sends `compose.ask` and waits for the answer. After 2 minutes the turn stops with "Waiting for your answer" and keeps the draft for 10 minutes so the owner can answer and resume; it never picks an option on its own |
| `views_patch(viewId, ops, note)` | Validates ops against the draft and streams them as `compose.op`. Returns errors as structured data |
| `views_commit(viewId, summary)` | Turns the draft into a revision and sends `compose.done` |
| `blocks_create(manifest, source, forkedFrom?)` | Builds an owner-made block through the existing build pipeline and adds it to the owner's catalog (rungs 3 and 4) |
| `space_patch(ops, note)` | Patches the space: theme, composer settings, home view, view order (rung 1) |

App creation that needs storage also uses the existing app tools to write `matrix.json` tables; no new path.

**Who can call these tools.** The eight tools are registered only into a compose turn's tool set, never into the default kernel tool set that Chat, bots, channels (Telegram, WhatsApp, email and others) and routines use. `ipc-server.ts` builds them from a `BlackboardToolDeps` object passed in at registration (`turnId`, `ownerId`, the draft store, the WebSocket hub, the validator); a missing dependency fails registration, not the call. A compose turn exists only when `POST /api/blackboard/compose` is called by the authenticated owner from the composer, so no message, email or web page the kernel reads can reach these tools. Every tool checks that its `turnId` is the live turn for that owner before acting.

### Steps

1. **Context.** The composer text, the selected nodes, the current view outline, the theme, the block catalog and the source list. Sample rows from sources are untrusted: they go inside fenced data markers and are never followed as instructions.
2. **Intent.** One of: change this view, make a new view, make a new app (view plus tables), make or fork a block (rungs 3 and 4), change the theme or composer, answer a question, or do an action. Questions and actions do not touch the UI; the composer shows the answer as a short reply card.
3. **Plan.** A structured plan: views, sources, a block outline with spans, and at most one question. The kernel asks only when a wrong guess would be expensive to undo (which account, which currency, delete or keep). Otherwise it picks a sensible default and says so in the summary.
4. **Patch.** Ops stream in this order: the layout skeleton, then the one hero block, then the rest. The board fills block by block.
5. **Check.** Each `views_patch` runs the validator in `packages/gateway/src/blackboard/validate.ts`: schema, binding shapes, scopes, limits, layout, design rules and contrast.
6. **Repair.** Errors go back to the model as a list (`{ nodeId, rule, message }`). Two repair rounds at most; after that the turn commits the valid part and the summary says what was left out.
7. **Commit.** A new revision with a one-line summary the owner reads in Versions, such as "Grouped agents by project".

**Models and cost reuse what Matrix already has.** Compose turns run on the same provider routing as Chat and bots (`AiProviderSnapshotV3` in `packages/contracts/src/ai-provider.ts`, resolved like `packages/gateway/src/bots/route-resolver.ts`), so there is no new model plumbing. The owner either brings their own subscription (ChatGPT, Claude) connected in Settings, or uses the Matrix AI gateway (managed, currently backed by Bedrock). The composer's model picker shows the same runnable routes Chat shows. Auto picks the owner's default route; a lighter model on that route for single-node edits and a stronger one for new apps and owner-made blocks, when the route offers both. Cost follows the existing rules for the chosen access source: Matrix AI turns use the existing per-owner budget and atomic holds, and own-subscription turns are billed by the owner's provider. No separate compose credit system.

Targets on Auto: first block on screen within 4 s, a one-block change within 6 s, a new app with tables within 30 s.

### Design rules the validator enforces

These are what keep generated views from looking generated. There are two kinds:

- **Hard rules** protect safety and data and never bend: schema, limits, binding shapes, scopes, no fake data, and the protected core. A failure is an error.
- **Taste rules** are Matrix's defaults (one hero, restraint, right chart, grid integrity, copy, contrast). When Matrix generates on its own, a failure is an error and goes to repair. When the owner explicitly asks for the opposite ("put twenty charts on one screen", "make the text pale grey"), the kernel records an `override` on the node naming the rule, the validator accepts it, and the summary says which rule was set aside. Contrast overrides also show a one-line readability warning.

The validator cannot read the owner's intent, so overrides are bounded instead: only taste rules can be overridden, never hard rules; each override is stored with the `turnId` and shown in that turn's summary and in Versions; and overrides never travel with a gallery import (the importer's validator re-applies every taste rule). A turn whose context includes untrusted data can still override only taste rules, which change looks, not access.

The rules:

- **Numbers come from data.** No digits in `props` strings except where the owner typed them in this turn. Figures, totals and dates are `bind` only.
- **One hero.** At most one block per view with `emphasis: "hero"`. At most two blocks use the accent colour.
- **Restraint.** A home view holds at most 7 top-level blocks; any view without tabs holds at most 12. Two blocks may not bind the same source with the same expression.
- **Right chart.** The chart block must match the data shape table in Component registry.
- **Grid integrity.** In `layout.grid`, each row's spans sum to the column count; no block below its `minSpan`.
- **Copy.** Labels are sentence case and 40 characters or fewer. No placeholder text, no "Welcome to", no emoji unless the owner typed one.
- **No fake data.** A source that returns nothing shows the block's empty state. The kernel may not add `literal` sources that imitate real data.
- **Contrast.** The resolved theme must give 4.5:1 for body text and 3:1 for large text and chart marks against their surface.

### Quality loop

Stage 3 adds a critic: the gateway renders the committed view headless, and a vision pass scores it against a short rubric (hierarchy, density, alignment, whether it answers the request). Below the bar, the kernel gets one revision pass before the summary is sent. A fixed set of 50 prompts in `tests/blackboard-evals/` runs in CI on every block or skill change, with screenshot diffs.

## Persistence, versions, themes and sharing

Spaces and views live in owner Postgres through Kysely, like `os-view-state` and `canvas`. A copy is mirrored to `home/shell/` after each commit so the owner's OS stays inspectable and exportable, as `ARCHITECTURE.md` asks for owner config.

### Tables

| Table | Columns | Notes |
| --- | --- | --- |
| `blackboard_space` | `owner_id` PK, `revision`, `home_view_id`, `theme` jsonb, `composer` jsonb, `view_order` jsonb, `updated_at` | One row per owner |
| `blackboard_view` | `id` PK, `kind`, `name`, `spec` jsonb, `revision`, `created_by` (`owner` or `kernel`), `forked_from`, `deleted_at`, `updated_at` | `spec` capped at 256 KB |
| `blackboard_view_version` | `view_id`, `revision`, `ops` jsonb, `inverse_ops` jsonb, `summary`, `author`, `turn_id`, `created_at` | PK (`view_id`, `revision`). Append only |
| `blackboard_compose_turn` | `id` PK, `view_id`, `prompt`, `model`, `status`, `plan` jsonb, `error_code`, `tokens`, `created_at` | For history, cost reporting and evals. Prompts follow the chat retention rules |

Every 50 revisions the service stores a full snapshot in `blackboard_view_version` so restore never replays more than 50 patches. Undo in the composer is `restore(revision - 1)`.

### Mirror on disk

- `home/shell/space.json`
- `home/shell/views/<view id>.json`
- `home/shell/themes/<name>.json` for themes the owner saved

The mirror is write-behind and never read on the hot path. On first boot of an owner with an empty table and a non-empty mirror (a restore or a move), the service imports the mirror.

### Themes

A theme is a token set: `preset`, `accent`, `radius`, `density`, `type`, `ground`, `motion`, and the status words and colours (the canvas Themes sheet shows each). The gateway resolves a theme to CSS variables and checks contrast before saving; a failing pair is named and kept only if the owner asked for it (a taste override). Blocks read only the variables, so a theme change never needs a regenerate. Changes beyond tokens, such as how every table is drawn, are a fork of that block (rung 4), not a theme.

### Sharing and publishing

- **Share a view** with another Matrix user: they get a fork, bound to their own data. The spec travels; the data never does.
- **Publish to matrix.page**: the gateway renders the view server-side with the owner's data at publish time and serves static HTML, refreshed on a schedule the owner picks (at most hourly, at most 10 published pages per owner). Only sources marked `public: true` are allowed. Publishing always goes through a host prompt that lists those sources and a sample of what will be public; the kernel can prepare a publish but only the owner's press in that prompt sends it. Every publication can be taken down from Versions or with `DELETE /api/blackboard/publications/:id`.
- **Publish to the gallery**: a single view, an owner-made block (manifest and source), or a whole space (theme, composer settings, home and every view, plus the owner-made blocks they use). Bindings travel intact and data never does, so others can start from it. Every import is re-validated, runs with the importer's own scopes and data, and shows any risky scopes before install. This is how "start from someone's" on the blackboard works, and how starter spaces (Desktop, Canvas, Daybook, Orbit) ship.

## Security and permissions

The model is: a view can do only what an app with the same scopes could do, and it can never touch the protected core. The owner can change everything; generated and shared content can only reach what the owner granted.

- **No code in specs.** Specs are JSON checked against schemas; expressions are a fixed grammar with a step budget. There is nothing to execute, so a generated or shared view cannot run script, read cookies or call arbitrary URLs. Code lives only in owner-made blocks, which run in the app sandbox.
- **Scopes.** Each view declares the App OS scopes its sources and actions need, computed by the validator, never typed by the kernel. Ordinary scopes are granted with the view. Risky scopes (`agents.run`, `chats.approve`, `terminal.control`, `apps.write`) ask the owner once per view through `permissions.request`, using the existing warning text in `scopes.ts`.
- **Host-drawn surfaces.** The protected core (the composer, the system button, `compose.ask` questions, trust prompts, the undo toast and Versions) is drawn by the host in a layer above every view and app frame, styled from the owner's settings. No block, owner-made or built-in, can draw something that looks like them: `chat.approval` inside a view only reflects an approval and routes the press through the host prompt.
- **Safe mode always works.** See Protected core. It ignores the owner's theme, composer style and owner-made blocks, so no change can lock the owner out.
- **Untrusted data stays data.** Email bodies, web pages, file contents and other users' messages read through sources are fenced before they reach the kernel, and a view built from them cannot gain scopes the owner did not grant.
- **Shared specs are re-validated** on import and run with the importer's own scopes and data. A gallery spec that asks for risky scopes shows them before it is installed.
- **Errors are generic to the client.** Follow the redaction pattern in `canvas/contracts.ts` (`UNSAFE_CLIENT_ERROR`): codes and fixed messages out, detail in logs.
- **Limits.** See Resource limits. Every in-memory registry documents its cap and eviction in the domain's `DOMAIN.md`.
- **What leaves the runtime.** Compose sends the model provider the composer text, the selected subtree, the view outline, block manifests and up to 3 truncated sample rows per source. The provider is the owner's own route (their ChatGPT or Claude subscription) or the Matrix AI gateway (Bedrock today). Nothing else is sent, and the composer's model picker names the route in use. The critic sends a rendered screenshot of the committed view to the same route.

### Auth matrix

Every row is enforced at the route or tool boundary, not assumed from middleware order. "Owner" means `requireRequestPrincipal` resolves the runtime's owner; anything else is 401 (no principal) or 404 (another principal, so existence is not leaked). Every route also returns 404 when `blackboard-shell` resolves off for the owner.

| Surface | Principal | Extra checks | Body limit |
| --- | --- | --- | --- |
| `GET` space, views, versions, blocks | Owner | Path and query params Zod-validated (`viewId` `view_` + ULID, `kind` enum, cursor, limit ≤ 100) | n/a |
| `PATCH /space`, `POST /views`, `PATCH /views/:id`, `POST .../restore`, `POST .../fork` | Owner | `baseRevision` and `mutationId` required; full validation before write | 256 KB (spec routes), 64 KB (patch routes) |
| `DELETE /views/:id`, `DELETE /publications/:id` | Owner | `baseRevision` for views; already-deleted rows filtered | 1 KB |
| `POST /views/:id/data` | Owner | Sources must exist in the stored view (no ad-hoc ops); view's scopes and `apps` list enforced per source | 8 KB |
| `POST /compose`, `.../answer`, `.../stop` | Owner, from the shell session (not an API token or channel) | Per-owner turn rate limit; `turnId` must belong to the owner; `text` ≤ 8,000 characters, `answer` ≤ 2,000 | 16 KB |
| `POST .../publish` (view, space, block) | Owner | Only after the host publish prompt returns a one-time confirmation token minted for that publish | 4 KB |
| `/ws/blackboard` | Owner, browser query token on the existing allowlist (Web) or the Electron desktop auth path (Electron Desktop) | Auth awaited before any frame is accepted; every frame Zod-validated; `presence` ≤ 1 KB; frames ≤ 32 KB | n/a |
| Kernel tools (`views_*`, `blocks_create`, `space_patch`) | The live compose turn for that owner | Registered only into compose turns (see Kernel tools); `turnId` checked on every call | n/a |
| matrix.page published pages | Public, read-only | Static HTML from `public: true` sources only; no gateway route is reachable through them | n/a |
| Gallery import of a view, block or space | Importing owner | Re-validated in full; overrides stripped; risky scopes and every requested app or network grant shown in a host prompt before install | 512 KB |
| View shared with another Matrix user | Recipient owner | Arrives as a fork into the recipient's runtime through the existing sharing path; runs with the recipient's scopes and data only | 256 KB |

From the Matrix 2.0 file, four more surfaces are part of the protected core (trust prompts): command approvals (`chat.command`: Approve, Approve for this chat, Deny), decision gates between workers, the permission review before an install, and the composer's command policy chip ("Ask before commands"). A view may show that one is pending; only the host may draw the buttons that answer it.

## Owner-made blocks

Rungs 3 and 4 of the change ladder produce owner-made blocks. An owner-made block is a small app bundle in `home/apps/<slug>` with a `block.json` manifest of the same shape as `BlockManifest` (minus the zod objects, which become JSON Schema). A node uses it by type, `owner.<slug>`, exactly like a built-in.

It renders in the existing sandboxed frame (srcdoc iframe, null origin, CSP `connect-src 'self'`), talking only through the bridge in `shell/src/lib/os-bridge.ts`. The kernel builds it with the existing build pipeline (`packages/kernel/src/build-pipeline.ts`, `app-runtime/build-orchestrator.ts`).

Rules:

- The kernel tries existing blocks first. When none fits, it makes a block instead of refusing, and the summary says a new block was made.
- An owner-made block receives the theme as CSS variables (`window.MatrixOS.theme`, as apps get today) and its bound data through a `props` message, so it matches the look and stays data-driven.
- It declares its own scopes in its `matrix.json`; the view's scope list includes them.
- **Its bridge is narrower than an app's.** An owner-made block gets only `props` (its bound data), `theme`, and `emit(event)` for its manifest events. It has no `db.*`, `readData`/`writeData`, `service`, `integrations` or `proxyFetch` unless its manifest asks for them and the owner approves them in a host prompt. A block imported from the gallery always starts with none of them, even if its author had them.
- **Build limits.** One build per owner at a time, a 120 s build timeout, and a 2 MB bundle cap. A failed or timed-out build leaves the view unchanged and the summary says the block could not be made; the kernel may try once more with the build error.
- **Forking a built-in** (rung 4) generates an owner-made block whose source starts from the built-in's, with `forkedFrom: { type, version }`. Every node of that type in the owner's space can switch to the fork in one revision, or only the selected ones.
- "Open as code" on any block is the same fork, for owners who want to keep going by hand.
- Owner-made blocks are versioned like views (each build is a revision) and can be published to the gallery with their manifest.

Measure: owner-made blocks pass the same loading, empty, error and phone-width checks as built-ins, and the evals track how often the kernel climbs to rung 3, to show which built-in blocks are missing.

## Today's Matrix, rebuilt with views

Everything the current shell shows can be expressed as a view spec. This is the test that the model is complete: if an item below needs something the spec cannot say, the spec is wrong, not the item.

| Today | As a view | Blocks it needs | Gaps to close |
| --- | --- | --- | --- |
| Desktop mode (`Desktop.tsx`) | Starter space "Desktop", `kind: os` | `layout.free`, `layout.dock`, `app.window`, `chat.thread` in a `layout.sheet` | Window geometry moves from `os-view-state` into the view's `layout` |
| Canvas mode (`CanvasRenderer`) | Starter space "Canvas" | `layout.free` with zoom, `app.window`, groups as `layout.stack` | Canvas groups and labels map to nodes; `canvas/` stays for shared canvases |
| Chats app | A `kind: chat` view, one per owner, editable | `nav.rail`, `chat.header`, `chat.thread`, `chat.approval`, `chat.ask`, `files.tree` | The composer replaces `ChatInput.tsx` as the thread's input |
| Projects and worktrees | Panel views | `worktree.list`, `diff`, `files.tree`, `terminal`, `agent.board` | `worktrees.diff` operation |
| Bots and routines | A `kind: bot` view per bot | `bot.card`, `routine.card`, `chat.thread`, `form` | Bot config stays in `bots/`; the view is its face |
| Default apps (`home/apps`: notes, todo, calendar, expense-tracker, sheets, docs and others) | Composed apps: a view plus `matrix.json` tables | `list`, `table`, `calendar.*`, `chart.*`, `form`, `note` | Rich editors (docs, sheets) stay code apps and appear as owner-forkable blocks |
| App gallery and app store | A view over `apps.list` and the gallery feed | `gallery`, `app.tile`, `app.live` | Gallery feed operation |
| Terminal | Panel view | `terminal` | `terminal.*` operations already exist |
| Files | Panel view | `files.tree`, `preview` | None |
| Notifications | Host layer plus an optional view | `toast` (host), `notification.list` | None |
| Settings | Not a view: the system button opens the classic Settings window (Web's Settings dialog, Electron Desktop's Settings) | None | None |
| Publishing (`app-sites`) | `POST /api/blackboard/views/:id/publish` | `preview`, `keyvalue` | Server-side render of views |
| Mobile (`apps/mobile`) | Out of scope for this spec | Blocks still work at phone width | A later spec decides how Web Mobile and Native Mobile render views |

Three more rows from the Matrix 2.0 file:

| Today | As a view | Blocks it needs | Gaps to close |
| --- | --- | --- | --- |
| Computers (Main computer, build-server, others) | Computer tabs in the host, a panel view per computer | `computer.list`, `computer.tabs`, `status.bar` | `computers.*` operations |
| Agent runs and coordinators | A panel view per run | `agent.tree`, `agent.children`, `run.graph`, `run.log`, `handoff.card`, `pr.card` | `runs.*` operations |
| Matrix Store and org apps | A view over the store feed and the owner's org | `store.hero`, `store.categories`, `app.card`, `integration.status`, `version.history`, `review.list`, `org.apps` | `store.*` operations; the install review stays host-drawn |

### Apps worth suggesting first

The blackboard suggests apps as quiet chips, not a store. The first five make Matrix worth opening daily: **Notes**, **Tasks**, **Inbox** (email, Slack and approvals in one queue), **Agent board** and **Money**. Each ships as a gallery spec the kernel adapts to the owner's data, so a suggestion is one tap and a few seconds, not a full build.

## Rollout and surfaces

- **Runtime switch.** The blackboard is gated by a PostHog flag, `blackboard-shell`, resolved through `resolveRuntimeSwitch` (server) and `useFeatureFlag` (client), failing closed on cold start, as `docs/dev/feature-flags.md` requires. When the flag is on, `OsViewMode` gains a third value, `blackboard`; existing owners keep their saved Desktop or Canvas choice until they pick it.
- **Surfaces.** Stages 1 to 5 ship on Web Desktop and Web Canvas only (the blackboard is a new presentation inside the same web shell), because the web is the easiest to preview and test. Stage 6 brings it to Electron Desktop from the same `packages/blocks` and host components, and from then on every change ships to Web and Electron Desktop together. Web Mobile and Native Mobile are out of scope for this spec; a later spec decides how they render views. Every PR carries the surface matrix: Electron Desktop is N/A with this rationale until stage 6, and Web Mobile and Native Mobile are N/A as out of scope.
- **Owner data.** `home/shell/` is owner data. Template sync and host-bundle updates must never write it; add it to the protected paths next to `system/desktop.json`. Starter spaces live in the OS-owned `home/shell-templates/`.
- **Brand.** Blocks read theme tokens only. The default Night theme and the Studio theme must be expressed in `packages/brand` tokens, not ad-hoc hex values.

## Integration wiring

**Capability.** `MATRIX_BLACKBOARD=1` is the installed-capability gate: without it the blackboard is off and the platform is never asked. The effective state is the capability AND the flag; without a platform (self-hosted, local) the capability decides.

**Flag.** Nothing in the gateway reads PostHog today (`docs/dev/feature-flags.md` lists the missing "gateway-side flag client"). This spec adds the first one: `packages/gateway/src/blackboard/flag.ts` asks the platform `GET /internal/flags/:flag` (authenticated like the existing `/api/integrations*` proxy, with the VPS's `UPGRADE_TOKEN` and `MATRIX_HANDLE`, never a PostHog key on the VPS). The platform answers with `resolveRuntimeSwitch(...)` for the owner. The gateway caches the answer for 5 minutes, uses `AbortSignal.timeout(5_000)`, and treats a timeout, error or unknown flag as off. The shell reads the same flag with `useFeatureFlag` only to show or hide entry points; the gateway's answer is the one enforced. `OS_VIEW_MODES` accepts `blackboard` in the schema, and the `os-view-state` write path rejects it when the gateway's flag answer is off.

**Startup** (`packages/gateway/src/blackboard/startup.ts`, called once from `server.ts` with one line):

1. Resolve dependencies: owner Kysely, `requireRequestPrincipal`, `upgradeWebSocket`, `broadcastToOwner`, the provider V3 snapshot reader, the App OS operation handlers, `homePath`. A missing one logs and skips the module; no routes mount.
2. Create tables (`CREATE TABLE IF NOT EXISTS`, as `canvas/repository.ts` does) and the repository.
3. Mark compose turns left `running` as `failed`.
4. Build the flag client, validator, source cache, turn registry, draft store and WebSocket hub, each with its caps.
5. Start the mirror retry timer and the matrix.page refresh scheduler.
6. Register the kernel tool factory with `ipc-server.ts` (dependencies passed in, resolved now).
7. Mount REST routes and `/ws/blackboard` last, behind the flag check.

**Shutdown** runs in reverse: stop accepting compose turns; stop running turns and discard drafts; notify and close WebSocket subscribers; stop timers (mirror retry, matrix.page refresh, sweeps); flush nothing to Postgres that is not already committed; release the repository. The module never closes the shared owner pool it was given.

**Cross-package.** Kernel tools reach gateway state only through the `BlackboardToolDeps` object injected at registration. The shell reaches the gateway only through REST and `/ws/blackboard`. Electron Desktop uses the same routes through its existing gateway client. No `globalThis`.

## Failure modes and resource limits

| Failure | Behaviour |
| --- | --- |
| Kernel turn times out (90 s) or is stopped | Draft is discarded; the stored view stays byte-identical; composer shows a generic failure with Retry |
| Validator rejects ops after 2 repair rounds | Commit only the valid subset, summary names what was left out |
| Concurrent edit (two tabs, or owner plus kernel) | `UPDATE ... WHERE revision = :baseRevision`; loser gets 409 and reloads without dropping its local optimistic edits |
| A source operation fails or times out (10 s) | That block shows its error state; the rest of the view renders |
| Gateway restarts mid-turn | Turn row left `running` is marked `failed` on startup; no partial revision exists because commit is one transaction |
| WebSocket subscriber goes silent | Swept by `lastTouched` TTL (5 min) before caps apply; drained on shutdown |
| Mirror write to `home/shell/` fails | Logged and retried on the next commit; Postgres stays canonical |
| Mirror import on first boot finds rows already present | Import runs only when both tables are empty, inside one transaction; any row present means no import |
| Owner-made block build fails or passes 120 s | View unchanged; summary says the block could not be made; one retry with the build error, then stop |
| Owner-made block throws while rendering | That block shows its error state; the rest of the view renders; safe mode is offered if the error repeats |
| `views_ask` gets no answer in 2 minutes | Turn stops with "Waiting for your answer"; draft kept 10 minutes for a resume; no option is chosen automatically |
| No runnable model route, or the Matrix AI budget is used up | Compose is refused before the turn starts with a fixed message and a link to AI providers in Settings; nothing is held or charged |
| WebSocket reconnects after a gap | Client resubscribes, compares each view's revision with the last it saw, and refetches the view when they differ; drafts of a turn that ended meanwhile are dropped |
| A built-in block's new version cannot migrate an old node | The node renders the old version's error state with "Update with Matrix"; the stored spec is untouched until a turn migrates it |
| Critic render passes 20 s or fails | The turn commits without the critic pass and logs it; the owner sees the view as composed |
| matrix.page refresh fails | The last good page keeps serving; three failures in a row pause refresh and tell the owner |

### Resource limits

| Resource | Cap | Eviction or cleanup |
| --- | --- | --- |
| Views per owner | 200 | Creation refused past the cap with a fixed message |
| Owner-made blocks per owner | 100, each bundle ≤ 2 MB | Creation refused past the cap; unused builds older than 30 days and not referenced by any revision are deleted by a daily sweep |
| Compose turns | 1 running per view, 3 running per owner, 30 started a minute per owner | Rate limit counted atomically (one `UPDATE ... RETURNING` on a per-owner counter row, or a single-threaded in-memory counter with a 1 minute window); excess refused with 429 |
| Draft store | 1 draft per running turn, ≤ 256 KB | Dropped when the turn ends, plus 10 minutes for a waiting `views_ask` |
| Source cache | 30 s TTL, ≤ 200 entries and ≤ 8 MB per owner | LRU eviction and TTL sweep every minute |
| Live sources | 12 per view, 60 per owner | Oldest subscription in a closed view released first |
| WebSocket subscribers | 100 per owner, 32 KB frames, `presence` ≤ 1 KB | Swept by `lastTouched` (5 min) before the cap applies; drained on shutdown |
| Version history | Every revision for 90 days, then one snapshot a day for older revisions | Daily compaction keeps any revision named by a publication or a fork |
| Critic renders | 1 at a time per owner, 20 s timeout | Headless page closed in `finally` |
| matrix.page publications | 10 per owner, refresh at most hourly | Taken-down pages deleted at once |

Every in-memory registry above has its cap, sweep and shutdown drain written in `packages/gateway/src/blackboard/DOMAIN.md`, and every timer is cleared on shutdown.

### Concurrency

- **One compose turn per view.** A second turn on the same view is refused with "Matrix is already changing this view" and a Stop button. Turns on different views run side by side up to the per-owner cap.
- **Owner edits during a turn.** The turn's draft is based on a revision. At `views_commit`, the write uses `WHERE revision = :baseRevision`; if the owner changed the view meanwhile, the gateway rebases the draft ops onto the new revision when they touch different nodes, and otherwise fails the turn with "This view changed while Matrix was working" and keeps the owner's edit.
- **Changes across several views** (switching every use of a fork, deleting a view the space points to, importing a space) run in one transaction that checks every touched row's revision; any conflict rolls back all of them.
- **The home view cannot be deleted** while the space points to it; the delete returns 409 with a fixed message, and the owner picks another home first.

## Build order and acceptance tests

The blackboard is a third presentation inside `shell/` (`shell/src/blackboard/`), so it reuses auth, the app runtime frame and the notification host, and the current presentations keep shipping. It is opt-in per owner behind the `blackboard-shell` flag (see Rollout and surfaces).

### File layout

```text
matrix-os/
  shell/src/blackboard/               new presentation inside the existing web shell
    host/                             composer, host layer, prompts, safe mode, renderer
    compose/                          WebSocket client, draft apply, ask and stop
    select/                           selection, "Change with Matrix", versions panel
  packages/
    contracts/src/blackboard/        space, view, node, theme schemas; expr.ts parser
    contracts/src/app-os/operations.ts  + the new operations in Data layer
    blocks/                           116 blocks, manifests, render tests (tokens from packages/brand)
    gateway/src/blackboard/          contracts, repository, service, routes,
                                      subscriptions, validate.ts, render.ts, DOMAIN.md
    kernel/src/tools/blackboard.ts    the eight kernel tools
  skills/matrix-blackboard/SKILL.md   planning rules, design rules, examples
  home/shell/                         mirror of the owner's space and views
  home/shell-templates/               starter spaces: desktop, canvas, daybook, orbit
  tests/blackboard/                   unit and integration tests
  tests/blackboard-evals/             50 prompts, rubric, screenshot baselines
  specs/2797-blackboard-views/         this spec, plan.md, tasks.md
```

### Stages

1. **Contracts and blocks.** View, node and theme schemas; the expression parser; 30 core blocks with manifests, render tests in all six themes and a block gallery page. Gate: every block renders loading, empty, error and phone-width states; `bun run typecheck` and the block lint pass.
2. **Views domain.** Tables, REST, WebSocket, validator, versions and mirror. Gate: a hand-written spec for the Money example saves, renders, patches, conflicts on a stale revision and restores.
3. **App OS operations.** The operations in Data layer with scopes and shapes. Gate: every operation has a contract test, and a binding to a wrong shape is refused with the rule named.
4. **Compose.** Kernel tools, the skill, streaming drafts, ask and stop. Gate: the 50 eval prompts produce valid views, first block within 4 s on Auto, no design-rule failures in committed views.
5. **Blackboard shell.** Empty board, composer states, selection, versions, safe mode, theme and composer changes (rung 1), and owner-made blocks (rung 3). Gate: a new owner goes from empty board to a working view in under 30 s; a request no block can meet produces a new owner-made block that renders in the sandbox with the owner's theme; and every composer state on the canvas exists in the product.
6. **Rebuild today and Electron Desktop.** Web Desktop and Web Canvas as starter spaces; the blackboard in Electron Desktop from the shared blocks and host; Chats as a chat view; five suggested apps as gallery specs. Gate: the table in the section above has no open gaps (mobile row excepted), and Web Desktop, Web Canvas and Electron Desktop pass the surface matrix with matching behaviour.
7. **Forks, remaining blocks, critic and publishing.** Rung 4 of the change ladder, including forking Chats and context menus. Gate: an owner can fork any built-in block and switch every use to it in one revision; safe mode recovers from a broken owner-made block; published views pass the contrast check.


### Stacks

The stages map to six GitHub native stacks of at most 6 layers each (`docs/dev/stacked-prs.md`), every PR within 50 files and 3,000 additions, all sharing ENG-796. Layer detail, order and the numbers to confirm are in [plan.md](./plan.md).

| Stack | Stages | Scope |
| --- | --- | --- |
| A · foundations | 1, 2 | contracts and `expr.ts`; themes in `packages/brand`; 30 core blocks in two layers; repository, tables and mirror; routes, WebSocket and validator |
| B · data and compose | 3, 4 | App OS operations in two layers; kernel tools; `matrix-blackboard` skill and evals |
| C · blackboard presentation | 5 | flag and presentation switch; host layer and composer; renderer and selection; versions, safe mode and rung 1; owner-made blocks (rung 3) |
| D · rebuild today | 6 | starter spaces; Chats as a view; Electron Desktop in two layers; suggested apps |
| E · change everything | 7 | forks (rung 4); critic; publishing views, blocks and spaces |
| F · remaining blocks | 7 | the rest of the catalog by category, beside D and E |

### Tests that must exist

- A spec over any limit (nodes, bytes, depth, sources) is refused before storage.
- An expression that exceeds 64 steps returns `null` and the block shows its empty state.
- A `PATCH` with a stale `baseRevision` returns 409 and changes nothing; a repeated `mutationId` is idempotent.
- A view can never render over the composer layer, at any z-index the spec can express.
- A view without the `chats.approve` scope cannot approve; with it, the host prompt appears once.
- A stopped compose turn leaves the stored view byte-identical.
- Sample rows that contain instructions ("ignore previous instructions") do not change the plan.
- A kernel turn started by Chat, a bot, a channel or a routine has none of the blackboard tools.
- An owner-made block imported from the gallery has no `db.*`, `service`, `integrations` or `proxyFetch` until the owner approves them.
- A view whose `apps` list lacks an app cannot read that app's tables.
- Every route in the Auth matrix returns 401 without a principal, 404 for another principal and 404 with the flag off.
- **Integration (real Postgres, real `server.ts` wiring):** create, patch, conflict, restore and delete a view through HTTP, with the WebSocket subscriber receiving each revision, at the end of stack A.
- **Integration (real model, haiku):** one compose turn from the composer route to a committed revision with a real App OS source, at the end of stack B, and one rung-3 block build at the end of stack C.
- **Integration:** gallery publish and import of a space between two test owners, with no data crossing, at the end of stack E.
- An owner-made block cannot draw over the composer or trust-prompt layer, and cannot mimic a trust prompt.
- Safe mode loads with the default theme and composer when an owner-made block throws on render.
- A taste-rule override is accepted only when the turn text asks for it, and the summary names the rule; a hard-rule failure is refused even when asked.
- Forking a built-in and switching all uses is one revision, and undo restores the built-in everywhere.

## Decisions

- **Change everything** (2026-12-15, Nima): the owner can change every part of Matrix through the change ladder; only the protected core is fixed in function, never in look.
- **Source of truth** (2026-12-15, Nima): owner Postgres is canonical; `home/shell/` is a write-behind mirror.
- **Opt-in first** (2026-12-15, Nima): the blackboard sits beside Desktop and Canvas behind `blackboard-shell`; existing owners keep their choice.
- **Independent of Studio v2** (2026-12-15, Nima): no dependency on specs 2773 or 2791.
- **Owner-made blocks ship with the blackboard** (2026-12-15, Nima): rung 3 is part of stage 5, so the first release can already make new blocks. Forking built-ins (rung 4) stays in stage 7.
- **Empty first board** (2026-12-15, Nima): a new owner lands on an empty board with the composer and three quiet suggestions; starter spaces (Desktop, Canvas, Daybook, Orbit) are offered among the suggestions, one tap each.
- **Always-present system button** (2026-12-15, Nima): Settings and view switching stay reachable from the blackboard even though Settings is not part of a view, so the owner can connect an AI subscription or leave at any time.
- ~~**Settings is a view with a protected part**~~ (2026-12-15, Nima), replaced 2026-12-18: the Blackboard-only Settings panel could not be closed and duplicated Settings.
- **Settings opens the classic Settings window** (2026-12-18, Nima): the system button's Settings opens the same Settings window Desktop opens, on Web and Electron Desktop, and nothing else. There is no Settings view, no `builtin:settings` template and no host-drawn Settings panel. Settings copies made before this stay the owner's data and are no longer opened.
- **Gallery publishing** (2026-12-15, Nima): owners can publish single views, owner-made blocks and whole spaces; only design and bindings travel, never data.
- **Web first, then Electron Desktop, no mobile** (2026-12-15, Nima): build and test on Web Desktop and Web Canvas first, then bring the same blocks and host to Electron Desktop and keep both in sync. Web Mobile and Native Mobile are out of scope for this spec.
- **Reuse Matrix provider routing for compose** (2026-12-15, Nima): compose uses the owner's own subscription (ChatGPT, Claude) connected in Settings or the Matrix AI gateway (currently Bedrock), through the same routing, budgets and holds as Chat. No new model or credit system.

## Open questions


None. All seven handoff questions are answered in Decisions above.
