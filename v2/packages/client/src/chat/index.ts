import type { ComputerId } from "@mos/contracts";
import { simulatedChats } from "./simulated.ts";
import { createDesktopChats } from "./desktop.ts";
import { ChatError, type ComputerChats, type DesktopChatBridge } from "./port.ts";

export * from "./port.ts";
export * from "./reducer.ts";

const unavailable = () => Promise.reject(new ChatError("unavailable", "Chats need the desktop app."));

export const unavailableChats: ComputerChats = {
  availability: "desktop-only",
  harnesses: unavailable,
  startChat: unavailable,
  sendMessage: unavailable,
  stopTurn: unavailable,
  retryTurn: unavailable,
  answerRequest: unavailable,
  subscribe: () => () => undefined,
  listSessions: unavailable,
  uploadAttachment: unavailable,
  readAttachment: unavailable,
  commands: unavailable,
  searchFiles: unavailable,
  readDiff: unavailable,
};

const desktopBridge = (): DesktopChatBridge | undefined => {
  if (typeof window === "undefined") return undefined;
  const chat: unknown = window.matrixDesktop ? Reflect.get(window.matrixDesktop, "chat") : undefined;
  const requestPort = typeof chat === "object" && chat !== null ? Reflect.get(chat, "requestPort") : undefined;
  return typeof requestPort === "function" ? { requestPort: (id: string) => requestPort(id) } : undefined;
};

const hosted = new Map<ComputerId, ComputerChats>();

export const hostChats = (computerId: ComputerId): ComputerChats => {
  const existing = hosted.get(computerId);
  if (existing) return existing;
  const bridge = desktopBridge();
  if (!bridge && typeof window !== "undefined" && window.matrixDesktop) return unavailableChats;
  const port = bridge ? createDesktopChats(bridge, computerId) : simulatedChats(computerId);
  hosted.set(computerId, port);
  return port;
};
export { draftImages } from "./drafts.ts";
