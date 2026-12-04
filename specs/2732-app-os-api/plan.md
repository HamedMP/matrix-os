# App OS API Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let owner-built Matrix apps call and subscribe to shell capabilities, with once-per-app approval for risky powers, proven by a live Terminal app.

**Architecture:** `packages/contracts` holds one registry of operations. The gateway checks trust, declaration and grant, then dispatches in process. Each host (Web, Electron main, Native Mobile) owns transport and the approval prompt; app code only sees `MatrixOS.os`.

**Tech Stack:** TypeScript strict, Zod 4, Hono, Vitest, React 19, Electron, Expo.

**Spec:** `specs/2732-app-os-api/spec.md` (read it with this plan)

**Ticket:** ENG-635. **Delivery:** one GitHub native stack, seven PRs. Task 2 (route coverage) is its own PR, `1b`, to keep PR 1 reviewable.

## Global Constraints

- TDD: failing test first, against production code. Each authorization test must fail when its check is removed.
- `import { z } from "zod/v4"`. Strict schemas at every boundary.
- New routes: `POST /api/app-os/call`, `GET /ws/app-os`, `GET|POST /api/app-grants`, `DELETE /api/app-grants/:app/:scope`. Nothing under `/api/bridge/`.
- Every mutating route, DELETE included, uses `bodyLimit`. Errors to clients are codes plus generic text.
- Limits: call request 256 KiB, reply 8 MiB, 30 s gateway and 35 s host deadline; 600 calls/min and 16 in flight per app, 64 overall; 8 streams per document, 32 overall; client frame 64 KiB; 1 MiB outbound buffer per stream; snapshot chunk 64 KiB; idle socket 90 s; grants file 64 KiB and 256 apps; prompt timeout 5 min; stream re-authorization every 5 s; `kernel.submit` 10/min per app.
- `server.ts` gains wiring calls only. Files stay under 500 lines where possible.
- No bare catch, no empty catch, no sync file I/O in handlers, caps on every Map/Set.
- Commits and PR titles are Conventional Commits. No attribution lines.
- The repo is public: describe the rule a change enforces, not how to get around its absence. Background is in ENG-635.

## Review Focus

1. An app reloads while its approval prompt is open: the answer must not reach the new document. (Task 7)
2. An app is replaced under the same slug while its prompt is open: the approval is refused. (Tasks 4, 7)
3. A terminal with a full 5 MiB scrollback, including multi-byte text split across chunks: text arrives intact. (Tasks 5, 6)
4. The owner revokes while a stream is busy: input stops within 5 s and the tab stays alive. (Task 5)
5. An app directory is deleted and recreated with the same slug: no inherited grant. (Task 3)
6. Two windows of one app ask for the same scope at once: one prompt, both continue. (Task 7)

## File Structure

| Path | Responsibility |
| --- | --- |
| `packages/contracts/src/app-os/scopes.ts` | Scopes, tiers, prompt copy, implication |
| `packages/contracts/src/app-os/operations.ts` | Operation registry and schemas |
| `packages/contracts/src/app-os/protocol.ts` | Call envelope, grant DTOs, stream frames, limits |
| `packages/contracts/src/app-os/client.ts` | `createMatrixAppOs(transport)` and its page-script source |
| `packages/contracts/src/app-os/index.ts` | Export `@matrix-os/contracts/app-os` |
| `tests/contracts/app-os-route-coverage/` | Route collector and classification |
| `packages/gateway/src/app-os/{trust,grant-store,authorize,admission,dispatch,routes,grant-routes}.ts` | Call path |
| `packages/gateway/src/terminal/tab-session.ts` | Transport-neutral terminal attach |
| `packages/gateway/src/app-os/{socket,terminal-stream,snapshot-chunks}.ts` | Stream path |
| `packages/gateway/src/server/app-os-routes.ts` | Composition and shutdown |
| `packages/ui/src/app-os/` | Shared prompt and revoke panel |
| `shell/src/lib/app-os-host.ts`, `desktop/src/main/embeds/native-app-os.ts`, `apps/mobile/lib/app-os-host.ts` | Hosts |
| `examples/apps/terminal-lite/` | Example app |

## Interfaces shared by every task

