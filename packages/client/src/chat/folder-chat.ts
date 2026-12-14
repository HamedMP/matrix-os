import { CanonicalChatRecordSchema, CanonicalCreateChatTargetRequestSchema } from "@matrix-os/contracts";

type BoundChatRequest = (path: string, init: {
  method: "POST";
  body: unknown;
  signal: AbortSignal;
}) => Promise<Response>;

export async function createBoundFolderChat(
  request: BoundChatRequest,
  input: { clientRequestId: string; folderPath: string },
  signal: AbortSignal,
) {
  const body = CanonicalCreateChatTargetRequestSchema.parse(input);
  const response = await request("/api/chats", { method: "POST", body, signal });
  if (!response.ok) throw new Error("Folder chat creation failed");
  return CanonicalChatRecordSchema.parse(await response.json()).chat;
}
