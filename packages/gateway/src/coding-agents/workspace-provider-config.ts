import { z } from "zod/v4";
import type { SupportedAgent } from "../agent-launcher.js";
import { codexExecutableFromEnv } from "./codex-executable.js";

/** Terminal-session and JSON-stream coding agents, plus Antigravity's confined ACP adapter. */
export const WorkspaceProviderIdSchema = z.enum(["claude", "codex", "pi", "opencode", "antigravity"]);
export type WorkspaceProviderId = z.infer<typeof WorkspaceProviderIdSchema>;
const WorkspaceProviderAgentsSchema = z.array(WorkspaceProviderIdSchema)
  .max(5)
  .superRefine((agents, ctx) => {
    if (agents.some((agent, index) => agents.indexOf(agent) !== index)) {
      ctx.addIssue({ code: "custom", message: "Duplicate provider" });
    }
  });
const ExplicitWorkspaceProvidersSchema = z.string()
  .max(64)
  .transform((value) => value.trim() === "" ? [] : value.split(",").map((agent) => agent.trim()))
  .pipe(WorkspaceProviderAgentsSchema);

interface WorkspaceProviderEnvironment {
  [key: string]: string | undefined;
  MATRIX_CODING_AGENTS_WORKSPACE_PROVIDER?: string;
  MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS?: string;
  MATRIX_NODE_PREFIX?: string;
}

export function resolveWorkspaceProviderRuntime(
  environment: WorkspaceProviderEnvironment,
): { agents: SupportedAgent[]; antigravity: boolean; codexExecutable: string | undefined } {
  const providers = configuredWorkspaceProviders(environment);
  const agents = providers.filter((provider): provider is SupportedAgent => provider !== "antigravity");
  return {
    agents,
    antigravity: providers.includes("antigravity"),
    codexExecutable: agents.includes("codex")
      ? codexExecutableFromEnv(environment)
      : undefined,
  };
}

export function configuredWorkspaceProviderAgents(
  environment: WorkspaceProviderEnvironment,
): SupportedAgent[] {
  return configuredWorkspaceProviders(environment)
    .filter((provider): provider is SupportedAgent => provider !== "antigravity");
}

function configuredWorkspaceProviders(
  environment: WorkspaceProviderEnvironment,
): WorkspaceProviderId[] {
  const explicit = environment.MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS;
  if (explicit !== undefined) {
    const parsed = ExplicitWorkspaceProvidersSchema.safeParse(explicit);
    if (!parsed.success) {
      throw new Error("Invalid coding-agent workspace provider configuration");
    }
    return parsed.data;
  }

  const legacy = environment.MATRIX_CODING_AGENTS_WORKSPACE_PROVIDER;
  if (legacy === undefined || legacy === "0") return [];
  if (legacy === "1") return ["codex"];
  throw new Error("Invalid coding-agent workspace provider configuration");
}
