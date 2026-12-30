// Settings · Terminal engine row (spec 2772 A1; Figma 6.2 engine data):
// "Engine: Zellij · herdr-core 0.1.23 ready". Fixed copy per reason code.
import { useEffect, useState, type ReactElement } from "react";
import { TerminalEngineStatusSchema, type TerminalEngineStatus } from "@matrix-os/contracts/terminal-engine";

export type EngineStatusRequest = (path: string, init?: { signal?: AbortSignal }) => Promise<Response>;

const ENGINE_LABEL = { herdr: "herdr-core", zellij: "Zellij" } as const;
const REASON_COPY = {
  not_installed: "not installed",
  not_running: "not running",
  incompatible: "needs an update",
  timeout: "not answering",
  unavailable: "unavailable",
} as const;

export function engineStatusLine(status: TerminalEngineStatus): string {
  const herdr = status.herdr.ready ? `herdr-core ${status.herdr.version} ready` : `herdr-core ${REASON_COPY[status.herdr.reason]}`;
  return `Engine: ${ENGINE_LABEL[status.engine]} · ${herdr}`;
}

export function EngineStatusRow({ request }: { request: EngineStatusRequest }): ReactElement | null {
  const [status, setStatus] = useState<TerminalEngineStatus | null | "unavailable">(null);
  useEffect(() => {
    const controller = new AbortController();
    void request("/api/terminal/engine", { signal: controller.signal }).then(async (response) => {
      if (!response.ok) { setStatus("unavailable"); return; }
      const parsed = TerminalEngineStatusSchema.safeParse(await response.json());
      setStatus(parsed.success ? parsed.data : "unavailable");
    }, (error: unknown) => {
      if (!controller.signal.aborted) {
        console.warn("[terminal-engine] status unavailable", error instanceof Error ? error.name : "unknown_error");
        setStatus("unavailable");
      }
    });
    return () => controller.abort();
  }, [request]);
  if (status === null) return null;
  return (
    <div className="matrix-terminal-settings-row" role="status" aria-label="Terminal engine">
      <span className="matrix-terminal-settings-row__label">
        {status === "unavailable" ? "Engine status unavailable" : engineStatusLine(status)}
      </span>
    </div>
  );
}
