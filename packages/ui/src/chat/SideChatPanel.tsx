import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CanonicalSideChatSnapshot, CanonicalSideChatTurnRequest } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { ArrowLeftToLine, ArrowUp, Check, Copy, GitBranch, X } from "lucide-react";
import { Tooltip } from "../Tooltip.js";
import "./desktop-chat.css";

export interface SideChatClient {
  getSideChat(chatId: string): Promise<CanonicalSideChatSnapshot>;
  createSideChat(chatId: string): Promise<CanonicalSideChatSnapshot>;
  askSideChat(chatId: string, input: CanonicalSideChatTurnRequest): Promise<CanonicalSideChatSnapshot>;
}

/**
 * Server-owned child chat with no execution tools. A copied answer is still a draft. Figma 5.12 `3067:22235`: with
 * `onClose` (the docked /btw and Fork side chat panel) it carries its own "Side chat · forked from turn N" header and ×.
 */
export function SideChatPanel({ chatId, client, onSendToMain, onClose, notice }: {
  chatId: string;
  client: SideChatClient;
  onSendToMain(text: string): void;
  /** The docked panel's close action; it also turns on the full header. */
  onClose?: () => void;
  /** A host status line under the read-only line, such as "Asking on the side…" or a retryable failure. */
  notice?: ReactNode;
}) {
  const [snapshot, setSnapshot] = useState<CanonicalSideChatSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const draftRevision = useRef(0);
  const generation = useRef(0);
  const submission = useRef<{ generation: number; revision: number; text: string; id: string } | null>(null);
  useEffect(() => {
    const current = ++generation.current;
    setSnapshot(null);
    setLoading(true);
    setPending(false);
    setError(null);
    setCopied(null);
    void client.getSideChat(chatId).then(value => {
      if (generation.current === current) setSnapshot(value);
    }).catch((cause: unknown) => {
      if (generation.current !== current) return;
      console.warn("[side-chat] Read failed:", cause instanceof Error ? cause.name : "UnknownError");
      setError("Side chat could not be loaded. Try again.");
    }).finally(() => { if (generation.current === current) setLoading(false); });
    return () => { generation.current++; };
  }, [chatId, client, readAttempt]);
  const send = async () => {
    const text = draft.trim();
    if (!text || pending || !snapshot) return;
    const current = generation.current;
    const submittedRevision = draftRevision.current;
    if (!submission.current || submission.current.generation !== current || submission.current.revision !== submittedRevision || submission.current.text !== text) {
      submission.current = { generation: current, revision: submittedRevision, text, id: `req_${crypto.randomUUID().replaceAll("-", "")}` };
    }
    const attempt = submission.current;
    setPending(true);
    setError(null);
    try {
      if (!snapshot.threadId) await client.createSideChat(chatId);
      if (generation.current !== current) return;
      const response = await client.askSideChat(chatId, { clientRequestId: attempt.id, text });
      if (generation.current !== current) return;
      setSnapshot(response);
      if (submission.current === attempt) submission.current = null;
      if (draftRevision.current === submittedRevision) setDraft("");
    } catch (cause: unknown) {
      if (generation.current !== current) return;
      console.warn("[side-chat] Turn failed:", cause instanceof Error ? cause.name : "UnknownError");
      setError("Side chat could not answer. Try again.");
    } finally {
      if (generation.current === current) setPending(false);
    }
  };
  const copyAnswer = async (seq: number, text: string) => {
    const current = generation.current;
    try {
      await navigator.clipboard.writeText(text);
      if (generation.current === current) setCopied(seq);
    } catch (cause: unknown) {
      console.warn("[side-chat] Copy failed:", cause instanceof Error ? cause.name : "UnknownError");
      if (generation.current === current) setError("The answer could not be copied. Try again.");
    }
  };
  const forkMeta = snapshot?.forkedFrom ? <span className="side-chat-meta">forked from turn {snapshot.forkedFrom.turn}</span> : null;
  return <section aria-label="Side chat" className="desktop-chat-design side-chat-panel" data-docked={onClose ? "" : undefined}>
    {/* Figma 5.12: one fork line (the header; none for the whole-chat /btw thread), then what the side chat may do. A
        host's own tab already names "Side chat", so without a close action the head is just the fork meta. */}
    {onClose ? <div className="side-chat-header whitespace-nowrap" data-testid="side-chat-head">
      <GitBranch size={16} aria-hidden className="side-chat-header-icon"/>
      <h2 className="side-chat-title">Side chat</h2>
      {forkMeta}
      <span className="flex-1" aria-hidden/>
      <Button variant="ghost" size="icon" aria-label="Close side chat" className="desktop-chat-icon" onClick={onClose}><X size={14} aria-hidden/></Button>
    </div> : <div className="side-chat-head" data-testid="side-chat-head">{forkMeta}</div>}
    <p className="side-chat-reads">Reads the main run; never interrupts it.</p>
    {notice}
    <div className="side-chat-transcript">
      {loading ? <p role="status" className="text-sm">Loading side chat…</p> : null}
      {snapshot?.messages.map(message => <article key={message.seq} aria-label={message.role === "user" ? "You" : "Side chat answer"} className={message.role === "user" ? "side-chat-user" : "side-chat-answer"}>
        <p>{message.content}</p>
        {message.role === "assistant" ? <div className="side-chat-actions">
          <Tooltip content="Send to main chat"><Button variant="ghost" size="icon" aria-label="Send to main chat" className="desktop-chat-icon" onClick={() => onSendToMain(message.content)}><ArrowLeftToLine size={14} aria-hidden/></Button></Tooltip>
          <Tooltip content={copied === message.seq ? "Copied" : "Copy"}><Button variant="ghost" size="icon" aria-label="Copy answer" className="desktop-chat-icon" onClick={() => { void copyAnswer(message.seq, message.content); }}>{copied === message.seq ? <Check size={14} aria-hidden/> : <Copy size={14} aria-hidden/>}</Button></Tooltip>
        </div> : null}
      </article>)}
    </div>
    {error ? <p role="alert" className="px-3 py-1 text-xs" style={{ color: "var(--danger-text, var(--destructive-text, var(--destructive)))" }}>{error}</p> : null}
    {error && !snapshot && !loading ? <Button variant="ghost" size="sm" aria-label="Retry loading side chat" onClick={() => setReadAttempt(attempt => attempt + 1)}>Retry</Button> : null}
    <form className="side-chat-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
      <textarea aria-label="Ask side chat" placeholder="Ask on the side…" value={draft} onChange={event => { draftRevision.current++; setDraft(event.target.value); }} maxLength={8_000} rows={1}
        onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }}/>
      <Button type="submit" size="sm" aria-label="Send side question" disabled={pending || loading || !snapshot || !draft.trim()} className="side-chat-send"><ArrowUp size={16} aria-hidden/></Button>
    </form>
  </section>;
}
