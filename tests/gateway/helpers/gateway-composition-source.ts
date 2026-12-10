import { readFileSync } from "node:fs";

const SERVER = new URL("../../../packages/gateway/src/server.ts", import.meta.url);
const CANONICAL_CHAT = new URL("../../../packages/gateway/src/startup/canonical-chat.ts", import.meta.url);
const CALL = "await startCanonicalChat(";
const BODY = "export async function startCanonicalChat(";

/** The canonical-Chat startup module (moved out of server.ts unchanged). */
export function canonicalChatStartupSource(): string {
  return readFileSync(CANONICAL_CHAT, "utf8");
}

/**
 * server.ts with the body of startup/canonical-chat.ts spliced in where server.ts awaits it, so source-order checks
 * across the gateway composition read the statements in the order they run. Throws when either anchor is missing,
 * so a renamed call cannot silently drop the startup from the checks.
 */
export function gatewayCompositionSource(): string {
  const server = readFileSync(SERVER, "utf8");
  const startup = canonicalChatStartupSource();
  const call = server.indexOf(CALL);
  const declaration = startup.indexOf(BODY);
  if (call < 0 || server.indexOf(CALL, call + 1) >= 0) throw new Error("server.ts must await startCanonicalChat exactly once");
  if (declaration < 0) throw new Error("startup/canonical-chat.ts must export startCanonicalChat");
  const signatureEnd = "): Promise<void> {\n";
  const open = startup.indexOf(signatureEnd, declaration);
  const close = startup.lastIndexOf("\n}");
  if (open < 0 || close <= open) throw new Error("startCanonicalChat body not found");
  return `${server.slice(0, call)}${startup.slice(open + signatureEnd.length, close + 1)}${server.slice(call)}`;
}
