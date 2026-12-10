import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import {
  BrowserAgentAccessListResponseSchema, BrowserAgentAccessSchema, BrowserAgentAccessSetRequestSchema, BrowserAgentModeSetRequestSchema,
  BrowserDecideRequestSchema, BrowserPreapprovalListResponseSchema, BrowserPreapprovalRevokeRequestSchema, BrowserRunControlRequestSchema,
  BrowserRunSchema, BrowserRunsListRequestSchema, BrowserRunsListResponseSchema, BrowserRunStepsRequestSchema, BrowserRunStepsResponseSchema,
  BrowserStreamOpenRequestSchema, BrowserStreamOpenResponseSchema,
  BrowserPreferencesSchema, BrowserPreferencesSetRequestSchema, BrowserSettingsResponseSchema,
} from "@matrix-os/contracts/browser-runs";

/**
 * Agent browser use (spec 2787 browser-use.md §Security architecture). Reading runs and steps and
 * stopping a run can be granted to a token; taking control, answering a risky step, changing agent access
 * and revoking pre-approvals are owner-session only (input to a signed-in profile, human approvals).
 */
export const SCOPES = {
  "browser.read": { tier: "ordinary", title: "See your agents' browser runs and steps", warning: "" },
  "browser.write": {
    tier: "risky", title: "Stop your agents' browser runs",
    warning: "This app will be able to stop any agent that is using a browser on your computers.",
  },
  "browser.control": {
    tier: "risky", humanOnly: true, title: "Control agent browsers and answer their risky steps",
    warning: "Only you can take control of an agent's browser, approve its risky steps or change where agents may browse.",
  },
} as const satisfies Record<string, AppOsScopeDefinition>;

const RunId = z.strictObject({ runId: BrowserRunControlRequestSchema.shape.runId });
const ComputerId = z.strictObject({ computerId: BrowserAgentAccessSchema.shape.computerId });

export const OPERATIONS = {
  "browser.runs.list": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.read", input: BrowserRunsListRequestSchema, output: BrowserRunsListResponseSchema },
  "browser.runs.get": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.read", input: RunId, output: BrowserRunSchema },
  "browser.runs.steps": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.read", input: BrowserRunStepsRequestSchema, output: BrowserRunStepsResponseSchema },
  "browser.runs.stop": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.write", input: BrowserRunControlRequestSchema, output: BrowserRunSchema },
  "browser.runs.takeControl": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.control", input: BrowserRunControlRequestSchema, output: BrowserRunSchema },
  "browser.runs.handBack": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.control", input: BrowserRunControlRequestSchema, output: BrowserRunSchema },
  "browser.runs.decide": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.control", input: BrowserDecideRequestSchema, output: BrowserRunSchema },
  "browser.stream.open": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.control", input: BrowserStreamOpenRequestSchema, output: BrowserStreamOpenResponseSchema },
  "browser.agentAccess.get": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.read", input: ComputerId, output: BrowserAgentAccessSchema },
  "browser.agentAccess.list": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.read", input: z.strictObject({}), output: BrowserAgentAccessListResponseSchema },
  "browser.agentAccess.set": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.control", input: BrowserAgentAccessSetRequestSchema, output: BrowserAgentAccessSchema },
  "browser.agentAccess.setMode": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.control", input: BrowserAgentModeSetRequestSchema, output: BrowserAgentAccessListResponseSchema },
  "browser.preapprovals.list": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.read", input: z.strictObject({}), output: BrowserPreapprovalListResponseSchema },
  "browser.preapprovals.revoke": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.control", input: BrowserPreapprovalRevokeRequestSchema, output: BrowserPreapprovalListResponseSchema },
  "browser.settings.get": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.read", input: z.strictObject({}), output: BrowserSettingsResponseSchema },
  "browser.settings.set": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "browser.control", input: BrowserPreferencesSetRequestSchema, output: BrowserPreferencesSchema },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

const read = ["app", "view", "token"] as const;
export const BINDINGS = {
  "browser.runs.list": { title: "List agent browser runs", stability: "beta", grantableTo: read, http: true },
  "browser.runs.get": { title: "Show an agent browser run", stability: "beta", grantableTo: read, http: true },
  "browser.runs.steps": { title: "List a browser run's steps", stability: "beta", grantableTo: read, http: true },
  "browser.runs.stop": { title: "Stop an agent browser run", stability: "beta", grantableTo: ["token"], http: true },
  "browser.runs.takeControl": { title: "Take control of an agent's browser", stability: "beta", grantableTo: [], http: true },
  "browser.runs.handBack": { title: "Hand a browser back to the agent", stability: "beta", grantableTo: [], http: true },
  "browser.runs.decide": { title: "Answer a risky browser step", stability: "beta", grantableTo: [], http: true },
  "browser.stream.open": { title: "Watch an agent browser run live", stability: "beta", grantableTo: [], http: true },
  "browser.agentAccess.get": { title: "Show agent browser access on a computer", stability: "beta", grantableTo: read, http: true },
  "browser.agentAccess.list": { title: "List agent browser access on every computer", stability: "beta", grantableTo: read, http: true },
  "browser.agentAccess.set": { title: "Allow or block agent browsing on a computer", stability: "beta", grantableTo: [], http: true },
  "browser.agentAccess.setMode": { title: "Choose when agents ask before browsing steps", stability: "beta", grantableTo: [], http: true },
  "browser.preapprovals.list": { title: "List routine browser pre-approvals", stability: "beta", grantableTo: read, http: true },
  "browser.preapprovals.revoke": { title: "Revoke a routine's browser pre-approvals", stability: "beta", grantableTo: [], http: true },
  "browser.settings.get": { title: "Show browser profiles and preferences", stability: "beta", grantableTo: read, http: true },
  "browser.settings.set": { title: "Change browser routing and download preferences", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
