# 0001 Foundation of the 2.0 workspace

Status: proposed by the orchestrator on 2026-12-14; Hamed to confirm.

## Decisions

- **Location**: `v2/` in the main repository, merged to `main` through small PRs. Its own pnpm
  workspace, `AGENTS.md` and agent settings, so agents started in `v2/` do not load the 1.x rules.
- **Package manager and tools**: pnpm 12 with a 7-day release delay. Vite+ (`vp`) for dev, build,
  tests (Vitest), lint (Oxlint + `@shadcn/lint`), format (Oxfmt) and packing Electron main. TypeScript 7.
  Node 24 runs `.ts` scripts directly; no Bun.
- **UI stack**: React 19 with the React Compiler, TanStack Router (hash history, same in web and Electron),
  Tailwind 4, shadcn on Base UI, lucide icons, Geist. AI Elements for chat when the chat screen lands.
- **Desktop**: Electron 45, sandboxed renderer, one typed preload bridge (`window.matrixDesktop`).
  The renderer is the web app; it never imports Node or Electron.
- **Design system**: `DESIGN.md` (Google design.md format) is the source of truth; `scripts/ds-theme.ts`
  generates the Tailwind theme; every component has a `.meta.ts`; `scripts/ds-validate.ts` and
  `@shadcn/lint` enforce it after every agent edit and in CI.
- **Fine tuning**: DialKit, dev-only, drives the design tokens live. Values are written back to `DESIGN.md`.
- **Data first on fake data**: screens run on `@mos/client/simulated` until their contract is approved.

## Storage (open, needs Hamed)

- **On each computer (matrix-core)**: SQLite, owned by matrix-core (Rust). It is the most deployed
  database there is, works with no server, survives crashes with WAL, and keeps sessions, inbox and
  event log available when nothing else runs. Vector search at personal scale works with `sqlite-vec`.
- **Matrix Cloud** (accounts, registry, relay, billing): Postgres 18.
- **Apps and teams that need it**: an owner-controlled Postgres with pgvector, opt-in per workspace.
- This needs a constitution amendment, because 1.x allows only Postgres.
