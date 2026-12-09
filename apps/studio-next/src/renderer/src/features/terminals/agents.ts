import { z } from "zod/v4";
import { joinGatewayPath } from "@/platform/gateway-path";
import { currentBearer } from "@/platform/client";

/**
 * Harnesses a terminal can start (Figma 25.1 `3127:74396`): what the computer reports
 * installed (`GET /api/agents`), how to launch each one, and the visible npm install
 * that runs in a terminal tab on the runtime prefix when one is missing.
 */

export interface HarnessInfo { id: string; label: string; command: string; installPackage: string | null; installFlags?: string[] }

/** Known harnesses in Figma order; the computer's list decides which show and their state. */
export const HARNESSES: readonly HarnessInfo[] = [
  { id: "claude", label: "Claude", command: "claude", installPackage: "@anthropic-ai/claude-code@latest" },
  { id: "codex", label: "Codex", command: "codex", installPackage: "@openai/codex@latest" },
  { id: "opencode", label: "OpenCode", command: "opencode", installPackage: "opencode-ai@latest" },
  { id: "pi", label: "Pi", command: "pi", installPackage: "@earendil-works/pi-coding-agent@1.6.0", installFlags: ["--ignore-scripts"] },
  { id: "hermes", label: "Hermes", command: "hermes", installPackage: null },
];

const AgentsSchema = z.object({
  agents: z.array(z.object({
    id: z.string().max(40),
    command: z.string().max(80).optional(),
    displayName: z.string().max(80).optional(),
    installState: z.enum(["installed", "missing", "unknown"]).optional(),
    installed: z.boolean().nullable().optional(),
  })).max(50),
});

export type InstallState = "installed" | "missing" | "unknown";
export interface HarnessState extends HarnessInfo { state: InstallState }

/** The harnesses with this computer's install state. Unknown when the computer can't say. */
export async function listHarnesses(base: string): Promise<HarnessState[]> {
  const response = await fetch(base ? joinGatewayPath(base, "/api/agents") : "/api/agents", {
    headers: { authorization: `Bearer ${await currentBearer()}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`agents ${response.status}`);
  return harnessStates(await response.json());
}

/** Parses `/api/agents` and keeps the harnesses Studio knows, in Figma order. */
export function harnessStates(json: unknown): HarnessState[] {
  const { agents } = AgentsSchema.parse(json);
  return HARNESSES.filter((harness) => agents.some((agent) => agent.id === harness.id)).map((harness) => {
    const agent = agents.find((candidate) => candidate.id === harness.id)!;
    const state: InstallState = agent.installState ?? (agent.installed === true ? "installed" : agent.installed === false ? "missing" : "unknown");
    return { ...harness, state };
  });
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** The install, printed first so the person sees what runs (CLAUDE.md: installs stay visible). */
export function installCommand(harness: HarnessInfo): string[] {
  if (!harness.installPackage) throw new Error("This harness has no npm install");
  const flags = harness.installFlags?.length ? `${harness.installFlags.join(" ")} ` : "";
  const script = [
    'export MATRIX_NODE_PREFIX="${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}"',
    'export PATH="$MATRIX_NODE_PREFIX/bin:$PATH"',
    `npm install -g ${flags}--prefix "$MATRIX_NODE_PREFIX" ${harness.installPackage}`,
  ].join("; ");
  return ["sh", "-lc", `printf '%s\\n' ${quote(script)}; ${script}`];
}
