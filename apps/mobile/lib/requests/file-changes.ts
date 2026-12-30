import { z } from "zod/v4";

import { fetchAuthenticatedAnswer, gatewayRequestUrl, type RequestAnswer } from "./answers";
import type { RequestToken } from "./http";

const FILE_CHANGE_ERROR = "This change could not be made. Try again.";
/** The gateway's refusals. Anything else leaves open whether the change was made. */
const REFUSALS = [400, 403, 404, 409];

const FileIdentitySchema = z.object({
  type: z.enum(["file", "directory"]),
  created: z.string().max(64),
});
const RenamedSchema = z.object({ ok: z.literal(true) });
const RestoredSchema = z.object({ ok: z.literal(true) });
/** What names one move to the Trash, and no later one of the same file. */
const TrashReceiptSchema = z.object({
  trashPath: z.string().max(4_096).regex(/^\.trash\/(?!\.{1,2}$)[^/\\\u0000-\u001f\u007f]+$/),
  entryId: z.uuid(),
});
const TrashedSchema = z.looseObject({ ok: z.literal(true) }).transform((body): TrashReceipt | null => {
  // A computer that has not been updated yet moves the file but gives no receipt.
  const receipt = TrashReceiptSchema.safeParse(body);
  return receipt.success ? receipt.data : null;
});

export type TrashReceipt = z.infer<typeof TrashReceiptSchema>;
/** Tells a file from another one at the same path. Editing or moving a file changes neither. */
export type FileIdentity = z.infer<typeof FileIdentitySchema>;

function change<T>(
  token: RequestToken,
  gatewayUrl: string,
  path: string,
  body: object,
  schema: { parse(value: unknown): T },
): Promise<RequestAnswer<T>> {
  const url = gatewayRequestUrl(gatewayUrl, path);
  if (!url) return Promise.reject(new Error(FILE_CHANGE_ERROR));
  return fetchAuthenticatedAnswer({
    url,
    token,
    schema,
    errorMessage: FILE_CHANGE_ERROR,
    refusalStatuses: REFUSALS,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Which file or folder is at the path now. */
export function fetchFileIdentity(token: RequestToken, gatewayUrl: string, path: string): Promise<RequestAnswer<FileIdentity>> {
  const url = gatewayRequestUrl(gatewayUrl, "/api/files/stat", { path });
  if (!url) return Promise.reject(new Error(FILE_CHANGE_ERROR));
  return fetchAuthenticatedAnswer({ url, token, schema: FileIdentitySchema, errorMessage: FILE_CHANGE_ERROR, refusalStatuses: [404] });
}

/** Gives a file or folder another path. The gateway refuses one that is taken. */
export function renameFile(token: RequestToken, gatewayUrl: string, from: string, to: string) {
  return change(token, gatewayUrl, "/api/files/rename", { from, to }, RenamedSchema);
}

/** Moves a file or folder to the Trash. The receipt, when there is one, brings it back. */
export function moveFileToTrash(token: RequestToken, gatewayUrl: string, path: string) {
  return change(token, gatewayUrl, "/api/files/delete", { path, withUndo: true }, TrashedSchema);
}

/** Puts back what one move took away. The gateway never replaces what is there now. */
export function restoreFromTrash(token: RequestToken, gatewayUrl: string, receipt: TrashReceipt) {
  return change(token, gatewayUrl, "/api/files/trash/restore", receipt, RestoredSchema);
}
