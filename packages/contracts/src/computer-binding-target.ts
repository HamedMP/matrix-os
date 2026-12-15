import { z } from "zod/v4";

/**
 * The owner, physical machine and runtime slot carried by a selected-computer
 * binding. Guarded routes compare it with the authenticated runtime.
 */
export const ChatDefaultsWriteTargetSchema = z.object({
  ownerId: z.string().min(1).max(200),
  machineId: z.string().min(1).max(200),
  runtimeSlot: z.string().min(1).max(64),
}).strict();
export type ChatDefaultsWriteTarget = z.infer<typeof ChatDefaultsWriteTargetSchema>;

/**
 * A single unpadded base64url header carries the complete target. The gateway
 * applies it only on routes that validate the selected-computer binding.
 */
export const CHAT_EXPECTED_TARGET_HEADER = "x-matrix-expected-target";
/** The largest strict target is ~540 bytes of JSON, ~720 base64url characters. */
export const CHAT_EXPECTED_TARGET_HEADER_MAX_LENGTH = 1024;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export function encodeChatExpectedTargetHeader(target: ChatDefaultsWriteTarget): string {
  const bytes = new TextEncoder().encode(JSON.stringify(ChatDefaultsWriteTargetSchema.parse(target)));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type ChatExpectedTargetHeader =
  | { status: "absent" }
  | { status: "invalid" }
  | { status: "present"; target: ChatDefaultsWriteTarget };

/** Decodes the header value; `invalid` for anything that is not exactly one encoded strict target. */
export function parseChatExpectedTargetHeader(value: string | undefined): ChatExpectedTargetHeader {
  if (value === undefined) return { status: "absent" };
  // A length of 1 mod 4 is never valid base64; ruling it out keeps `atob` from throwing.
  if (value.length > CHAT_EXPECTED_TARGET_HEADER_MAX_LENGTH || !BASE64URL.test(value) || value.length % 4 === 1) {
    return { status: "invalid" };
  }
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0))));
  } catch (error: unknown) {
    // Not UTF-8 (TypeError) or not JSON (SyntaxError): a malformed header, not a failure.
    if (error instanceof SyntaxError || error instanceof TypeError) return { status: "invalid" };
    throw error;
  }
  const parsed = ChatDefaultsWriteTargetSchema.safeParse(json);
  return parsed.success ? { status: "present", target: parsed.data } : { status: "invalid" };
}
