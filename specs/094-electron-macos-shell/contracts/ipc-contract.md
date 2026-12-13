# IPC Contract (renderer ↔ trusted core)

Every channel is zod-validated on BOTH sides (`desktop/src/main/ipc/contract.ts` is the single
schema source, imported by main + preload). Unknown or malformed messages are rejected and
logged (FR-081). The preload exposes exactly this surface via `contextBridge` as
`window.operator` — nothing else. The credential never crosses this boundary.

## Invoke channels (renderer → main, request/response)

| Channel | Request | Response | Notes |
|---|---|---|---|
| `auth:start-device-flow` | `{intent?: "sign-up" | "sign-in"}` | `{userCode, verificationUri, expiresIn}` | Electron Desktop main returns the matching Clerk approval URL; its renderer opens the system browser |
| `auth:poll` | `{}` | `{status: "pending"\|"authorized"\|"expired", profile?}` | profile = `{handle, userId}` — no token |
| `auth:status` | `{}` | `{signedIn, handle?, runtimeSlot, platformHost}` | |
| `auth:sign-out` | `{}` | `{ok}` | clears credential + embed partitions (FR-006) |
| `studio:device-id` | `{legacyDeviceId?}` | `{deviceId}` | The main renderer can read the installation UUID and offer one valid previous UUID during first initialization. Main owns subsequent reads and writes. |
| `studio:list-folders` | `{computerId:"local", path, includeHidden?, cursor?}` | Checked listing or typed refusal | Lists an installation-home directory with a bounded page. The empty path denotes home. The cursor is tied to the profile, directory and filter. |
| `studio:project-checkout-list` | `{}` | Accepted Local Projects or typed refusal | Lists Projects with a stored Local Home for this installation. |
| `studio:project-checkout-read` | `{projectId}` | Exact Local Project, checkout and target facts or typed refusal | Rechecks the stored checkout and its physical identity. |
| `studio:project-checkout-resolve` | `{computerId:"local", path}` | Canonical Local checkout ref and path or typed refusal | Verifies the path before registering the checkout. The Project enters the accepted list after the opened receipt. |
| `studio:project-checkout-opened` | `{projectId, computerId:"local", checkoutId}` | `{projectId, homeComputerId}` or typed refusal | Records the first accepted Home after checking the exact checkout, installation authority and main frame. |
| `app:get-version` | `{}` | `{version, source: {commit, ancestors} \| null}` | Native version and build-time Git source; full 40-character hashes, at most 256 ancestors; no credentials |
| `runtime:select` | `{slot: string(1-64)}` | `{ok}` | triggers socket teardown→rebuild broadcast |
| `state:get` | `{key: enum}` | JSON value | window/layout/appearance reads |
| `state:set` | `{key: enum, value (bounded)}` | `{ok}` | atomic write |
| `embed:open` | `{kind: "hosted-shell", bounds}` \| `{kind: "app", slug: string(1-64), bounds}` | `{embedId}` \| typed error | main performs handoff/token fetch |
| `embed:set-bounds` | `{embedId, bounds}` | `{ok}` | renderer reports panel rect |
| `embed:close` | `{embedId}` | `{ok}` | |
| `embed:retry-auth` | `{embedId}` | `{ok}` \| typed error | at most one auto retry happened already |
| `notify` | `{threadId, title(≤80), body(≤200), kind}` | `{ok}` | main coalesces per thread |
| `badge:set` | `{count: int 0-999}` | `{ok}` | dock badge |
| `shell:open-external` | `{url}` | `{ok}` | main allows only `https:` URLs whose origin is the active gateway origin or an explicit product/repo allowlist entry; scheme-only checks are insufficient |
| `update:check` | `{}` | `{status}` | no-op without feed |

## Event channels (main → renderer, one-way)

| Channel | Payload | Notes |
|---|---|---|
| `auth:changed` | `{signedIn, handle?}` | sign-in/out, credential expiry |
| `runtime:changed` | `{slot}` | after teardown completes |
| `embed:state` | `{embedId, state: "loading"\|"ready"\|"auth-required"\|"failed"}` | inline sign-in trigger (FR-061) |
| `notification:clicked` | `{threadId}` | deep-link focus (FR-071) |
| `update:available` / `update:ready` | `{version}` | background download, apply on relaunch |
| `window:focus-changed` | `{focused}` | notification suppression while focused |

## Validation & bounds

- All strings carry max lengths; bounds objects are `{x,y,width,height}` ints within
  [-16384, 16384]; arrays capped.
- `app:get-version.source` is captured from the checkout during the Electron build,
  not read from a user's Git repository at runtime. The renderer compares it with
  the running gateway's `/api/system/info.build.sha`. Native host bundles without
  a valid image SHA use `release.gitCommit` only when schema/kind are recognized
  and `release.version`, `version`, and explicit `runningVersion` all agree.
  Package/template `installedVersion` does not identify the running process.
  Equal sources are aligned;
  a cloud source in Desktop's ancestry is behind; other differing sources remain
  different without guessing their order. Missing or invalid provenance is unknown.
  The legacy protocol window is not evidence that two releases contain the same changes.
- `embed:open` is a discriminated union: `kind:"app"` requires a non-empty slug
  while `kind:"hosted-shell"` does not accept a slug. Missing app slugs are rejected
  by Zod at the IPC boundary before the embed manager can request an app token.
- `embed:*` channels accept only known `embedId`s issued by main (random ids, not guessable
  enumeration).
- `state:set` values are size-capped (64KB) and schema-checked per key.
- Failures return typed error categories (the same `AppError` enum as the renderer mapper);
  raw Error messages never cross the boundary.

## Network-layer contract (not IPC, but part of the trust design)

- Main injects `Authorization` header via `webRequest.onBeforeSendHeaders` ONLY for the
  renderer session AND only when the request origin equals the active gateway origin.
- Embed partitions never receive header injection; they authenticate via their own cookie jars
  (hosted shell) or session-token launch URLs (apps).
- CSP on the renderer: `default-src 'self'`, `connect-src 'self' <gateway-origin> ws(s)://<gateway-origin>`,
  no remote scripts.
