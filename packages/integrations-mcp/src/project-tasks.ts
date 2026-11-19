import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  createProjectTaskHttpClient, ProjectTaskClientError, resolveProjectSlug, type ProjectTaskSession,
} from "@matrix-os/contracts/project-task-client";
import { ProjectIdSchema, TaskIdSchema } from "@matrix-os/contracts/project-tasks";
import { gatewayAuthHeaders, type GatewayFetcher } from "../../kernel/dist/tools/integrations.js";
import { projectTaskToolDefinitions } from "../../kernel/dist/tools/project-tasks.js";

/**
 * The project board tools on the integrations MCP server. A run started for a
 * task carries MATRIX_PROJECT_ID (and MATRIX_TASK_ID); its tools then stay in
 * that project. The gateway sets the actor from the run's token.
 */
export function registerProjectTaskTools(
  server: McpServer,
  fetcher: GatewayFetcher = fetch,
  options: { readOnly?: boolean; env?: NodeJS.ProcessEnv } = {},
): void {
  const env = options.env ?? process.env;
  const client = createProjectTaskHttpClient({
    baseUrl: env.GATEWAY_URL ?? "http://localhost:4000",
    headers: gatewayAuthHeaders,
    fetch: async (url, init) => {
      const response = await fetcher(url, init);
      // Bounded reads need a streaming body; a non-standard response is refused.
      if (!(response instanceof Response)) throw new ProjectTaskClientError("unavailable");
      return response;
    },
  });
  let pending: Promise<ProjectTaskSession> | undefined;

  async function session(): Promise<ProjectTaskSession | null> {
    const projectId = env.MATRIX_PROJECT_ID;
    if (projectId === undefined || projectId === "") return null;
    // A malformed binding must never widen the session to every project.
    if (!ProjectIdSchema.safeParse(projectId).success) throw new ProjectTaskClientError("task_forbidden");
    const taskId = env.MATRIX_TASK_ID && TaskIdSchema.safeParse(env.MATRIX_TASK_ID).success ? env.MATRIX_TASK_ID : undefined;
    pending ??= resolveProjectSlug(client, projectId).then(
      (projectSlug) => ({ projectId, projectSlug, ...(taskId ? { taskId } : {}) }),
      (error: unknown) => { pending = undefined; throw error; },
    );
    return pending;
  }

  for (const definition of projectTaskToolDefinitions({ client, session }, { readOnly: options.readOnly === true })) {
    server.registerTool(
      definition.name,
      { description: definition.description, inputSchema: definition.schema, annotations: definition.annotations },
      async (input: unknown) => definition.handler(input),
    );
  }
}
