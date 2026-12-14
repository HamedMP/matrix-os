import { createDesktopFiles } from "./desktop.ts";
import type { FilesPort } from "./port.ts";

export { createDesktopFiles, parseFileResult } from "./desktop.ts";
export * from "./port.ts";

const unavailable = async () => ({ ok: false, error: "unavailable" }) as const;

export const unavailableFiles: FilesPort = {
  availability: "unavailable",
  list: unavailable,
  stat: unavailable,
  readText: unavailable,
  writeText: unavailable,
  mediaUrl: unavailable,
  openWithSystem: unavailable,
  create: unavailable,
  rename: unavailable,
  trash: unavailable,
  transfer: unavailable,
  duplicate: unavailable,
  reveal: unavailable,
  upload: unavailable,
  download: unavailable,
};

let hosted: FilesPort | undefined;

export const hostFiles = (): FilesPort => {
  if (hosted) return hosted;
  const bridge = typeof window === "undefined" ? undefined : window.matrixDesktop?.files;
  hosted = bridge ? createDesktopFiles(bridge) : unavailableFiles;
  return hosted;
};
