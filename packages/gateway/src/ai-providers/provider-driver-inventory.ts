import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import type { AgentStatus } from "../agent-launcher.js";
import type { AgentRuntimeSource } from "../agent-config/service.js";
import type { AntigravityCliProbe, AntigravityProbeResult } from "../coding-agents/antigravity-cli.js";

// The canonical inventory read has a six-second deadline; a slow agy must not
// take every other driver down with it.
const ANTIGRAVITY_INVENTORY_BUDGET_MS = 4_500;

type Driver = AiProviderSnapshotV3["drivers"][number];

function runtimeHealth(health: "healthy" | "degraded" | "stopped" | "unreachable" | "unknown") {
  if (health === "healthy") return "ready" as const;
  if (health === "unreachable") return "unavailable" as const;
  return health;
}

function runtimeDriver(runtime: Awaited<ReturnType<AgentRuntimeSource>>["runtime"]["options"][number]): Driver {
  return {
    id: runtime.id,
    displayName: runtime.displayName,
    kind: "cli",
    installState: runtime.installState,
    health: runtimeHealth(runtime.health),
    ...(runtime.id === "hermes" && runtime.nativeRouteObservation
      ? { nativeRouteObservation: runtime.nativeRouteObservation } : {}),
    capabilities: ["tools", "resume", "reasoning"],
    setupActions: runtime.installState === "missing"
      ? ["install"]
      : runtime.selectionState === "action_required"
        ? ["open_terminal"]
        : [],
  };
}

function agentDriver(agent: AgentStatus): Driver {
  const id = agent.id === "claude" ? "claude_code" : agent.id;
  const setupActions: Driver["setupActions"] = agent.installState === "missing"
    ? ["install"]
    : agent.installState === "installed" && agent.authState === "required"
      ? ["connect_account", "open_terminal"]
      : agent.installState === "installed" && (agent.id === "opencode" || agent.id === "pi")
        ? ["open_terminal"]
        : [];
  const health = agent.installState !== "installed"
    ? agent.installState === "missing" ? "stopped" as const : "unknown" as const
    : agent.authState === "ok" ? "ready" as const
      : agent.authState === "required" ? "stopped" as const
        : agent.authState === "error" ? "unavailable" as const : "unknown" as const;
  return {
    id,
    displayName: agent.displayName,
    kind: "cli",
    installState: agent.installState,
    health,
    capabilities: ["tools", "resume", "reasoning", "project_context"],
    setupActions,
  };
}

/** Fixed-route Antigravity: readiness is the shared `agy models` probe verdict. */
function antigravityDriver(result: AntigravityProbeResult | null): Driver {
  const state = result === null
    ? { installState: "unknown" as const, health: "unknown" as const, setupActions: ["retry" as const] }
    : result.state === "ready" ? { installState: "installed" as const, health: "ready" as const, setupActions: [] }
      : result.state === "signed_out" ? { installState: "installed" as const, health: "stopped" as const, setupActions: ["connect_account" as const] }
        : result.state === "missing" ? { installState: "missing" as const, health: "stopped" as const, setupActions: ["install" as const] }
          : { installState: "installed" as const, health: "unavailable" as const, setupActions: ["retry" as const] };
  return { id: "antigravity", displayName: "Antigravity", kind: "cli", ...state,
    capabilities: ["tools", "resume", "reasoning", "cancellation"] };
}

async function boundedAntigravityProbe(probe: AntigravityCliProbe, refresh: boolean): Promise<AntigravityProbeResult | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      probe({ refresh }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ANTIGRAVITY_INVENTORY_BUDGET_MS); }),
    ]);
  } catch (error) {
    console.warn("[ai-providers] Antigravity probe unavailable:", error instanceof Error ? error.name : "UnknownError");
    return { state: "unavailable", reason: "error" };
  } finally { clearTimeout(timer); }
}

export function createProviderDriverInventoryReader(options: {
  detectAgentInstallations: () => Promise<{ agents: AgentStatus[] }>;
  runtimeSource: AgentRuntimeSource;
  antigravityProbe?: AntigravityCliProbe;
}): (signal: AbortSignal, options?: { refresh?: boolean }) => Promise<AiProviderSnapshotV3["drivers"]> {
  if (typeof options.detectAgentInstallations !== "function") {
    throw new Error("Agent installation inventory is required");
  }
  if (typeof options.runtimeSource !== "function") {
    throw new Error("Agent runtime inventory is required");
  }
  // A Settings refresh reaches the probe too; it is single-flight, so the driver
  // and native catalog read one shared verdict.
  return async (signal, { refresh = false } = {}) => {
    signal.throwIfAborted();
    const [runtime, installations, antigravity] = await Promise.all([
      options.runtimeSource(signal),
      options.detectAgentInstallations(),
      options.antigravityProbe ? boundedAntigravityProbe(options.antigravityProbe, refresh) : undefined,
    ]);
    signal.throwIfAborted();
    return [
      ...runtime.runtime.options.map(runtimeDriver),
      ...installations.agents.map(agentDriver),
      ...(antigravity === undefined ? [] : [antigravityDriver(antigravity)]),
    ];
  };
}
