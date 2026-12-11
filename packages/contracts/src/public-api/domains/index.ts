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
import * as academy from "#public-api/domains/academy";
import * as agentsMission from "#public-api/domains/agents-mission";
import * as browserRuns from "#public-api/domains/browser-runs";
import * as computeNodes from "#public-api/domains/compute-nodes";
import * as setupImport from "#public-api/domains/setup-import";
import * as rabbits from "#public-api/domains/rabbits";
import * as studioRail from "#public-api/domains/studio-rail";
import * as studioAttention from "#public-api/domains/studio-attention";
import * as studioUi from "#public-api/domains/studio-ui";
import * as studioSpaces from "#public-api/domains/studio-spaces";
import * as computerIdentity from "#public-api/domains/computer-identity";
import * as rabbitEmployees from "#public-api/domains/rabbit-employees";
import * as tasks from "#public-api/domains/tasks";
import * as schedules from "#public-api/domains/schedules";
import * as agentResume from "#public-api/domains/agent-resume";
import * as brain from "#public-api/domains/brain";

export const DOMAIN_SCOPES = {
  // ...growth.SCOPES,
  ...mcp.SCOPES,
  ...agents.SCOPES,
  ...academy.SCOPES,
  ...agentsMission.SCOPES,
  ...browserRuns.SCOPES,
  ...computeNodes.SCOPES,
  ...setupImport.SCOPES,
  ...rabbits.SCOPES,
  ...studioRail.SCOPES,
  ...studioAttention.SCOPES,
  ...studioUi.SCOPES,
  ...studioSpaces.SCOPES,
  ...computerIdentity.SCOPES,
  ...rabbitEmployees.SCOPES,
  ...tasks.SCOPES,
  ...schedules.SCOPES,
  ...agentResume.SCOPES,
  ...brain.SCOPES,
} as const satisfies Record<string, AppOsScopeDefinition>;

export const DOMAIN_OPERATIONS = {
  // ...growth.OPERATIONS,
  ...mcp.OPERATIONS,
  ...agents.OPERATIONS,
  ...academy.OPERATIONS,
  ...agentsMission.OPERATIONS,
  ...browserRuns.OPERATIONS,
  ...computeNodes.OPERATIONS,
  ...setupImport.OPERATIONS,
  ...rabbits.OPERATIONS,
  ...studioRail.OPERATIONS,
  ...studioAttention.OPERATIONS,
  ...studioUi.OPERATIONS,
  ...studioSpaces.OPERATIONS,
  ...computerIdentity.OPERATIONS,
  ...rabbitEmployees.OPERATIONS,
  ...tasks.OPERATIONS,
  ...schedules.OPERATIONS,
  ...agentResume.OPERATIONS,
  ...brain.OPERATIONS,
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

export const DOMAIN_BINDINGS = {
  // ...growth.BINDINGS,
  ...mcp.BINDINGS,
  ...agents.BINDINGS,
  ...academy.BINDINGS,
  ...agentsMission.BINDINGS,
  ...browserRuns.BINDINGS,
  ...computeNodes.BINDINGS,
  ...setupImport.BINDINGS,
  ...rabbits.BINDINGS,
  ...studioRail.BINDINGS,
  ...studioAttention.BINDINGS,
  ...studioUi.BINDINGS,
  ...studioSpaces.BINDINGS,
  ...computerIdentity.BINDINGS,
  ...rabbitEmployees.BINDINGS,
  ...tasks.BINDINGS,
  ...schedules.BINDINGS,
  ...agentResume.BINDINGS,
  ...brain.BINDINGS,
} as const satisfies Record<string, PublicApiBinding>;