```ts
// scopes.ts
export const APP_OS_SCOPES: Record<AppOsScope, { tier: "ordinary" | "risky"; title: string; warning: string; includes?: AppOsScope[] }>;
export type AppOsScope = "terminal.list" | "terminal.observe" | "terminal.control" | "agents.run" | "apps.write"
  | "chats.read" | "chats.organize" | "chats.send" | "chats.approve" | "chats.delete"
  | "desktop.windows" | "desktop.replace" | "settings.write";
export const AppOsScopeSchema: z.ZodType<AppOsScope>;
export function appOsScopeSatisfied(held: readonly AppOsScope[], required: AppOsScope): boolean; // honours includes

// operations.ts
export type AppOsOperationName = "permissions.request" | "kernel.submit" | "terminal.tabs.list" | "terminal.events" | "terminal.tab.attach";
export const APP_OS_OPERATIONS: Record<AppOsOperationName, AppOsOperation>; // since, kind, target, input, output | event, send?
export function requiredAppOsScope(name: AppOsOperationName, input: unknown): AppOsScope; // attach: mode picks the scope

// protocol.ts
export type AppOsErrorCode = "invalid_request" | "undeclared" | "approval_required" | "denied" | "not_found" | "conflict" | "busy" | "too_large" | "unavailable";
export type AppOsCallRequest = { app: string; operation: string; input: unknown; installation?: string }; // optional only for os.describe
export type AppOsCallReply = { ok: true; result: unknown } | { ok: false; error: { code: AppOsErrorCode; message: string; scope?: AppOsScope; installation?: string } };
export type AppOsGrantRequest = { app: string; scope: AppOsScope; installation: string }; // installation: from approval_required
export type AppOsGrantList = { apps: { app: string; name: string; scopes: AppOsScope[] }[] };
// client -> server: open{id,operation,input} | data{id,frame} | close{id} | ping
// server -> client: ready | opened{id} | event{id,event} | chunk{id,seq,index,total,data} | closed{id,reason} | error{id,error} | pong

// client.ts
export interface AppOsTransport {
  call(operation: string, input: unknown): Promise<AppOsCallReply>;
  open(operation: string, input: unknown, handlers: { onEvent(e: unknown): void; onClose(reason: string): void }): Promise<{ send(frame: unknown): void; close(): void }>;
}
export function createMatrixAppOs(transport: AppOsTransport): MatrixAppOs;
export const MATRIX_APP_OS_SOURCE: string; // defines createMatrixAppOs for page scripts
```

Logical failures return HTTP 200 with `ok: false`, because Electron IPC and the
mobile bridge lose HTTP status. Authentication is 401/403 and an oversized body 413.

---

## PR 1: contracts (`feat(app-os): add the operation registry and route coverage`)

### Task 1: Registry, scopes, protocol and client

**Files:** create `packages/contracts/src/app-os/*`; modify `packages/contracts/package.json` (exports and imports), `vitest.config.ts` alias; amend `.specify/memory/constitution.md` (Principles VI and VIII, version 2.6.0, log entry); test `tests/contracts/app-os.test.ts`.

**Produces:** everything in "Interfaces shared by every task".

- [ ] **Step 1: Write failing tests** covering: `terminal.control` satisfies `terminal.observe` but not the reverse; attach `mode: "control"` requires `terminal.control`, `"observe"` requires `terminal.observe`; unknown input keys are rejected; Herdr refs are rejected by the attach schema; `kernel.submit` input is `{ context }` with `AppGenerateContextSchema`; chunk reassembly rejects gaps, duplicates and totals over the snapshot limit; every risky scope has a non-empty `warning`, and `terminal.control`'s warning is exactly `"This app will be able to run any command on your Matrix computer, with your full access."`.
- [ ] **Step 2: Run** `pnpm exec vitest run tests/contracts/app-os.test.ts`; expected: fails on the missing module.
- [ ] **Step 3: Implement.** The page-script source and `createMatrixAppOs` run the same test table, so they cannot drift.
- [ ] **Step 4: Run again**; expected: pass. **Step 5: Commit.**

### Task 2: Route coverage

