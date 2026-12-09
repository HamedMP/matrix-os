import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { ArrowUp, AtSign, Brain, FileText, GitPullRequest, Terminal } from "lucide-react";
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
const KIND_ICON = { result: GitPullRequest, file: FileText, agent: Terminal, brain_note: Brain } as const;
const MAX_REFS = 8;
const SEARCH_DEBOUNCE_MS = 120;

/** The `@query` being typed at the end of the text, or null. */
export function mentionQuery(text: string): string | null {
  const match = /(?:^|\s)@([^\s@]{0,60})$/.exec(text);
  return match ? match[1]! : null;
}

/** The token a picked target inserts ("ws9-d1-broker/result"). */
export function mentionToken(target: MentionTarget): string {
  return target.label.split(" · ")[0]!;
}

/** The picked references whose `@token` is still in the message. */
export function liveRefs(text: string, refs: readonly MentionTarget[]): MentionTarget[] {
  return refs.filter((ref) => text.includes(`@${mentionToken(ref)}`));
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
  const [results, setResults] = useState<MentionTarget[]>([]);
  const [active, setActive] = useState(0);
  const [state, setState] = useState<"idle" | "sending" | "failed">("idle");
  const query = mentionQuery(text);

  useEffect(() => {
    if (query === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      client.refs.search({ q: query, lineageId }, { signal: controller.signal }).then(
        (found) => { setResults(found.filter((target) => !target.archived)); setActive(0); },
        (cause: unknown) => {
          if (controller.signal.aborted) return;
          console.warn("[mission-control] mention search failed", cause instanceof Error ? cause.name : "UnknownError");
          setResults([]);
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [client, lineageId, query]);

  const ordered = useMemo(() => GROUPS.flatMap((group) => results.filter((target) => group.kinds.includes(target.kind))), [results]);
  const open = query !== null && ordered.length > 0;

  const pick = (target: MentionTarget) => {
    setText((prev) => `${prev.replace(/@([^\s@]{0,60})$/, "")}@${mentionToken(target)} `);
    setRefs((prev) => (prev.length >= MAX_REFS || prev.some((ref) => ref.lineageId === target.lineageId && ref.blockId === target.blockId) ? prev : [...prev, target]));
    setResults([]);
  };

  const send = () => {
    const body = text.trim();
    if (!body || state === "sending") return;
    setState("sending");
    // Only mentions still in the text are sent; a deleted token drops its reference.
    const live = liveRefs(body, refs);
    client.pages.send({ lineageId, text: body, refs: live.map((ref) => ({ lineageId: ref.lineageId, blockId: ref.blockId })), clientRequestId: randomUUID() }).then(
      () => { setText(""); setRefs([]); setState("idle"); onSent(); },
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
      setResults([]);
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
                  const Icon = KIND_ICON[target.kind];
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
        onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown} />
      <div className="mc-row">
        <Button tone="studio" variant="ghost" size="icon" aria-label="Mention" onClick={() => setText((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}@`)}><AtSign aria-hidden size={14} /></Button>
        <RefCount count={liveRefs(text, refs).length} />
        {state === "failed" ? <span role="alert" className="sx-meta">Not sent. Try again.</span> : null}
        <span className="sx-spacer" />
        <Button tone="studio" size="icon" aria-label="Send" disabled={!text.trim() || state === "sending"} onClick={send}><ArrowUp aria-hidden size={14} /></Button>
      </div>
    </div>
  );
}
