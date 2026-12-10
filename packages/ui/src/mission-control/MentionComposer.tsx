import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUp, AtSign, Box, FileText, Terminal } from "lucide-react";
import { RESULT_ICON } from "./AgentBlocks.js";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { MentionTarget } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { randomUUID } from "../random-uuid.js";
import { InfoTip } from "../studio-section/SectionStates.js";

const GROUPS: Array<{ id: string; label: string; kinds: MentionTarget["kind"][] }> = [
  { id: "results", label: "Results", kinds: ["result", "file"] },
  { id: "agents", label: "Agents", kinds: ["agent"] },
  { id: "brain", label: "Brain", kinds: ["brain_note"] },
];
// Figma 85.16: a Brain note is a file under the Brain group heading.
// A result without a recognised resultKind (older rows) keeps the generic result icon.
const KIND_ICON = { result: Box, file: FileText, agent: Terminal, brain_note: FileText } as const;

function targetIcon(target: MentionTarget) {
  return target.kind === "result" && target.resultKind ? RESULT_ICON[target.resultKind] : KIND_ICON[target.kind];
}
const MAX_REFS = 8;
const SEARCH_DEBOUNCE_MS = 120;

/** The `@query` being typed at the end of the text, or null. */
export function mentionQuery(text: string): string | null {
  const match = /(?:^|\s)@([^\s@]{0,60})$/.exec(text);
  return match ? match[1]! : null;
}