**Files:** create `tests/contracts/app-os-route-coverage/{collect.ts,classification.ts,coverage.test.ts}`.

**Produces:** `collectClientRoutes(root: string): Promise<string[]>`; `ROUTE_CLASSIFICATION: Record<string, { exposed: AppOsOperationName } | { planned: 2 | 3 | 4 | 5 } | { notForApps: string }>`.

- [ ] **Step 1: Failing tests:** template segments normalize (`/api/chats/${id}/turns` -> `/api/chats/:p/turns`); an unclassified route fails and names the file; collecting zero routes fails; stale classifications fail; each `exposed` name exists in the registry.
- [ ] **Step 2: Run, see it fail. Step 3: Implement** with the TypeScript AST over `shell/src`, `desktop/src`, `apps/mobile`, `packages/ui/src`, excluding tests. Classify every current route from the spec's gap table. **Step 4: Pass. Step 5: Commit.**

---

## PR 2: gateway calls (`feat(app-os): authorize app calls and store approvals`)

### Task 3: Trust and grants

**Files:** create `packages/gateway/src/app-os/{trust.ts,grant-store.ts}`; move `resolveInstalledApp` and `isTrustedFirstParty` from `app-capabilities/policy.ts` into `trust.ts` and reuse them in `app-files/access.ts`; test `tests/gateway/app-os/grant-store.test.ts`, `trust.test.ts`.

**Produces:**
```ts
export interface AppOsApp { identity: string; name: string; declared: AppOsScope[]; binding: string }
export function resolveEligibleApp(homePath: string, app: string): Promise<AppOsApp | null>;
export interface AppOsGrantStore {
  scopes(app: AppOsApp): Promise<AppOsScope[]>;          // throws GrantsUnavailableError when malformed
  grant(app: AppOsApp, scope: AppOsScope): Promise<void>;
  revoke(identity: string, scope: AppOsScope): Promise<void>;
  list(): Promise<{ identity: string; scopes: AppOsScope[] }[]>;
  onChanged(listener: (identity: string) => void): () => void;
}
```
`binding` is the app directory's `ino:birthtimeNs`, so a recreated directory asks again.

- [ ] **Step 1: Failing tests** on a real temp directory: missing file means no grants; malformed file throws and is left byte-identical; 20 concurrent grants all persist; a recreated directory with the same slug holds nothing; editing files inside keeps the grant; the 257th app is refused; alias and slug resolve to one identity; imported, forked, hidden and shared apps resolve to null.
- [ ] **Step 2: See them fail. Step 3: Implement** with a promise-chain mutex and tmp-plus-rename. **Step 4: Pass**, along with existing `tests/gateway/app-capabilities` and app-files suites unchanged. **Step 5: Commit.**

### Task 4: Call route, grant routes, `apps.write`

**Files:** create `packages/gateway/src/app-os/{authorize,admission,dispatch,routes,grant-routes}.ts`, `packages/gateway/src/server/app-os-routes.ts`; modify `server.ts` (one call plus close), `server/route-inventory.ts`, `app-files/routes.ts`; test `tests/gateway/app-os/{call-routes,grant-routes}.test.ts`, `tests/gateway/app-files/apps-write.test.ts`.

**Produces:**
```ts
export function authorizeAppOs(deps, app: string, operation: string, input: unknown): Promise<{ ok: true; app: AppOsApp; scope: AppOsScope } | { ok: false; error: AppOsCallReply["error"] }>;
export function registerAppOs(app: Hono, deps: AppOsDeps): { close(): Promise<void> };
```
Order: owner principal (`isInteractiveOwnerPrincipal`, or the configured owner when self-hosted and not delegated), body limit, schema, admission, eligibility, declaration, grant, dispatch, output projection. Eligible apps count as having declared `agents.run` for `kernel.submit` only. `apps.write` must be listed in the manifest, next to `files`; the file-route test proves an app that did not declare it cannot obtain the grant.

