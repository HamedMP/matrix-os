export const computersChannels = {
  hosts: "computers:hosts",
  list: "computers:list",
  join: "computers:join",
  update: "computers:update",
  remove: "computers:remove",
  progress: "computers:progress",
  port: "computers:port",
  retry: "computers:retry",
} as const;

export type DesktopComputersBridge = {
  readonly hosts: () => Promise<unknown>;
  readonly list: () => Promise<unknown>;
  readonly join: (request: unknown) => Promise<unknown>;
  readonly update: (request: unknown) => Promise<unknown>;
  readonly remove: (request: unknown) => Promise<unknown>;
  readonly onProgress: (listener: (progress: unknown) => void) => () => void;
  readonly requestPort: (id: string, role: "control" | "attach" | "computers", computerId: string | null) => void;
  readonly retry: (computerId: string) => void;
};
