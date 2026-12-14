import type { PortRole } from "@mos/contracts";

export const terminalChannels = {
  port: "terminal:port",
  retry: "terminal:retry",
  quit: "terminal:quit",
} as const;

export type DesktopTerminalBridge = {
  readonly requestPort: (id: string, role: PortRole) => void;
  readonly retry: () => void;
  readonly quit: (endTerminals: boolean) => void;
};
