## Tech Stack

- **Runtime**: Node.js 24+, TypeScript 5.5+ strict, ES modules
- **AI**: Claude Agent SDK V1 `query()` + `resume`, Opus 5
- **Frontend**: Next.js 16 (`proxy.ts` replaces middleware, Turbopack, React Compiler, `cacheComponents`), React 19
- **Backend**: Hono (HTTP/WS gateway + channel adapters)
- **Database**: PostgreSQL via Kysely for platform, kernel durable state, social, app, and user data.
- **Validation**: Zod 4 (`zod/v4` import)
- **Testing**: Vitest, `@vitest/coverage-v8`
- **Package Manager**: pnpm (install), bun (run scripts) -- NEVER npm for installs or scripts; release automation may invoke the npm CLI only for npm OIDC trusted publication
- **npm in install tests**: the CLI install checks (`.github/workflows/cli-install-smoke.yml`, `packages/sync-client/scripts/validate-package-runners.mjs`) run `npm install`/`npm exec` on the packed `@finnaai/matrix` tarball inside throwaway prefixes and projects, because they verify what npm users receive. That is the only other allowed npm use; never use npm to install or run this repository's own dependencies.

## Mandatory Code Patterns

These patterns were identified as recurring defects across 4+ PRs (~317 unresolved review comments). Violations are the #1 source of bugs. Full analysis: `docs/dev/pr-review-analysis.md`

**Rule → enforcer** (`bun run check:patterns`; CI Pattern Scan runs it on every PR). When a reviewer repeats a rule that nothing enforces, add the enforcer and a row here in the same change.

| Rule | Enforced by `scripts/review/check-patterns.sh` |
| --- | --- |
| No bare/empty catch, no unread catch binding | §1 whole files in `packages/`, `shell/` `.ts`; §9 `swallowed-error`, added lines in all JS/TS |
| `fetch()` has `signal: AbortSignal.timeout(ms)` | §2 (`packages/`, `shell/` `.ts`) |
| No sync file I/O in request handlers | §5 |
| Request-principal helpers, not `getUserIdFromContext` | §8 |
| PR ≤ 50 files and ≤ 3000 additions (lockfile excluded) | §9 `pr-size` (CI `PR Size` job on every PR, docs-only included; default local run) |
| Do not grow source files past 2000 lines | §9 `large-file` fails; 1000-2000 lines and test suites warn |
| `bodyLimit`, Map/Set caps, path validation | warnings only: reviewer judgment |

Exceptions go on or above the line (file-level for `large-file`): `// pattern-allow <rule>: <reason> (expires YYYY-MM-DD, approved-by <human>)`. Expired ones fail.

### Atomicity

- **2+ related DB writes MUST use a transaction**. No exceptions. Like + counter, delete + cascade, insert + update are all multi-step.
- **Optimistic concurrency must be enforced in the write statement**. Pre-reading a revision inside a transaction is not enough under READ COMMITTED; include `WHERE revision = :baseRevision` on the `UPDATE` or take a row lock.
- **Use `ON CONFLICT` for idempotent upserts** instead of check-then-insert (TOCTOU race).
- **Unique-scope create flows must be idempotent server-side**. If a unique index defines the logical singleton, `INSERT ... ON CONFLICT ... DO NOTHING` and select the existing row; do not rely on a client pre-check.
- **Use `{ flag: 'wx' }` for exclusive file creates** instead of `existsSync` + `writeFile`.

### External Calls

- **Every `fetch()` to an external service MUST have `signal: AbortSignal.timeout(ms)`**. Default: 10s for APIs, 30s for file downloads. No external call may hang indefinitely.
- **Server-side fetches of user-controlled URLs must block SSRF**. Parse the URL, resolve DNS, and reject loopback, link-local, private, multicast, documentation, and internal ranges before calling `fetch()`.
- **Server-side fetches of user-controlled URLs must reject redirects** unless each redirected URL is revalidated. Use `redirect: "error"` for preview/health checks to avoid redirect-based SSRF.
- **DNS preflight is not DNS pinning**. If user-controlled server-side fetch remains hostname-based after validation, document the residual DNS-rebinding risk or use a dispatcher/agent that pins the resolved address.
- **Never expose provider names or raw error messages to clients**. Log the real error server-side, return a generic message. This includes Postgres errors, Twilio/ElevenLabs/OpenAI errors, filesystem paths, and Zod `.issues`.

