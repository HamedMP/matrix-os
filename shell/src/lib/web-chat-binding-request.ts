import { assertRelativeComputerPath } from "@matrix-os/ui/computers";

const CHAT_ROUTES = /^\/api\/(?:chats|chat-navigation|chat-providers|chat-agents|chat-context|chat-mentions|chat-drive-projects|bot-connections|bot-routines|chat\/defaults)(?:\/|$)/;
const PROJECT_ARCHIVE = /^\/api\/projects\/[^/]+\/chats\/archive$/;
const NEGOTIATION_HEADERS = ["accept", "content-type", "last-event-id", "x-matrix-chat-protocol", "x-matrix-chat-metadata",
  "x-matrix-chat-import-source", "x-matrix-chat-last-reply", "x-matrix-chat-failure"] as const;
const CHAT_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const DIRECT_CHAT_ATTACHMENT = /^temporary\/desktop-chat\/([^/\\\u0000-\u001f\u007f]{1,255})$/;

export function isDirectChatAttachmentReference(value: string): boolean {
  const match = DIRECT_CHAT_ATTACHMENT.exec(value);
  return match !== null && match[1] !== "." && match[1] !== "..";
}

export function validateChatBindingRequest(path: string, method: string, sourceHeaders?: HeadersInit): Headers {
  assertRelativeComputerPath(path);
  const [pathname = "", query] = path.split("?", 2);
  const attachment = pathname === "/api/files/blob" && (method === "PUT" || method === "DELETE")
    && isDirectChatAttachmentReference(new URLSearchParams(query).get("path") ?? "");
  const readConnections = method === "GET" && (pathname === "/api/integrations" || pathname === "/api/mcp-servers");
  if (!CHAT_METHODS.has(method) || !(CHAT_ROUTES.test(pathname) || attachment || readConnections
    || (method === "POST" && PROJECT_ARCHIVE.test(pathname)))) {
    throw new TypeError("Chat requests take a canonical path on the bound computer");
  }
  const received = new Headers(sourceHeaders);
  const headers = new Headers();
  for (const header of NEGOTIATION_HEADERS) {
    const value = received.get(header);
    if (value !== null) headers.set(header, value);
  }
  return headers;
}
