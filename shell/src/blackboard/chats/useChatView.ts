"use client";

/**
 * The host side of a `kind: chat` view (spec 2797 → Today's Matrix, rebuilt
 * with views): the composer becomes the open Chat's input, and the Chat's
 * pending approvals are answered only through the host's trust prompt.
 *
 * - Input: while a chat view is open, the composer shows the Chat as its
 *   context and sends through the thread node's `chats.send` action. Clearing
 *   the chip goes back to talking to Matrix about the view.
 * - Approvals: read from the canonical Chat detail every 10 s; the prompt
 *   stays until the Chat confirms the answer.
 * - The Chat the view opened on is saved into its state once, so the
 *   gateway's live stream follows it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "@matrix-os/ui/random-uuid";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { logFailure } from "../compose/messages";
import type { ViewDocument } from "../host/document";
import type { SourceResults } from "../host/Renderer";
import type { ComposerPhase, TrustAnswer, TrustRequest } from "../host/types";
import { chatDecision, isChatApprovalId, pendingApprovals } from "./approvals";
import { chatInputNode, openChat, openChatOps } from "./chat-view";
import { sendToChat } from "./send";
import { useBlackboardHost } from "../host/host-context";

const APPROVALS_EVERY_MS = 10_000;
const SEND_FAILED = "Matrix could not send that message. Try again.";
export const ANSWER_FAILED = "Matrix could not send your answer. Try again.";

export interface ChatInput {
  label: string;
  placeholder: string;
  phase: ComposerPhase;
  send(text: string): void;
  leave(): void;
}

export interface ChatViewControl {
  /** The composer as the open Chat's input, or null. */
  input: ChatInput | null;
  /** The prompt to draw: the compose client's first, else the open Chat's first pending approval. */
  trust(compose: TrustRequest | null): TrustRequest | null;
  /** Answers a Chat approval; false when the prompt is not one. */
  answer(id: string, answer: TrustAnswer): boolean;
  notice: string | null;
}

export interface ChatViewInput {
  gatewayUrl: string;
  viewId: string | null;
  view: BlackboardView | null;
  editable: BlackboardView | null;
  results: SourceResults | null;
  doc: Pick<ViewDocument, "edit">;
}

export function useChatView({ gatewayUrl, viewId, view, editable, results, doc }: ChatViewInput): ChatViewControl {
  const chat = openChat(view, results);
  const node = chatInputNode(view);
  const [left, setLeft] = useState<string | null>(null);
  const [phase, setPhase] = useState<ComposerPhase>({ kind: "idle" });
  const [notice, setNotice] = useState<string | null>(null);
  const saved = useRef<string | null>(null);
  const answering = useRef<string | null>(null);
  const queryClient = useQueryClient();
  const { chatClient } = useBlackboardHost();
  const client = useMemo(() => chatClient(gatewayUrl), [chatClient, gatewayUrl]);
  const chatId = chat?.id ?? null;
  const stored = chat?.stored ?? true;

  // Saving the opened Chat is an owner edit to the view's state, sent once per view and Chat.
  useEffect(() => {
    if (!chatId || stored || editable?.kind !== "chat") return;
    const key = `${editable.id}:${chatId}`;
    if (saved.current === key) return;
    saved.current = key;
    doc.edit(openChatOps(editable, chatId), "Opened a chat");
  }, [chatId, stored, editable, doc]);

  const approvalsKey = ["blackboard", "chat-approvals", gatewayUrl, chatId] as const;
  const approvals = useQuery({
    queryKey: approvalsKey,
    queryFn: async () => {
      try {
        return pendingApprovals(await client.detail(chatId!), { id: chatId!, title: chat?.title ?? "Chat" });
      } catch (error) {
        logFailure("chat approvals", error);
        throw error;
      }
    },
    enabled: chatId !== null,
    refetchInterval: APPROVALS_EVERY_MS,
  });
  const pending = chatId ? approvals.data ?? [] : [];

  const answer = (id: string, value: TrustAnswer): boolean => {
    if (!isChatApprovalId(id)) return false;
    const approval = pending.find((item) => item.request.id === id);
    const decision = approval ? chatDecision(value, approval) : null;
    if (!approval || !decision || answering.current === id) return true;
    answering.current = id;
    setNotice(null);
    client.submitApproval(approval.chatId, approval.runId, approval.approvalId, decision, `req_${randomUUID().replace(/-/g, "")}`, approval.actionDigest)
      .then(
        () => queryClient.invalidateQueries({ queryKey: approvalsKey }),
        (error: unknown) => {
          logFailure("chat approval", error);
          setNotice(ANSWER_FAILED);
        },
      )
      .finally(() => {
        answering.current = null;
      });
    return true;
  };

  const send = (text: string) => {
    if (!chat || !node || !viewId) return;
    setPhase({ kind: "thinking", note: "Sending" });
    void sendToChat({ gatewayUrl, viewId, nodeId: node.id, chatId: chat.id, text }).then((outcome) => {
      if (outcome === "failed") setPhase({ kind: "error", message: SEND_FAILED });
      else setPhase({ kind: "done", note: outcome === "sent" ? "Sent" : "Sends once you allow it" });
    });
  };

  const input = chat && node && left !== chat.id
    ? { label: chat.title, placeholder: `Message ${chat.title}`, phase, send, leave: () => setLeft(chat.id) }
    : null;
  return { input, trust: (compose) => compose ?? pending[0]?.request ?? null, answer, notice };
}