### Input Validation

- **Use Hono `bodyLimit` middleware** on every mutating endpoint. Never check Content-Length after the body is already buffered.
- **DELETE is a mutating endpoint**. It still needs `bodyLimit`, even when the route normally ignores request bodies.
- **Validate and sanitize all user-supplied values** before using in file paths, SQL identifiers, or API URLs. Never `path.join()` unvalidated external input: use `resolveWithinHome` (gateway home paths) or `resolveWithinPrefix` (sync paths), and the `SAFE_SLUG` regex for identifiers.
- **Validate URL path params and query params at the route boundary** with Zod schemas before calling services. This includes IDs embedded in paths (`nodeId`, `canvasId`), scope filters, cursors, limits, and search strings.
- **Action endpoints need per-action payload schemas**. Use a Zod discriminated union keyed by `type`; do not accept a generic record and cast `action.payload as ...` in the service.
- **No wildcard CORS** (`Access-Control-Allow-Origin: *`). Use explicit origin allowlist.

### Resource Management

- **Every in-memory Map/Set MUST have a size cap and eviction policy**. No unbounded growth. Cap + LRU eviction or TTL-based cleanup.
- **Realtime subscriber registries need stale-connection eviction**, not only `onClose` cleanup. Network partitions can skip close handlers; sweep by `lastTouched`/TTL before enforcing caps.
- **Realtime subscriber registries need explicit shutdown drains**. On server shutdown, notify/clear subscribers before destroying dependencies used by authorization or broadcast paths.
- **Every temp file MUST have a cleanup policy** (TTL, max count, or explicit deletion after use).
- **Temp cleanup must be symlink-safe and recurring**. Use `lstat()` when sweeping attacker-named files, skip symlinks, schedule periodic cleanup, and clear timers on shutdown.
- **Long-lived Postgres/Kysely resources must be destroyed on gateway shutdown**. If a repository wraps a pool or Kysely instance, add it to the close path.
- **Only owners close shared DB pools/connections**. Transaction-scoped or dependency-injected repository wrappers must not call `pool.end()`/`destroy()` for resources they did not create.
- **`appendFileSync`/`writeFileSync` are banned in request handlers**. Use async `fs/promises` to avoid blocking the event loop.

### Error Handling

- **No bare `catch { return null }`**. Every catch must check error type -- DB connection failures and timeouts are not "not found."
- **No `catch { }` (empty catch) or `.catch(() => {})`**. At minimum, log the error.
- **Async store workflows must catch create/open/load failures at the orchestration boundary**. If a multi-step UI action creates data then opens/reloads it, set an error on any failed step and refresh summaries/cache when safe.
- **Misconfiguration is not not-found**. Missing server dependencies such as `homePath`, registries, provider config, or database handles should return a generic 5xx/503-style error, not a 404 that looks like user data is missing.
- **Do not throw raw `Response` objects from service/route helpers**. Use typed errors and one mapper so auth, validation, and server misconfiguration cannot masquerade as missing resources.
- **Client stores must allowlist/cap server error strings before showing them**. Even gateway-normalized errors can regress; UI state must fall back to a generic message for unknown, long, or provider/path/database-looking errors.
- **Health checks and reachability probes must return coarse booleans only**. Do not echo upstream status codes or provider/network details to clients after SSRF filtering.
- **Webhook handlers must return appropriate status codes** -- 200 only on success, 4xx/5xx on failure so providers retry correctly.
- **WebSocket broadcasts must isolate subscriber failures**. Wrap each per-subscriber send, log failures, and continue delivering to remaining subscribers.
- **WebSocket broadcasts must evict dead senders**. A failed send should remove that subscriber after the broadcast loop so future broadcasts do not retry known-dead sockets.
- **Async WebSocket subscription/auth setup must be awaited** before success messages are sent; failure paths should send a generic error best-effort and then close.
- **WebSocket message bodies need schema validation after JSON parsing**. Size and syntax checks are not enough; validate each frame type with bounded Zod schemas before storing or broadcasting payloads.

### Concurrency and UI State

