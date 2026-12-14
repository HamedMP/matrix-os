import { createDesktopChats } from "./desktop.ts";
import { ChatError, type ChatsPort, type DesktopChatBridge } from "./port.ts";

export * from "./port.ts";
export * from "./reducer.ts";

const unavailable = () => Promise.reject(new ChatError("unavailable", "Chats need the desktop app."));

export const unavailableChats: ChatsPort = {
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

let hosted: ChatsPort | undefined;

export const hostChats = (): ChatsPort => {
  if (hosted) return hosted;
  const bridge = desktopBridge();
  hosted = bridge ? createDesktopChats(bridge) : unavailableChats;
  return hosted;
};