- [ ] **Step 1: Failing tests:** each order step refuses with its exact code; `approval_required` carries the scope; a delegated run bearer gets 403 on every route; `POST /api/app-grants` refuses an ineligible app, an undeclared scope and an ordinary scope; `terminal.tabs.list` omits Herdr tabs and unknown fields; `kernel.submit` refuses the 11th call in a minute; an app with `files` writing `apps/x/matrix.json` gets `forbidden` and the file is unchanged, and with a grant succeeds; the same write to `docs/a.txt` still works.
- [ ] **Step 2: See them fail. Step 3: Implement. Step 4: Pass. Step 5: Commit.**

---

## PR 3: gateway streams (`feat(app-os): stream terminals to approved apps`)

### Task 5: Extract the terminal session, add the socket

**Files:** create `packages/gateway/src/terminal/tab-session.ts`, `packages/gateway/src/app-os/{socket,terminal-stream,snapshot-chunks}.ts`; modify `server/terminal-ws-routes.ts` (use the session), `auth.ts` (`/ws/app-os` in `WS_QUERY_TOKEN_PATHS`), `server/app-os-routes.ts`; test `tests/gateway/app-os/{socket,terminal-stream,snapshot-chunks}.test.ts`.

**Produces:**
```ts
export function createTerminalTabSession(deps: TerminalTabSessionDeps, request: TerminalTabRequest, sink: { send(frame: object): void; close(code?: number, reason?: string): void }): { receive(frame: TerminalTabClientFrame): void; close(): void };
export function splitSnapshot(frame: SnapshotFrame, maxBytes: number): AppOsChunk[];
```

- [ ] **Step 1:** Run the existing terminal socket suites and record the pass count. They must pass unmodified at the end.
- [ ] **Step 2: Extract** the session with no behavior change, run those suites, and **commit alone**.
- [ ] **Step 3: Failing socket tests:** app identity is fixed at connect; the 9th stream is refused; one slow stream closes with `overflow` while a sibling keeps receiving; a 5 MiB snapshot with multi-byte text reassembles exactly; revoking closes the stream within 5 s and the runtime tab stays alive; losing trust does the same; an idle socket is evicted at 90 s; `control` requests the exclusive lease, `observe` cannot send input; `terminal.events` filters Herdr refs; shutdown closes sockets before the runtime.
- [ ] **Step 4: Implement, pass, commit.**

### Task 6: Real-runtime attach test

**Files:** `tests/gateway/app-os/terminal-attach.integration.test.ts`, following the real-runtime lane used by existing terminal tests.

- [ ] Attach, send `printf 'app-os-%s\n' ok`, observe `app-os-ok`, detach, confirm `/ws/terminal/tab` still attaches to the same tab. Fails, never skips, when the runtime prerequisite is missing in its required lane. Commit.

---

## PR 4: web host (`feat(shell): host the App OS API with approval prompts`)

### Task 7: Bridge, prompt, `generate()` gating

**Files:** create `shell/src/lib/app-os-host.ts`, `packages/ui/src/app-os/{AppPermissionPrompt.tsx,AppPermissionsPanel.tsx,approval-queue.ts,index.ts}`; modify `shell/src/lib/os-bridge.ts` (expose `os`, route `generate`/`navigate`), `shell/src/components/AppViewer.tsx` (wiring only), `shell/src/components/Settings.tsx` (section `app-permissions`); test `tests/ui/app-os-approval.test.tsx`, `tests/shell/app-os-host.test.ts`, `tests/shell/app-os-generate.test.ts`.

**Produces:**
```ts
export function createApprovalQueue(deps: { ask(r: { app: string; name: string; scope: AppOsScope; installation: string; signal: AbortSignal }): Promise<boolean>; grant(r: AppOsGrantRequest): Promise<void>; timeoutMs: number }):
  { request(documentId: string, app: string, name: string, scope: AppOsScope, installation: string): Promise<"granted" | "denied">; disposeDocument(id: string): void };
export function createAppOsHost(options: { app: string; documentId: string; gatewayUrl: string; approvals: ApprovalQueue; getWsToken(): Promise<string | null> }): AppOsTransport & { dispose(): void };
```

