import { TerminalEngineStatusSchema, type TerminalEngineStatus } from "@matrix-os/contracts/terminal-engine";

export type EngineStatusRequest = (path: string, init?: { signal?: AbortSignal }) => Promise<Response>;

/** Reads the current engine status using the host's authenticated transport. */
export async function readTerminalEngineStatus(request: EngineStatusRequest, signal: AbortSignal): Promise<TerminalEngineStatus | null> {
  const response = await request("/api/terminal/engine", { signal });
  if (!response.ok) return null;
  const parsed = TerminalEngineStatusSchema.safeParse(await response.json());
  return parsed.success ? parsed.data : null;
}
