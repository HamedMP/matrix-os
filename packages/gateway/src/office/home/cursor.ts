import { z } from "zod/v4";
import { OfficeHomeCursorSchema } from "@matrix-os/contracts/office-home";
import { OfficeHomeError } from "./errors.js";

/** The keyset position after the last row of a page: its sort time and id. */
export interface OfficeHomeKeyset { at: string; id: string }

const KeysetSchema = z.tuple([z.iso.datetime(), z.uuid()]);

export function encodeOfficeHomeCursor(keyset: OfficeHomeKeyset): string {
  return Buffer.from(JSON.stringify([keyset.at, keyset.id]), "utf8").toString("base64url");
}

/**
 * Decodes and re-validates a cursor on every call. Anything that is not a
 * keyset this server wrote is `invalid_request`, never a silent first page.
 */
export function decodeOfficeHomeCursor(cursor: string): OfficeHomeKeyset {
  if (!OfficeHomeCursorSchema.safeParse(cursor).success) throw new OfficeHomeError("invalid_request");
  let raw: unknown;
  try { raw = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); }
  catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new OfficeHomeError("invalid_request");
  }
  const parsed = KeysetSchema.safeParse(raw);
  if (!parsed.success) throw new OfficeHomeError("invalid_request");
  return { at: parsed.data[0], id: parsed.data[1] };
}
