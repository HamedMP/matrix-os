# AGENTS.md

- Stack: TypeScript (strict, ES modules) on Node.js 24 in a pnpm workspace monorepo; Hono gateway, Next.js shell, PostgreSQL via Kysely, Zod 4, Vitest.
- Install: `pnpm install`
- Test: `bun run test`, or `pnpm exec vitest run <path>` for one file.
- Typecheck: `bun run typecheck`
- Write a failing test first, then make it pass.
- Use git worktrees for PRs.
