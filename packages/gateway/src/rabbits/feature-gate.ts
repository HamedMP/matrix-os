// swarm-stub: featureGate(flag) from WS-2 (packages/gateway/src/public-api/feature-gate.ts).
// The integrator replaces this with WS-2's gate; the env order below follows 2773 F1.

export type RabbitFlag = "studio_v2" | "studio_v2_rabbits" | "studio_v2_rabbits_world" | "studio_v2_rabbits_webhooks"
  | "studio_v2_rabbits_triggers_poll" | "studio_v2_rabbits_chat_hatch";
export type RabbitFeatureGate = (flag: RabbitFlag) => boolean | Promise<boolean>;

const OFF = new Set(["0", "off", "false", "no"]);

/**
 * Host kill switch first (`MATRIX_FEATURE_RABBITS=off` turns every rabbit flag
 * off), then the dev-build list `MATRIX_FLAGS` (comma-separated ids, or `all`).
 * With no platform snapshot yet, anything not listed is off (fail closed).
 */
export function envRabbitFeatureGate(env: Record<string, string | undefined>): RabbitFeatureGate {
  return (flag) => {
    const kill = env.MATRIX_FEATURE_RABBITS?.trim().toLowerCase();
    if (kill && OFF.has(kill)) return false;
    const listed = new Set((env.MATRIX_FLAGS ?? "").split(",").map((value) => value.trim()).filter(Boolean));
    return listed.has("all") || listed.has(flag);
  };
}

/** The workstream gate: `studio_v2` AND `studio_v2_rabbits` (plus a kill-switch sub-flag when given). */
export async function rabbitsEnabled(gate: RabbitFeatureGate, subFlag?: RabbitFlag): Promise<boolean> {
  if (!(await gate("studio_v2")) || !(await gate("studio_v2_rabbits"))) return false;
  return subFlag ? Boolean(await gate(subFlag)) : true;
}
