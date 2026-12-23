import { MANAGED_INTEGRATIONS, type ManagedWriteAuthorization } from "@matrix-os/contracts/managed-integrations";
import { POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";
import { z } from "zod/v4";
import type { CustomMcpProjectionTool, CustomMcpTool } from "./types.js";

const actions = MANAGED_INTEGRATIONS[POSTHOG_OAUTH_SERVICE_ID]!.actions;

export interface PostHogCorePlanner {
  availableManagedActions(serviceId: string, tools: CustomMcpTool[], authorization: ManagedWriteAuthorization): string[];
  planManagedOAuthAction(serviceId: string, actionId: string, params: Record<string, unknown> | undefined,
    tools: CustomMcpTool[], authorization: ManagedWriteAuthorization): {
      toolName: string;
      arguments: Record<string, unknown>;
      projectId?: number;
    };
}

export function postHogCoreAction(actionId: string) {
  return Object.hasOwn(actions, actionId) ? actions[actionId] : undefined;
}

export function isPostHogCoreWrite(actionId: string, projection: readonly CustomMcpProjectionTool[]): boolean {
  const action = postHogCoreAction(actionId);
  return action?.risk === "write" && projection.some(tool => tool.enabled && action.tools.includes(tool.name));
}

export function postHogCoreTools(actionIds: readonly string[]): CustomMcpTool[] {
  return actionIds.flatMap(name => {
    const action = postHogCoreAction(name);
    if (!action) return [];
    return [{ name, description: action.description, enabled: true,
      approval: action.risk === "write" ? "always_ask" : "allow",
      inputSchema: z.toJSONSchema(action.schema, { io: "input" }) }];
  });
}
