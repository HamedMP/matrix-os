import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";

/**
 * Domain operations (spec 2773 S7, A1). Each workstream owns one file,
 * `domains/<domain>.ts`, exporting `SCOPES`, `OPERATIONS` and `BINDINGS`
 * (see `domains/README.md`). This index adds ONE spread line per domain to
 * each aggregate below; nothing else in the registry changes.
 */
// Domain imports, one line each:
// import * as growth from "#public-api/domains/growth";
import * as mcp from "#public-api/domains/mcp";
import * as agents from "#public-api/domains/agents";
import * as computeNodes from "#public-api/domains/compute-nodes";
import * as setupImport from "#public-api/domains/setup-import";

export const DOMAIN_SCOPES = {
  // ...growth.SCOPES,
  ...mcp.SCOPES,
  ...agents.SCOPES,
  ...computeNodes.SCOPES,
  ...setupImport.SCOPES,
} as const satisfies Record<string, AppOsScopeDefinition>;

export const DOMAIN_OPERATIONS = {
  // ...growth.OPERATIONS,
  ...mcp.OPERATIONS,
  ...agents.OPERATIONS,
  ...computeNodes.OPERATIONS,
  ...setupImport.OPERATIONS,
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

export const DOMAIN_BINDINGS = {
  // ...growth.BINDINGS,
  ...mcp.BINDINGS,
  ...agents.BINDINGS,
  ...computeNodes.BINDINGS,
  ...setupImport.BINDINGS,
} as const satisfies Record<string, PublicApiBinding>;
