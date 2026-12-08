/**
 * WS-5 server gates (spec 2783 "Kill switches"). A disabled gate answers 503 `unavailable`, never 404.
 * swarm-stub: featureGate from WS-2 (packages/gateway/src/public-api/feature-gate.ts). When it lands, these
 * become `featureGate("studio_v2_chat")` plus the same host switches as its first step.
 */
export type Ws5Gate = "chat_branching" | "memory_learning" | "chat_file_restore";

const HOST_SWITCH: Record<Ws5Gate, string> = {
  chat_branching: "MATRIX_CHAT_BRANCHING",
  memory_learning: "MATRIX_MEMORY_LEARNING",
  chat_file_restore: "MATRIX_CHAT_FILE_RESTORE",
};

/** Host kill switches are on unless set to `off`/`0`/`false`. `chat_file_restore` is opt-in (risk 4 in the spec). */
export function ws5GateEnabled(gate: Ws5Gate, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[HOST_SWITCH[gate]]?.trim().toLowerCase();
  if (gate === "chat_file_restore") return raw === "on" || raw === "1" || raw === "true";
  return !(raw === "off" || raw === "0" || raw === "false");
}