- [ ] **Step 1: Failing tests:** two parallel requests for one scope show one prompt and both resolve; a reload while the prompt is open never grants to the new document; denial is remembered until the app is reopened; timeout denies; prompt text ignores anything the app sent; `generate()` sends no kernel message until `kernel.submit` is accepted and none when refused; `gatewayFetch` to `/api/app-os/call`, `/api/app-grants` and encoded variants is blocked; closing the window closes the socket.
- [ ] **Step 2: See them fail. Step 3: Implement** with existing `packages/ui` Dialog and Button and `SHELL_Z_INDEX`. **Step 4: Pass**, then `npx react-doctor@latest shell` and `bun run build:shell:production`. **Step 5: Commit.**

---

## PR 5: native hosts (`feat(app-os): add Electron Desktop and Native Mobile hosts`)

### Task 8: Electron Desktop

**Files:** create `desktop/src/shared/native-app-os.ts`, `desktop/src/main/embeds/native-app-os.ts`; modify `native-app-bridge.ts`, `desktop/src/preload/index.ts`, `desktop/src/main/index.ts`, `SettingsView.tsx` (reuse `AppPermissionsPanel`); test `tests/desktop/native-app-os.test.ts`.

Prompts use the main-process native dialog, because embedded app views draw above renderer UI.

- [ ] **Step 1: Failing tests:** the sender must be the registered main frame; streams die on navigation, sign-out and runtime switch; the token never enters preload; `generate()` sends no `app:generate` event before acceptance; a late approval after navigation is dropped. **Step 2: Fail. Step 3: Implement. Step 4: Pass** plus `bun run build:desktop`. **Step 5: Commit.**

### Task 9: Native Mobile

**Files:** create `apps/mobile/lib/app-os-host.ts`; modify `app-capability-bridge.ts`, `AppRuntimeFrame.tsx`, `app-preview/[app].tsx`, settings detail; test `apps/mobile/__tests__/app-os-host.test.ts`.

- [ ] **Step 1: Failing tests:** stale launch or document is refused; unmount closes streams; a chunked snapshot reassembles, and the page script needs no `TextEncoder` (native code already loads the contracts barrel, which does); the prompt names the verified catalog app. **Step 2: Fail. Step 3: Implement** with `Alert.alert`. **Step 4: Pass** `pnpm --dir apps/mobile exec jest --runInBand` and `tsc --noEmit`. **Step 5: Commit.**

---

## PR 6: example and guidance (`feat(app-os): add the example Terminal app and builder guide`)

### Task 10: Example app, docs, skill

**Files:** create `examples/apps/terminal-lite/` (Vite + React + xterm, `permissions: ["terminal.list", "terminal.control"]`), `docs/dev/app-os-api.md`; modify `skills/matrix/app-builder/SKILL.md`, `home/agents/knowledge/app-generation.md`, `docs/dev/app-capabilities.md`; test `tests/default-apps/terminal-lite.test.tsx`.

- [ ] **Step 1: Failing tests** with the real `createMatrixAppOs` over a fake transport: lists tabs, attaches on selection, renders output, shows a plain message for each error code and when `MatrixOS.os` is missing. **Step 2: Fail. Step 3: Implement. Step 4: Pass, build, react-doctor. Step 5: Commit.**

### Task 11: Live checks

- [ ] On a preview runtime with this stack, per surface: acceptance 1-9 from the spec, and direct `fetch` from app code to `/api/app-grants`, `/api/app-os/call` and `/api/terminal/workspaces` is refused. Record screenshots and a recording with `scripts/pr-evidence`. A surface that cannot be reached is reported as a blocker, never marked passed.

## Parallel execution

- Task 1 first. Then Tasks 2, 3+4, 5+6, 7, 8, 9 and 10 can run in separate worktrees branched from Task 1. Task 4 owns `server/app-os-routes.ts`; Task 5 adds to it after Task 4 lands. Task 8 reuses Task 7's panel and queue.
- The lead restacks the layers into order, so agents never rebase or push.
- The machine is shared and busy: at most four implementers at once, focused Vitest runs only, full suites in CI.

## Review gate for every PR

1. `bun run typecheck`, `bun run check:patterns`, focused tests.
2. `codex review --base <parent branch> -c model="gpt-6.2-sol"`. Fix or answer every finding with evidence, then re-run until no unresolved finding remains.
3. Greptile on the current head, per `AGENTS.md`.
4. Mark ready only when its live evidence exists, or the PR changes nothing a user can see.