- **Read-modify-write database operations must stay inside one transaction** or one targeted SQL update. Do not read outside a transaction and write inside a later transaction.
- **Single-entity JSONB patches should target the entity path when possible**. Avoid whole-document rewrites that conflict independent edits to different nodes/items; use `jsonb_set`/targeted SQL or document coarse locking and retry expectations.
- **Soft-deleted records should stay out of normal/export reads** unless the recovery/audit path explicitly documents why deleted data remains readable.
- **Delete paths should filter already-deleted records** (`deleted_at IS NULL`) so repeat deletes do not silently refresh tombstones and mask stale clients.
- **REST mutations that affect realtime documents must notify subscribers** after the write succeeds, using generic events that include the new revision and timestamp.
- **Browser WebSocket auth must support query-token paths explicitly**. Browsers cannot set `Authorization` headers on WebSocket upgrades; every authenticated browser WS route needs exact or pattern registration in the query-token allowlist.
- **Debounced saves must guard against active-document changes**. Conflict reloads should only reopen the document if it is still the active document when the save settles.
- **Debounced save conflicts must not silently discard optimistic local edits**. Keep the local document visible or provide explicit conflict resolution; do not replace user edits with the server version without a deliberate user action.
- **Destructive UI actions must catch request failures before clearing local state**. Delete/archive flows should only clear the active document after the server confirms success.
- **Export/download store actions need the same error handling as mutations**. Catch request failures, set safe error state, and return a null/error result instead of leaking unhandled rejections.
- **Shared client store state should be serializable** unless there is a strong reason otherwise. Prefer arrays or records over `Set`/`Map` in Zustand state.
- **Zustand selectors must not allocate fresh arrays/objects every render**. Select primitive/stable slices and derive filtered arrays with `useMemo` inside components.
- **Do not duplicate derived store logic in components**. Put shared filters/search derivations in a pure exported helper or store method, then reuse it from both tests/store and UI components.

### Wiring Verification

- **Every IPC tool must resolve its dependency at registration time**, not at call time. If a tool needs `callManager`, verify it's not `undefined` when the tool is registered.
- **Never use `globalThis` for cross-package communication**. Use dependency injection or typed IPC messages.
- **Read paths for persisted UI references must reconcile stale live-resource refs**. Terminal sessions, review loops, and similar runtime refs should be marked recoverable on main read paths instead of only during explicit recovery jobs.

## Project Structure

| Directory | What it is |
|-----------|------------|
| `packages/kernel/` | AI kernel -- Agent SDK, agents, hooks, SOUL, skills |
| `packages/gateway/` | Hono HTTP/WS gateway, channel adapters, cron |
| `packages/platform/` | Multi-tenant orchestrator (Clerk auth, per-user VPS provisioning and routing) |
| `packages/proxy/` | Shared API proxy, usage tracking |
| `packages/brand/` | Shared brand tokens/primitives consumed by shell auth/onboarding/billing UI |
| `packages/ui/` | Shared UI components |
| `shell/` | Next.js 16 desktop shell frontend |
| `apps/mobile/` | Expo/React Native mobile shell |
| `home/` | File system template (copied to `~/matrixos/` on first boot) |
| `specs/` | Architecture and feature specs |
| `tests/` | Vitest test suites |

## Running

```bash
bun run test              # unit tests
bun run test:watch        # Vitest watch mode
bun run test:integration  # integration tests (needs ANTHROPIC_API_KEY, uses haiku)
bun run test:coverage     # coverage report
bun run test:e2e          # end-to-end tests
bun run build:shell:production  # canonical production shell build (release-parity auth/shell build)
bun run build:desktop     # Electron desktop production build

bun run dev               # local dev: gateway + proxy + shell
bun run dev:gateway       # gateway only
bun run dev:shell         # shell only
bun run dev:mobile-shell  # browser shell forced into the mobile launcher/runtime
bun run dev:proxy         # proxy only
bun run dev:platform      # platform only
bun run dev:kernel        # kernel package only
bun run dev:desktop       # Electron desktop shell

bun run docker            # Legacy/local Docker dev only; not production customer runtime
bun run docker:full       # + proxy and platform
bun run docker:all        # + observability stack
bun run docker:multi      # + alice & bob multi-user
bun run docker:stop       # stop containers, preserve volumes
bun run docker:restart    # restart dev container
bun run docker:logs       # tail dev container logs
bun run docker:shell      # shell into container as matrixos user
bun run docker:build      # full rebuild (no cache)
```

