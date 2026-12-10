import type { AccountSwitchPort } from "../ai-accounts/switch-events.js";
import { defineStudioV2Port, type StudioV2ModuleContext, type StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { createTerminalLimitProducer } from "./limit-producer.js";

/** WS-15's pool intake, by the id its lifecycle module provides (`lifecycle.accountSwitch`). */
const ACCOUNT_SWITCH_PORT = defineStudioV2Port<Pick<AccountSwitchPort, "onLimitSignal">>("lifecycle.accountSwitch");
const TICK_MS = 15_000;

/** Same switch as the runtime's screen detection: no screen reads, no signals. */
export function terminalLimitsEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.MATRIX_TERMINAL_SCREEN_DETECTION === "1";
}

/**
 * The terminal-agent limit producer in the Studio v2 composer: every 15 s it reads the
 * runtime's agent facts and hands each new limit episode to the account pool.
 */
export async function startTerminalLimitsStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const read = ctx.terminalAgents.status.agentFacts?.bind(ctx.terminalAgents.status);
  if (!terminalLimitsEnabled(ctx.env) || !read) return {};
  const producer = createTerminalLimitProducer({
    facts: read,
    // Read per tick: the lifecycle module may start later or not at all.
    switcher: () => ctx.ports.get(ACCOUNT_SWITCH_PORT),
  });
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    producer.tick()
      .catch((error: unknown) => console.warn("[terminal-agent] limit producer tick failed", error instanceof Error ? error.name : "unknown_error"))
      .finally(() => { running = false; });
  }, TICK_MS);
  timer.unref?.();
  return { close: () => clearInterval(timer) };
}
