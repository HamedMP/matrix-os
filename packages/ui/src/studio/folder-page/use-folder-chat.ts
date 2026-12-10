import { useContext, useEffect, useRef, useState } from "react";
import { CanonicalChatRecordSchema, CanonicalCreateChatTargetRequestSchema } from "@matrix-os/contracts";
import { ComputerBindingContext, computerBindingKey, useComputerBinding } from "../../computers/computer-binding.js";

export type FolderChatState = "idle" | "pending" | "error";

type OpenChat = (computerId: string, chatId: string, title: string) => void;

/** Use the existing owner-bound Chat write and keep a retry on the same request ID. */
export function useFolderChat({ active, computerId, path, openChat }: {
  active: boolean;
  computerId: string;
  path: string;
  openChat?: OpenChat;
}) {
  const store = useContext(ComputerBindingContext);
  const state = useComputerBinding();
  const binding = state.status === "bound" && state.binding.computerId === computerId ? state.binding : null;
  const key = binding ? computerBindingKey(binding) : null;
  const attempt = useRef<{ key: string; clientRequestId: string; pending?: AbortController } | null>(null);
  const [result, setResult] = useState<{ key: string; status: FolderChatState } | null>(null);
  useEffect(() => () => attempt.current?.pending?.abort(), [active, key]);
  const status = result?.key === key ? result?.status ?? "idle" : "idle";
  if (!store || !openChat || !active || !binding || !key || path === "") return { status };

  const current = () => {
    const snapshot = store.current();
    return !binding.signal.aborted && snapshot.status === "bound" && computerBindingKey(snapshot.binding) === key;
  };
  return {
    status,
    async create() {
      if (!current() || (attempt.current?.key === key && attempt.current.pending && !attempt.current.pending.signal.aborted)) return;
      const clientRequestId = attempt.current?.key === key ? attempt.current.clientRequestId : `req_${crypto.randomUUID().replaceAll("-", "")}`;
      const pending = new AbortController();
      attempt.current = { clientRequestId, key, pending };
      setResult({ key, status: "pending" });
      try {
        const body = CanonicalCreateChatTargetRequestSchema.parse({ clientRequestId, folderPath: path });
        const response = await binding.request("/api/chats", { method: "POST", body, signal: pending.signal });
        if (!response.ok) throw new Error("Folder chat creation failed");
        const { chat } = CanonicalChatRecordSchema.parse(await response.json());
        if (pending.signal.aborted || !current()) return;
        openChat(computerId, chat.id, chat.title);
        attempt.current = null;
        setResult(null);
      } catch (error: unknown) {
        if (!pending.signal.aborted && current()) {
          console.warn("[studio] could not open a folder chat", error instanceof Error ? error.name : "UnknownError");
          setResult({ key, status: "error" });
        }
      } finally {
        if (attempt.current?.pending === pending) {
          attempt.current.pending = undefined;
          if (pending.signal.aborted) setResult(null);
        }
      }
    },
  };
}