/** The token a picked target inserts; a block gets its own suffix so two results of one agent never share one ("ws9-d1-broker/result-br-8"). */
export function mentionToken(target: MentionTarget): string {
  const base = target.label.split(" · ")[0]!;
  return target.blockId ? `${base}-${target.blockId.replace(/^b-/, "")}` : base;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The picked references whose complete `@token` is still in the message (not a prefix of a longer word). */
export function liveRefs(text: string, refs: readonly MentionTarget[]): MentionTarget[] {
  return refs.filter((ref) => new RegExp(`(^|\\s)@${escapeRegExp(mentionToken(ref))}(?=$|[\\s.,;:!?)])`).test(text));
}

/** Adds a reference after dropping ones whose token was deleted; null when the eight-reference limit is still full. */
export function addRef(text: string, refs: readonly MentionTarget[], target: MentionTarget): MentionTarget[] | null {
  const live = liveRefs(text, refs);
  if (live.some((ref) => ref.lineageId === target.lineageId && ref.blockId === target.blockId)) return live;
  return live.length >= MAX_REFS ? null : [...live, target];
}

function RefCount({ count }: { count: number }) {
  return count > 0 ? <span className="sx-meta">{count} ref{count === 1 ? "" : "s"}</span> : null;
}

export interface MentionComposerProps {
  client: AgentsMissionClient;
  lineageId: string;
  onSent: () => void;
}

/**
 * Composer with the @-mention picker (Figma 85.16): agents, their results, Brain notes and files. A mention adds
 * a reference; the gateway injects at most 8 KB of the target, only within the owner's scope (BM-4).
 */
export function MentionComposer({ client, lineageId, onSent }: MentionComposerProps) {
  const [text, setText] = useState("");
  const [refs, setRefs] = useState<MentionTarget[]>([]);
  // Results remember the query they answer; only those for the current query can be picked.
  const [found, setFound] = useState<{ query: string; targets: MentionTarget[] }>({ query: "", targets: [] });
  const [active, setActive] = useState(0);
  const [state, setState] = useState<"idle" | "sending" | "failed">("idle");
  // One id per draft: a retry after a lost reply is the same request, never a second message.
  const requestId = useRef<string | null>(null);
  const query = mentionQuery(text);
  const sending = state === "sending";

  useEffect(() => {
    if (query === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      client.refs.search({ q: query, lineageId }, { signal: controller.signal }).then(
        (targets) => { setFound({ query, targets: targets.filter((target) => !target.archived) }); setActive(0); },
        (cause: unknown) => {
          if (controller.signal.aborted) return;
          console.warn("[mission-control] mention search failed", cause instanceof Error ? cause.name : "UnknownError");
          setFound({ query, targets: [] });
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [client, lineageId, query]);

  const results = query !== null && found.query === query ? found.targets : [];
  const ordered = GROUPS.flatMap((group) => results.filter((target) => group.kinds.includes(target.kind)));
  const open = !sending && ordered.length > 0;

  const edit = (next: string) => {
    setText(next);
    if (state === "failed") requestId.current = null;
    if (state === "failed") setState("idle");
  };

  const pick = (target: MentionTarget) => {
    if (sending) return;
    const next = addRef(text, refs, target);
    if (!next) return;
    edit(`${text.replace(/@([^\s@]{0,60})$/, "")}@${mentionToken(target)} `);
    setRefs(next);
    setFound({ query: "", targets: [] });
  };

  const send = () => {
    const body = text.trim();
    if (!body || sending) return;
    setState("sending");
    // One id per draft: a retry after a lost reply is the same request, never a second message.
    requestId.current ??= randomUUID();
    // Only mentions still in the text are sent; a deleted token drops its reference.
    const live = liveRefs(body, refs);
    client.pages.send({ lineageId, text: body, refs: live.map((ref) => ({ lineageId: ref.lineageId, blockId: ref.blockId })), clientRequestId: requestId.current }).then(
      () => { setText(""); setRefs([]); requestId.current = null; setState("idle"); onSent(); },
      (cause: unknown) => {
        console.warn("[mission-control] send failed", cause instanceof Error ? cause.name : "UnknownError");
        setState("failed");
      },
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setActive((index) => (index + (event.key === "ArrowDown" ? 1 : ordered.length - 1)) % ordered.length);
    } else if (open && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      pick(ordered[active]!);
    } else if (open && event.key === "Escape") {
      event.preventDefault();
      setFound({ query: "", targets: [] });
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  return (
    <div className="mc-composer">
      {open ? (
        <div className="mc-mentions" role="listbox" aria-label="Mention">
          {GROUPS.map((group) => {
            const items = results.filter((target) => group.kinds.includes(target.kind));
            if (items.length === 0) return null;
            return (
              <div key={group.id} role="group" aria-label={group.label}>
                <div className="mc-mention-group">{group.label}</div>
                {items.map((target) => {
                  const Icon = targetIcon(target);
                  const mine = ordered.indexOf(target);
                  return (
                    <button key={`${target.lineageId}:${target.blockId ?? target.label}`} type="button" role="option" className="mc-mention" aria-selected={mine === active}
                      onMouseDown={(event) => { event.preventDefault(); pick(target); }}>
                      <Icon aria-hidden /><span className="mc-truncate">{target.label}</span><span className="mc-mention-detail">{target.detail}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
          <div className="mc-menu-foot mc-row">↵ inserts ref · up to 8 KB · owner only.<span className="sx-spacer" /><InfoTip label="The agent receives a bounded copy of what you mention. Mentions never reach outside your own agents, Brain and files." /></div>
        </div>
      ) : null}
      <textarea aria-label="Message the agent" placeholder="Message, or @ to mention an agent or result" value={text} maxLength={8_000} readOnly={state === "sending"}
        onChange={(event) => edit(event.target.value)} onKeyDown={onKeyDown} />
      <div className="mc-row">
        <Button tone="studio" variant="ghost" size="icon" aria-label="Mention" disabled={sending} onClick={() => edit(`${text}${text && !text.endsWith(" ") ? " " : ""}@`)}><AtSign aria-hidden size={14} /></Button>
        <RefCount count={liveRefs(text, refs).length} />
        {state === "failed" ? <span role="alert" className="sx-meta">Not sent. Try again.</span> : null}
        <span className="sx-spacer" />
        <Button tone="studio" size="icon" aria-label="Send" disabled={!text.trim() || state === "sending"} onClick={send}><ArrowUp aria-hidden size={14} /></Button>
      </div>
    </div>
  );
}
