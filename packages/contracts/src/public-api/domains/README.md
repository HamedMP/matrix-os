# Domain operations (WS-2 registry, spec 2773)

A workstream adds its public operations here, on its own branch, without waiting for WS-2:

1. Create `packages/contracts/src/public-api/domains/<domain>.ts`:

```ts
import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import { WaitlistJoinRequestSchema, WaitlistEntrySchema } from "#growth/waitlist"; // your own schemas

export const SCOPES = {
  "growth.read": { tier: "ordinary", title: "See your waitlist and credit", warning: "" },
  "growth.write": { tier: "risky", title: "Join or leave the waitlist", warning: "…", humanOnly: true },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "growth.joinWaitlist": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "growth.write",
    input: WaitlistJoinRequestSchema,   // must be a strict object
    output: WaitlistEntrySchema,
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

export const BINDINGS = {
  "growth.joinWaitlist": { title: "Join the waitlist", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
```

2. Add one line to each block of `domains/index.ts` (import, `...<domain>.SCOPES`, `...<domain>.OPERATIONS`, `...<domain>.BINDINGS`).
3. Run `bun scripts/gen-openapi.mjs` and commit `packages/client/openapi/matrix-os.v1.json`.
4. Serve it: gateway ops `registerOperationHandler(op, fn)` (`packages/gateway/src/public-api/operation-handlers.ts`);
   platform ops `registerPlatformOperationHandler(op, fn)` (`packages/platform/src/public-api/operation-handlers.ts`).
5. Use it: `client.<domain>.<verb>(input)` appears on `createMatrixClient(...)` (and `client.computer(slot)` for gateway ops).

Rules: names `<domain>.<verb>` in dots; scopes `<domain>.<verb>`; `*.approve`, `*.install`, billing writes and token
management are `humanOnly: true`; `stable` ops need `cli` or `cliExempt`; errors use the App OS codes only
(`invalid_request`, `denied`, `not_found`, `conflict`, `busy`, `too_large`, `unavailable`, …) — put finer states in
the result shape, never in an error string. `tests/public-api/bindings.test.ts` checks the table.
